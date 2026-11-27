/**
 * 坦克对战 · 方案 A「混合 AlphaZero 残差神经网络」战术 AI（绝境难度，100% 同数值）
 *
 * 工程架构（解耦式三神经头 + 残差直连 + 精准物理前推）：
 *  1. EvadeValueNet (14 → 20 → 1 + 14维残差)：受威胁时专职评估 9 个全向机动动作的 0.45s 精细前推存活率，
 *     同时在躲弹瞬间检测“炮口扫过敌人”的零延迟反杀机会（边躲边反杀！）。
 *  2. ShotPolicyNet (14 → 18 → 1 + 14维残差)：统一评分全部零自伤候选弹道——含直射提前量、
 *     基于迷宫墙壁开口的「逃生通道封锁夹击弹」、1~2 次墙面镜像反射、及 360° 最多 3 次反弹精修弹道。
 *  3. CombatMoveNet (12 → 16 → 1 + 12维残差)：锁定绝杀弹道后，炮管由闭环控制精准锁瞄（绝不丢瞄！），
 *     由神经网络决策 5 档车体走位（急退拉扯 / 微退 / 稳态 / 微压 / 强压贴脸）并自动避开来袭子弹与敌方枪口。
 *  4. 6 维可学习战术元参数（躲弹前瞻、安全边距、残局强压时刻、夹击偏角、提前量系数、交叉火力退避阈值）。
 *
 * 严格公平性：仅输出标准 TankInput { move, turn, fire }，完全遵守冻结的 TANK_STATS。
 */
import {
    BulletEntity,
    EMPTY_INPUT,
    MazeData,
    TANK_STATS,
    TankEntity,
    TankInput,
} from '../GameTypes';
import {
    TrajectorySegment,
    computeSafeMuzzlePos,
    hasLineOfSight,
    normalizeAngle,
    pointToSegmentDist,
    resolveCircleMazeCollision,
    segmentCircleHitT,
    traceBulletTrajectory,
} from './Ballistics';
import { cellCenter, findMazePath, worldToCell } from './MazeGenerator';
import { LayerSpec, TinyMLP } from './NeuralNet';
import { NEURAL_AI_WEIGHTS, NeuralWeightsBundle } from './NeuralAIWeights';
import { TankArenaEngine } from './TankArenaEngine';

export const EVADE_NET_SPECS: LayerSpec[] = [
    { inDim: 14, outDim: 20, activation: 'tanh' },
    { inDim: 20, outDim: 1, activation: 'linear' },
];

export const SHOT_NET_SPECS: LayerSpec[] = [
    { inDim: 14, outDim: 18, activation: 'tanh' },
    { inDim: 18, outDim: 1, activation: 'linear' },
];

export const COMBAT_NET_SPECS: LayerSpec[] = [
    { inDim: 12, outDim: 16, activation: 'tanh' },
    { inDim: 16, outDim: 1, activation: 'linear' },
];

export const EVADE_SKIP_DIM = 14;
export const SHOT_SKIP_DIM = 14;
export const COMBAT_SKIP_DIM = 12;
export const META_PARAM_DIM = 6;

const EVADE_ACTIONS: ReadonlyArray<{ move: number; turn: number }> = [
    { move: 1, turn: 0 },
    { move: -1, turn: 0 },
    { move: 1, turn: 1 },
    { move: 1, turn: -1 },
    { move: -1, turn: 1 },
    { move: -1, turn: -1 },
    { move: 0, turn: 1 },
    { move: 0, turn: -1 },
    { move: 0, turn: 0 },
];

const COMBAT_SPEEDS: ReadonlyArray<number> = [-1.0, -0.5, 0.0, 0.55, 1.0];

interface PredictedBullet {
    bullet: BulletEntity;
    segments: TrajectorySegment[];
}

export interface CandidateShot {
    angle: number;
    targetId: number;
    bounces: number;
    flightTime: number;
    isBracket: boolean;
    selfMargin: number;
    path: Array<{ x: number; y: number }>;
    features: Float32Array;
    score: number;
}

export interface ImitationTickSample {
    evadeInputs?: number[][];
    evadeTargets?: number[];
    shotInputs?: number[][];
    shotTargets?: number[];
    combatInputs?: number[][];
    combatTargets?: number[];
}

export function getTotalNeuralParamCount(): number {
    const e = new TinyMLP(EVADE_NET_SPECS);
    const s = new TinyMLP(SHOT_NET_SPECS);
    const c = new TinyMLP(COMBAT_NET_SPECS);
    return e.paramCount + s.paramCount + c.paramCount + EVADE_SKIP_DIM + SHOT_SKIP_DIM + COMBAT_SKIP_DIM + META_PARAM_DIM;
}

export function getRlSubspaceDim(): number {
    const e = new TinyMLP(EVADE_NET_SPECS);
    const s = new TinyMLP(SHOT_NET_SPECS);
    const c = new TinyMLP(COMBAT_NET_SPECS);
    return (
        e.lastLayerCount +
        s.lastLayerCount +
        c.lastLayerCount +
        EVADE_SKIP_DIM +
        SHOT_SKIP_DIM +
        COMBAT_SKIP_DIM +
        META_PARAM_DIM
    );
}

function dot(a: Float32Array, b: Float32Array): number {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

export class NeuralTacticalAI {
    private readonly tankId: number;
    public readonly evadeNet: TinyMLP;
    public readonly shotNet: TinyMLP;
    public readonly combatNet: TinyMLP;
    public readonly evadeSkip = new Float32Array(EVADE_SKIP_DIM);
    public readonly shotSkip = new Float32Array(SHOT_SKIP_DIM);
    public readonly combatSkip = new Float32Array(COMBAT_SKIP_DIM);
    public readonly metaParams = new Float32Array(META_PARAM_DIM);
    public readonly oracleMode: boolean;

    private cachedCandidates: CandidateShot[] = [];
    private lastSweepTick = -999;
    private cachedPath: Array<{ col: number; row: number }> = [];
    private lastPathTick = -999;
    private lastPosX = 0;
    private lastPosY = 0;
    private stuckTicks = 0;
    private unstuckTimer = 0;
    private unstuckDir = 1;
    private commitEvadeTicks = 0;
    private lastEvadeAction: { move: number; turn: number } = { move: 0, turn: 0 };
    private ambushShotsInRow = 0;
    private forcePushTicks = 0;

    private readonly evadeFeatBuf = new Float32Array(14);
    private readonly combatFeatBuf = new Float32Array(12);

    constructor(
        tankId: number,
        opts: {
            weights?: Pick<
                NeuralWeightsBundle,
                'moveNet' | 'shotNet' | 'fireNet' | 'moveSkip' | 'shotSkip' | 'combatSkip' | 'metaParams'
            >;
            rlSubspace?: ArrayLike<number>;
            oracleMode?: boolean;
        } = {},
    ) {
        this.tankId = tankId;
        this.oracleMode = Boolean(opts.oracleMode);
        this.evadeNet = new TinyMLP(EVADE_NET_SPECS);
        this.shotNet = new TinyMLP(SHOT_NET_SPECS);
        this.combatNet = new TinyMLP(COMBAT_NET_SPECS);

        const bundle = opts.weights || NEURAL_AI_WEIGHTS;
        if (bundle.moveNet?.length === this.evadeNet.paramCount) this.evadeNet.loadFlat(bundle.moveNet);
        if (bundle.shotNet?.length === this.shotNet.paramCount) this.shotNet.loadFlat(bundle.shotNet);
        if (bundle.fireNet?.length === this.combatNet.paramCount) this.combatNet.loadFlat(bundle.fireNet);
        if (bundle.moveSkip?.length === EVADE_SKIP_DIM) this.evadeSkip.set(bundle.moveSkip);
        if (bundle.shotSkip?.length === SHOT_SKIP_DIM) this.shotSkip.set(bundle.shotSkip);
        if (bundle.combatSkip?.length === COMBAT_SKIP_DIM) this.combatSkip.set(bundle.combatSkip);
        if (bundle.metaParams?.length === META_PARAM_DIM) this.metaParams.set(bundle.metaParams);

        if (opts.rlSubspace) this.applyRlSubspace(opts.rlSubspace);
    }

    public extractRlSubspace(): Float32Array {
        const out = new Float32Array(getRlSubspaceDim());
        let off = 0;
        for (let i = 0; i < this.evadeNet.lastLayerCount; i++) out[off++] = this.evadeNet.weights[this.evadeNet.lastLayerOffset + i];
        for (let i = 0; i < this.shotNet.lastLayerCount; i++) out[off++] = this.shotNet.weights[this.shotNet.lastLayerOffset + i];
        for (let i = 0; i < this.combatNet.lastLayerCount; i++) out[off++] = this.combatNet.weights[this.combatNet.lastLayerOffset + i];
        out.set(this.evadeSkip, off);
        off += EVADE_SKIP_DIM;
        out.set(this.shotSkip, off);
        off += SHOT_SKIP_DIM;
        out.set(this.combatSkip, off);
        off += COMBAT_SKIP_DIM;
        out.set(this.metaParams, off);
        return out;
    }

    public applyRlSubspace(vec: ArrayLike<number>): void {
        let off = 0;
        this.evadeNet.loadLastLayer(vec, off);
        off += this.evadeNet.lastLayerCount;
        this.shotNet.loadLastLayer(vec, off);
        off += this.shotNet.lastLayerCount;
        this.combatNet.loadLastLayer(vec, off);
        off += this.combatNet.lastLayerCount;
        for (let i = 0; i < EVADE_SKIP_DIM; i++) this.evadeSkip[i] = vec[off++];
        for (let i = 0; i < SHOT_SKIP_DIM; i++) this.shotSkip[i] = vec[off++];
        for (let i = 0; i < COMBAT_SKIP_DIM; i++) this.combatSkip[i] = vec[off++];
        for (let i = 0; i < META_PARAM_DIM; i++) this.metaParams[i] = vec[off++];
    }

    public reset(): void {
        this.cachedCandidates = [];
        this.lastSweepTick = -999;
        this.cachedPath = [];
        this.lastPathTick = -999;
        this.stuckTicks = 0;
        this.unstuckTimer = 0;
        this.commitEvadeTicks = 0;
        this.ambushShotsInRow = 0;
        this.forcePushTicks = 0;
    }

    private decodeMeta() {
        const mp = this.metaParams;
        return {
            evadeTti: 1.08 + Math.tanh(mp[0]) * 0.30, // [0.78, 1.38]s
            evadeMargin: 13.5 + Math.tanh(mp[1]) * 4.5, // [9.0, 18.0]px
            duelRushSec: 15 + Math.tanh(mp[2]) * 7, // [8, 22]s
            bracketAngle: 0.08 + Math.tanh(mp[3]) * 0.04, // [0.04, 0.12]rad
            leadScale: 0.96 + Math.tanh(mp[4]) * 0.14, // [0.82, 1.10]
            barrelAvoidThreshold: 0.25 + Math.tanh(mp[5]) * 0.10, // [0.15, 0.35]rad
        };
    }

    public computeInput(engine: TankArenaEngine, sampleSink?: ImitationTickSample[]): TankInput {
        const me = engine.tanks.find((t) => t.id === this.tankId);
        if (!me || !me.alive) return EMPTY_INPUT;

        const enemies = engine.tanks.filter((t) => t.alive && t.id !== me.id);
        if (enemies.length === 0) {
            me.aiState = 'HUNT';
            me.aiAimPath = undefined;
            return EMPTY_INPUT;
        }

        const maze = engine.maze;
        const meta = this.decodeMeta();
        const activeBullets = engine.countActiveBulletsFor(me.id);
        const canFire = me.fireCooldown <= 0 && activeBullets < TANK_STATS.maxActiveBullets;

        // 0. 卡墙检测
        const moved = Math.hypot(me.x - this.lastPosX, me.y - this.lastPosY);
        this.lastPosX = me.x;
        this.lastPosY = me.y;
        if (this.unstuckTimer > 0) this.unstuckTimer--;
        else if (moved < 0.35 && me.aiState === 'HUNT') {
            this.stuckTicks++;
            if (this.stuckTicks > 22) {
                this.unstuckTimer = 16;
                this.unstuckDir = ((engine.tickCount + me.id) & 1) === 0 ? 1 : -1;
                this.stuckTicks = 0;
            }
        } else {
            this.stuckTicks = Math.max(0, this.stuckTicks - 2);
        }
        if (this.forcePushTicks > 0) this.forcePushTicks--;

        // 1. 精确追踪全场子弹未来轨迹（含最多 3 次反弹）
        const predictedBullets = this.predictAllBullets(engine);
        const suddenPush = engine.roundTime > meta.duelRushSec + 4;
        const lateDuel = enemies.length === 1 && engine.roundTime > meta.duelRushSec;
        const maxTti = suddenPush ? 0.58 : lateDuel ? 0.76 : meta.evadeTti;
        const threat = this.assessImmediateThreat(me, predictedBullets, maxTti, meta.evadeMargin);

        // 检查当前炮口是否恰好已经锁中敌方（边躲弹/边转身零延迟开火，抢先对手 30~60ms！）
        const instantKill = canFire
            ? this.evaluateAngleAsCandidate(me, me.angle, enemies, maze, 2, false, activeBullets, engine.roundTime, meta.leadScale)
            : null;
        const instantSafe = Boolean(instantKill && this.isAngleSafeFromSelfHit(me, me.angle, maze, instantKill.flightTime));

        const tickSample: ImitationTickSample | null = sampleSink ? {} : null;

        // 2. 最高优先级：受弹道威胁 -> EvadeValueNet 专职 9 动作 0.45s 精细躲弹
        if (threat.underThreat) {
            me.aiState = 'EVADE';
            const evadeChoice = this.chooseEvadeAction(me, enemies, predictedBullets, maze, meta, tickSample);
            this.commitEvadeTicks = 2;
            this.lastEvadeAction = evadeChoice;
            const fireNow = instantSafe;
            me.aiAimPath = instantKill?.path;
            if (tickSample && sampleSink) sampleSink.push(tickSample);
            return { move: evadeChoice.move, turn: evadeChoice.turn, fire: fireNow };
        }

        if (this.commitEvadeTicks > 0) {
            this.commitEvadeTicks--;
            if (threat.minClearance < TANK_STATS.radius + TANK_STATS.bulletRadius + meta.evadeMargin * 1.1) {
                me.aiState = 'EVADE';
                return { move: this.lastEvadeAction.move, turn: this.lastEvadeAction.turn, fire: instantSafe };
            }
        }

        // 3. 交叉火力避险（4 人混战同时被 2+ 敌人直视锁定时，立即撤回掩体坐山观虎斗！）
        const visibleEnemies = enemies.filter((e) => hasLineOfSight(me.x, me.y, e.x, e.y, maze));
        if (visibleEnemies.length >= 2 && enemies.length >= 2) {
            me.aiState = 'FLANK_RETREAT';
            const ret = this.computeRetreatInput(me, visibleEnemies, maze, predictedBullets);
            return { move: ret.move, turn: ret.turn, fire: instantSafe };
        }

        // 4. 弹道解算：ShotPolicyNet 在全部零自伤候选弹道（直射/逃生通道封锁夹击/1~3 次反弹）中选最优
        const bestShot = this.selectBestShot(me, enemies, maze, engine.tickCount, activeBullets, engine.roundTime, meta, tickSample);
        const suppressAmbush = this.forcePushTicks > 0 && bestShot && bestShot.bounces >= 1;

        if (bestShot && !suppressAmbush && activeBullets < TANK_STATS.maxActiveBullets) {
            const isAmbush = bestShot.bounces >= 1 && visibleEnemies.length === 0;
            me.aiState = isAmbush ? 'PEEK_AMBUSH' : 'KILL_SHOT';
            me.aiAimPath = bestShot.path;

            const diff = normalizeAngle(bestShot.angle - me.angle);
            const tol = bestShot.bounces === 0 ? 0.055 : 0.036;
            const turn = Math.abs(diff) < 0.01 ? 0 : Math.max(-1, Math.min(1, diff / (TANK_STATS.turnSpeed * (1 / 60) * 1.25)));

            let fire = false;
            if (canFire && (instantSafe || (Math.abs(diff) <= tol && this.isAngleSafeFromSelfHit(me, me.angle, maze, bestShot.flightTime)))) {
                fire = true;
                if (isAmbush) {
                    this.ambushShotsInRow++;
                    if (this.ambushShotsInRow >= 3) {
                        this.ambushShotsInRow = 0;
                        this.forcePushTicks = 38;
                    }
                } else {
                    this.ambushShotsInRow = 0;
                }
            }

            const targetEnemy = enemies.find((e) => e.id === bestShot.targetId) || enemies[0];
            const chosenMove = this.chooseCombatMove(
                me,
                turn,
                targetEnemy,
                enemies,
                bestShot,
                fire,
                predictedBullets,
                maze,
                engine.roundTime,
                meta,
                tickSample,
            );

            if (tickSample && sampleSink) sampleSink.push(tickSample);
            return { move: chosenMove, turn, fire };
        }

        // 5. 无即刻必杀弹道：BFS 切角追击 + 预判安全避弹走位
        me.aiState = 'HUNT';
        me.aiAimPath = undefined;
        if (this.unstuckTimer > 0) {
            return { move: -0.85, turn: this.unstuckDir, fire: false };
        }
        const nav = this.navigateTowardNearest(me, enemies, maze, engine.tickCount, predictedBullets);
        if (tickSample && sampleSink) sampleSink.push(tickSample);
        return nav;
    }

    // ==================== 神经头 1：EvadeValueNet ====================
    private chooseEvadeAction(
        me: TankEntity,
        enemies: TankEntity[],
        predictedBullets: PredictedBullet[],
        maze: MazeData,
        meta: ReturnType<NeuralTacticalAI['decodeMeta']>,
        tickSample: ImitationTickSample | null,
    ): { move: number; turn: number } {
        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius;
        const stepDt = 0.045;
        const steps = 10; // 0.45s 精细躲弹推演
        const ne = this.findNearestEnemy(me, enemies);
        const enemyAng = Math.atan2(ne.y - me.y, ne.x - me.x);

        let bestIdx = 0;
        let bestScore = -Infinity;
        const evIn: number[][] | null = tickSample ? [] : null;
        const evTgt: number[] | null = tickSample ? [] : null;

        for (let ai = 0; ai < EVADE_ACTIONS.length; ai++) {
            const act = EVADE_ACTIONS[ai];
            let px = me.x;
            let py = me.y;
            let ang = me.angle;
            let minBulletDist = 150;
            let hitPenalty = 0;
            let ownPenalty = 0;
            let wallHits = 0;

            for (let s = 1; s <= steps; s++) {
                const t = s * stepDt;
                ang = normalizeAngle(ang + act.turn * TANK_STATS.turnSpeed * stepDt);
                const spd = act.move >= 0 ? act.move * TANK_STATS.forwardSpeed : act.move * TANK_STATS.reverseSpeed;
                const res = resolveCircleMazeCollision(
                    px + Math.cos(ang) * spd * stepDt,
                    py + Math.sin(ang) * spd * stepDt,
                    TANK_STATS.radius,
                    maze,
                );
                px = res.x;
                py = res.y;
                if (res.collided) wallHits++;

                for (let bi = 0; bi < predictedBullets.length; bi++) {
                    const pb = predictedBullets[bi];
                    if (pb.bullet.ownerId === me.id && pb.bullet.bounces === 0 && pb.bullet.age + t < TANK_STATS.selfHitGraceSec) {
                        continue;
                    }
                    const bp = this.sampleBulletAt(pb, t);
                    if (!bp) continue;
                    const d = Math.hypot(px - bp.x, py - bp.y);
                    if (d < minBulletDist) minBulletDist = d;
                    if (d < hitR + 6) {
                        const pen = (hitR + 8 - d) / (0.12 + t);
                        hitPenalty += pen;
                        if (pb.bullet.ownerId === me.id) ownPenalty += pen;
                    }
                }
            }

            let lineClear = 120;
            for (let bi = 0; bi < predictedBullets.length; bi++) {
                const pb = predictedBullets[bi];
                for (let si = 0; si < pb.segments.length; si++) {
                    const seg = pb.segments[si];
                    if (seg.tEnd < 0.09) continue;
                    if (pb.bullet.ownerId === me.id && pb.bullet.bounces === 0 && seg.bounceIndex === 0) continue;
                    const d = pointToSegmentDist(px, py, seg.x1, seg.y1, seg.x2, seg.y2).dist;
                    if (d < lineClear) lineClear = d;
                }
            }

            let enemyAimDanger = 0;
            let visEnemies = 0;
            for (let ei = 0; ei < enemies.length; ei++) {
                const e = enemies[ei];
                if (hasLineOfSight(e.x, e.y, px, py, maze)) {
                    visEnemies++;
                    const aimErr = Math.abs(normalizeAngle(Math.atan2(py - e.y, px - e.x) - e.angle));
                    if (aimErr < meta.barrelAvoidThreshold) {
                        enemyAimDanger += (meta.barrelAvoidThreshold - aimErr) / meta.barrelAvoidThreshold;
                    }
                }
            }

            const endCell = worldToCell(maze, px, py);
            const open = maze.openDirs[endCell.row][endCell.col];
            const openCount = (open.N ? 1 : 0) + (open.S ? 1 : 0) + (open.E ? 1 : 0) + (open.W ? 1 : 0);

            const f = this.evadeFeatBuf;
            f[0] = Math.min(1, minBulletDist / 130);
            f[1] = Math.min(1, lineClear / 110);
            f[2] = Math.tanh(hitPenalty / 65);
            f[3] = Math.tanh(ownPenalty / 50);
            f[4] = wallHits / steps;
            f[5] = openCount / 4;
            f[6] = Math.min(1.5, enemyAimDanger);
            f[7] = Math.min(1, visEnemies / 3);
            f[8] = Math.cos(normalizeAngle(enemyAng - ang));
            f[9] = Math.min(1.2, Math.hypot(ne.x - px, ne.y - py) / 360);
            f[10] = act.move;
            f[11] = Math.abs(act.turn);
            f[12] = Math.hypot(px - me.x, py - me.y) / 85;
            f[13] = enemies.length / 3;

            const oracle = this.oracleEvadeScore(f);
            const score = this.oracleMode ? oracle : this.evadeNet.forwardScalar(f) + dot(this.evadeSkip, f);
            if (evIn && evTgt) {
                evIn.push(Array.from(f));
                evTgt.push(oracle);
            }
            if (score > bestScore) {
                bestScore = score;
                bestIdx = ai;
            }
        }

        if (tickSample && evIn && evTgt) {
            tickSample.evadeInputs = evIn;
            tickSample.evadeTargets = evTgt;
        }
        return EVADE_ACTIONS[bestIdx];
    }

    private oracleEvadeScore(f: Float32Array): number {
        return (
            f[0] * 2.8 +
            f[1] * 2.2 -
            f[2] * 8.5 -
            f[3] * 1.5 -
            f[4] * 1.1 +
            f[5] * 0.25 -
            f[6] * 1.2 -
            f[7] * 0.45 +
            f[8] * 0.22 +
            f[12] * 0.25
        );
    }

    // ==================== 神经头 2：CombatMoveNet ====================
    private chooseCombatMove(
        me: TankEntity,
        turn: number,
        target: TankEntity,
        enemies: TankEntity[],
        shot: CandidateShot,
        justFired: boolean,
        predictedBullets: PredictedBullet[],
        maze: MazeData,
        roundTime: number,
        meta: ReturnType<NeuralTacticalAI['decodeMeta']>,
        tickSample: ImitationTickSample | null,
    ): number {
        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius + 6;
        let bestMove = 0;
        let bestScore = -Infinity;
        const cIn: number[][] | null = tickSample ? [] : null;
        const cTgt: number[] | null = tickSample ? [] : null;

        for (let i = 0; i < COMBAT_SPEEDS.length; i++) {
            const mv = COMBAT_SPEEDS[i];
            let px = me.x;
            let py = me.y;
            let ang = me.angle;
            let bulletDanger = 0;
            let wallHits = 0;
            const stepDt = 0.065;
            for (let s = 1; s <= 5; s++) {
                const t = s * stepDt;
                ang = normalizeAngle(ang + turn * TANK_STATS.turnSpeed * stepDt);
                const spd = mv >= 0 ? mv * TANK_STATS.forwardSpeed : mv * TANK_STATS.reverseSpeed;
                const res = resolveCircleMazeCollision(
                    px + Math.cos(ang) * spd * stepDt,
                    py + Math.sin(ang) * spd * stepDt,
                    TANK_STATS.radius,
                    maze,
                );
                px = res.x;
                py = res.y;
                if (res.collided) wallHits++;
                for (let bi = 0; bi < predictedBullets.length; bi++) {
                    const pb = predictedBullets[bi];
                    if (pb.bullet.ownerId === me.id && pb.bullet.bounces === 0 && pb.bullet.age + t < TANK_STATS.selfHitGraceSec) {
                        continue;
                    }
                    const bp = this.sampleBulletAt(pb, t);
                    if (bp) {
                        const d = Math.hypot(px - bp.x, py - bp.y);
                        if (d < hitR) bulletDanger += (hitR - d) / (0.1 + t);
                    }
                }
            }

            const distToTarget = Math.hypot(target.x - px, target.y - py);
            const hasLos = hasLineOfSight(px, py, target.x, target.y, maze) ? 1 : 0;
            const toMe = Math.atan2(py - target.y, px - target.x);
            const aimErr = Math.abs(normalizeAngle(toMe - target.angle));
            const targetAiming = hasLos && aimErr < meta.barrelAvoidThreshold ? (meta.barrelAvoidThreshold - aimErr) / meta.barrelAvoidThreshold : 0;

            const f = this.combatFeatBuf;
            f[0] = Math.tanh(bulletDanger / 35);
            f[1] = wallHits / 5;
            f[2] = Math.min(1.2, distToTarget / 360);
            f[3] = shot.bounces === 0 ? 1 : 0;
            f[4] = hasLos;
            f[5] = targetAiming;
            f[6] = justFired ? 1 : 0;
            f[7] = mv;
            f[8] = Math.abs(normalizeAngle(shot.angle - me.angle)) / Math.PI;
            f[9] = enemies.length / 3;
            f[10] = Math.min(1, roundTime / 30);
            f[11] = me.fireCooldown / TANK_STATS.fireCooldown;

            const oracle = this.oracleCombatMoveScore(f);
            const score = this.oracleMode ? oracle : this.combatNet.forwardScalar(f) + dot(this.combatSkip, f);
            if (cIn && cTgt) {
                cIn.push(Array.from(f));
                cTgt.push(oracle);
            }
            if (score > bestScore) {
                bestScore = score;
                bestMove = mv;
            }
        }

        if (tickSample && cIn && cTgt) {
            tickSample.combatInputs = cIn;
            tickSample.combatTargets = cTgt;
        }
        return bestMove;
    }

    private oracleCombatMoveScore(f: Float32Array): number {
        const bulletDanger = f[0];
        const wallHits = f[1];
        const dist = f[2];
        const isDirect = f[3];
        const targetAiming = f[5];
        const justFired = f[6];
        const mv = f[7];
        const enemiesAlive = f[9];
        const roundTimeNorm = f[10];

        const idealDist = enemiesAlive < 0.4 || roundTimeNorm > 0.55 ? 0.38 : 0.68;
        let s = -bulletDanger * 9.5 - wallHits * 1.2 - targetAiming * (enemiesAlive > 0.5 ? 1.5 : 0.85);
        if (isDirect > 0.5) {
            s -= Math.abs(dist - idealDist) * 1.7;
            if (justFired > 0.5 && mv < 0) s += 0.45; // 开火后微撤破对手直视反击
        } else {
            s -= Math.abs(mv) * (roundTimeNorm > 0.65 ? 0.1 : 0.45);
        }
        return s;
    }

    // ==================== 神经头 3：ShotPolicyNet ====================
    private oracleShotScore(f: Float32Array): number {
        const flight = f[0];
        const bounces = f[1];
        const turnTime = f[2];
        const isDirect = f[3];
        const enemyLos = f[4];
        const enemyTrapped = f[6];
        const enemyAiming = f[7];
        const isBracket = f[8];
        const activeBullets = f[9];
        const selfMargin = f[11];
        const enemiesAlive = f[12];
        return (
            1.8 -
            flight * 1.2 -
            bounces * 0.58 -
            turnTime * 0.85 +
            isDirect * 0.48 +
            (1 - enemyLos) * bounces * 0.55 +
            enemyTrapped * 0.42 +
            Math.max(0, enemyAiming) * 0.35 +
            isBracket * (activeBullets > 0.15 && enemiesAlive < 0.4 ? 0.28 : -0.15) +
            selfMargin * 0.25
        );
    }

    private selectBestShot(
        me: TankEntity,
        enemies: TankEntity[],
        maze: MazeData,
        tick: number,
        activeBullets: number,
        roundTime: number,
        meta: ReturnType<NeuralTacticalAI['decodeMeta']>,
        tickSample: ImitationTickSample | null,
    ): CandidateShot | null {
        const candidates: CandidateShot[] = [];

        for (let ei = 0; ei < enemies.length; ei++) {
            const e = enemies[ei];
            const d0 = Math.hypot(e.x - me.x, e.y - me.y);
            let tF = d0 / TANK_STATS.bulletSpeed;
            let p1 = resolveCircleMazeCollision(e.x + e.vx * tF * meta.leadScale, e.y + e.vy * tF * meta.leadScale, TANK_STATS.radius, maze);
            tF = Math.hypot(p1.x - me.x, p1.y - me.y) / TANK_STATS.bulletSpeed;
            const p2 = resolveCircleMazeCollision(e.x + e.vx * tF * meta.leadScale, e.y + e.vy * tF * meta.leadScale, TANK_STATS.radius, maze);
            const px = p2.x;
            const py = p2.y;

            const baseLeadAng = Math.atan2(py - me.y, px - me.x);
            const rawAng = Math.atan2(e.y - me.y, e.x - me.x);

            const directTries: Array<{ ang: number; bracket: boolean }> = [
                { ang: baseLeadAng, bracket: false },
                { ang: rawAng, bracket: false },
            ];
            if (activeBullets >= 1 && d0 > 95) {
                // 走廊逃生通道封锁夹击弹：仅做轻量侧翼偏置封锁对手躲弹路径，绝不抢占直击中心弹道
                const perpX = -Math.sin(baseLeadAng);
                const perpY = Math.cos(baseLeadAng);
                const leftFree = hasLineOfSight(e.x, e.y, e.x + perpX * 40, e.y + perpY * 40, maze, TANK_STATS.radius);
                const rightFree = hasLineOfSight(e.x, e.y, e.x - perpX * 40, e.y - perpY * 40, maze, TANK_STATS.radius);
                const spread = Math.min(0.12, Math.max(meta.bracketAngle * 0.85, 18 / Math.max(110, d0)));
                if (leftFree && !rightFree) {
                    directTries.push({ ang: normalizeAngle(baseLeadAng + spread), bracket: true });
                } else if (rightFree && !leftFree) {
                    directTries.push({ ang: normalizeAngle(baseLeadAng - spread), bracket: true });
                } else if (enemies.length === 1) {
                    const side = (me.shotsFired & 1) === 0 ? 1 : -1;
                    directTries.push({ ang: normalizeAngle(baseLeadAng + side * spread), bracket: true });
                }
            }
            for (const tr of directTries) {
                const c = this.evaluateAngleAsCandidate(me, tr.ang, enemies, maze, 0, tr.bracket, activeBullets, roundTime, meta.leadScale);
                if (c) candidates.push(c);
            }

            // 墙壁镜像 1 次反弹精准点
            for (let wi = 0; wi < maze.walls.length; wi++) {
                const w = maze.walls[wi];
                let mx: number;
                let my: number;
                if (w.axis === 'H') {
                    if (Math.abs(w.y1 - me.y) > 270 && Math.abs(w.y1 - e.y) > 270) continue;
                    mx = px;
                    my = 2 * w.y1 - py;
                } else {
                    if (Math.abs(w.x1 - me.x) > 270 && Math.abs(w.x1 - e.x) > 270) continue;
                    mx = 2 * w.x1 - px;
                    my = py;
                }
                const ang = Math.atan2(my - me.y, mx - me.x);
                const c = this.evaluateAngleAsCandidate(me, ang, enemies, maze, 1, false, activeBullets, roundTime, meta.leadScale);
                if (c) candidates.push(c);
            }
        }

        // 每 3 帧做 54 射线最多 2 次反弹高频精修扫描（舍弃低命中率 3 次超远盲射，专注高致命短时反弹绝杀）
        if (tick - this.lastSweepTick >= 3 || this.cachedCandidates.length === 0) {
            this.lastSweepTick = tick;
            const rays = 54;
            const step = (Math.PI * 2) / rays;
            let bestSweep: CandidateShot | null = null;
            for (let i = 0; i < rays; i++) {
                const ang = normalizeAngle(me.angle + i * step);
                const c = this.evaluateAngleAsCandidate(me, ang, enemies, maze, 2, false, activeBullets, roundTime, meta.leadScale);
                if (c) {
                    candidates.push(c);
                    if (!bestSweep || c.flightTime < bestSweep.flightTime) bestSweep = c;
                }
            }
            if (bestSweep) {
                for (const delta of [-step * 0.45, -step * 0.2, step * 0.2, step * 0.45]) {
                    const ref = this.evaluateAngleAsCandidate(
                        me,
                        normalizeAngle(bestSweep.angle + delta),
                        enemies,
                        maze,
                        2,
                        false,
                        activeBullets,
                        roundTime,
                        meta.leadScale,
                    );
                    if (ref) candidates.push(ref);
                }
            }
        } else {
            for (let i = 0; i < Math.min(2, this.cachedCandidates.length); i++) {
                const prev = this.cachedCandidates[i];
                const re = this.evaluateAngleAsCandidate(
                    me,
                    prev.angle,
                    enemies,
                    maze,
                    2,
                    prev.isBracket,
                    activeBullets,
                    roundTime,
                    meta.leadScale,
                );
                if (re) candidates.push(re);
            }
        }

        if (candidates.length === 0) {
            this.cachedCandidates = [];
            return null;
        }

        for (let i = 0; i < candidates.length; i++) {
            const c = candidates[i];
            c.score = this.oracleMode
                ? this.oracleShotScore(c.features)
                : this.shotNet.forwardScalar(c.features) + dot(this.shotSkip, c.features);
        }
        candidates.sort((a, b) => b.score - a.score);
        this.cachedCandidates = candidates;

        if (tickSample && candidates.length >= 2) {
            const top = candidates.slice(0, 8);
            tickSample.shotInputs = top.map((c) => Array.from(c.features));
            tickSample.shotTargets = top.map((c) => this.oracleShotScore(c.features));
        }

        return candidates[0];
    }

    private evaluateAngleAsCandidate(
        me: TankEntity,
        angle: number,
        enemies: TankEntity[],
        maze: MazeData,
        maxBounces: number,
        isBracket: boolean,
        activeBullets: number,
        roundTime: number,
        leadBase = 0.94,
    ): CandidateShot | null {
        const muzzle = computeSafeMuzzlePos(me.x, me.y, angle, maze);
        if (muzzle.blocked) return null;

        const vx = Math.cos(angle) * TANK_STATS.bulletSpeed;
        const vy = Math.sin(angle) * TANK_STATS.bulletSpeed;
        const maxFlight = maxBounces === 0 ? 1.5 : maxBounces === 1 ? 1.65 : 1.85;
        const segs = traceBulletTrajectory(muzzle.x, muzzle.y, vx, vy, maze, maxFlight, maxBounces);

        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius - 1.3;
        const selfSafeR = TANK_STATS.radius + TANK_STATS.bulletRadius + 9.5;
        const path: Array<{ x: number; y: number }> = [{ x: muzzle.x, y: muzzle.y }];
        let minSelfDist = 60;

        for (let si = 0; si < segs.length; si++) {
            const seg = segs[si];
            if (seg.bounceIndex > 0 || seg.tEnd >= TANK_STATS.selfHitGraceSec) {
                const selfInfo = pointToSegmentDist(me.x, me.y, seg.x1, seg.y1, seg.x2, seg.y2);
                const tAtSelf = seg.tStart + (seg.tEnd - seg.tStart) * selfInfo.t;
                if (seg.bounceIndex > 0 || tAtSelf >= TANK_STATS.selfHitGraceSec) {
                    if (selfInfo.dist < minSelfDist) minSelfDist = selfInfo.dist;
                    if (selfInfo.dist <= selfSafeR) return null;
                }
            }

            let hitEnemy: TankEntity | null = null;
            let bestT = 2;
            for (let ei = 0; ei < enemies.length; ei++) {
                const e = enemies[ei];
                const midT = (seg.tStart + seg.tEnd) * 0.5;
                const leadScale = leadBase * Math.min(1, 0.72 / (0.32 + midT));
                const pred = resolveCircleMazeCollision(
                    e.x + e.vx * midT * leadScale,
                    e.y + e.vy * midT * leadScale,
                    TANK_STATS.radius,
                    maze,
                );
                const ex = pred.x;
                const ey = pred.y;
                // 夹击封锁弹仅适度放宽预判偏移（~12px），保证仍具备极高命中率
                const effHitR = isBracket ? hitR + 12 : hitR;
                const tHit = segmentCircleHitT(seg.x1, seg.y1, seg.x2, seg.y2, ex, ey, effHitR);
                if (tHit >= 0 && tHit < bestT) {
                    bestT = tHit;
                    hitEnemy = e;
                }
            }

            if (hitEnemy) {
                const hx = seg.x1 + (seg.x2 - seg.x1) * bestT;
                const hy = seg.y1 + (seg.y2 - seg.y1) * bestT;
                path.push({ x: hx, y: hy });
                const flightTime = seg.tStart + (seg.tEnd - seg.tStart) * bestT;
                const turnTime = Math.abs(normalizeAngle(angle - me.angle)) / TANK_STATS.turnSpeed;
                const eCell = worldToCell(maze, hitEnemy.x, hitEnemy.y);
                const eo = maze.openDirs[eCell.row][eCell.col];
                const eOpen = (eo.N ? 1 : 0) + (eo.S ? 1 : 0) + (eo.E ? 1 : 0) + (eo.W ? 1 : 0);
                const toMe = Math.atan2(me.y - hitEnemy.y, me.x - hitEnemy.x);

                const features = new Float32Array(14);
                features[0] = Math.min(1.5, flightTime / 2.0);
                features[1] = seg.bounceIndex / 3;
                features[2] = Math.min(1.5, turnTime);
                features[3] = seg.bounceIndex === 0 ? 1 : 0;
                features[4] = hasLineOfSight(me.x, me.y, hitEnemy.x, hitEnemy.y, maze) ? 1 : 0;
                features[5] = Math.hypot(hitEnemy.vx, hitEnemy.vy) / TANK_STATS.forwardSpeed;
                features[6] = 1 - eOpen / 4;
                features[7] = Math.cos(toMe - hitEnemy.angle);
                features[8] = isBracket ? 1 : 0;
                features[9] = activeBullets / TANK_STATS.maxActiveBullets;
                features[10] = Math.min(1.2, Math.hypot(hitEnemy.x - me.x, hitEnemy.y - me.y) / 380);
                features[11] = Math.min(1, Math.max(0, minSelfDist - selfSafeR) / 40);
                features[12] = enemies.length / 3;
                features[13] = Math.min(1, roundTime / 30);

                return {
                    angle,
                    targetId: hitEnemy.id,
                    bounces: seg.bounceIndex,
                    flightTime,
                    isBracket,
                    selfMargin: Math.max(0, minSelfDist - selfSafeR),
                    path,
                    features,
                    score: 0,
                };
            }
            path.push({ x: seg.x2, y: seg.y2 });
        }
        return null;
    }

    private isAngleSafeFromSelfHit(me: TankEntity, angle: number, maze: MazeData, maxCheckTime: number): boolean {
        const muzzle = computeSafeMuzzlePos(me.x, me.y, angle, maze);
        if (muzzle.blocked) return false;
        const vx = Math.cos(angle) * TANK_STATS.bulletSpeed;
        const vy = Math.sin(angle) * TANK_STATS.bulletSpeed;
        const segs = traceBulletTrajectory(muzzle.x, muzzle.y, vx, vy, maze, Math.min(1.15, maxCheckTime + 0.35), 2);
        const dangerR = TANK_STATS.radius + TANK_STATS.bulletRadius + 7.5;
        for (const seg of segs) {
            if (seg.bounceIndex === 0 && seg.tEnd < TANK_STATS.selfHitGraceSec) continue;
            const tHit = segmentCircleHitT(seg.x1, seg.y1, seg.x2, seg.y2, me.x, me.y, dangerR);
            if (tHit >= 0) {
                const tAbs = seg.tStart + (seg.tEnd - seg.tStart) * tHit;
                if (seg.bounceIndex > 0 || tAbs >= TANK_STATS.selfHitGraceSec) return false;
            }
        }
        return true;
    }

    private predictAllBullets(engine: TankArenaEngine): PredictedBullet[] {
        const out: PredictedBullet[] = [];
        for (let i = 0; i < engine.bullets.length; i++) {
            const b = engine.bullets[i];
            if (!b.alive) continue;
            const lookahead = Math.min(1.4, Math.max(0.05, TANK_STATS.bulletLifetime - b.age));
            const segs = traceBulletTrajectory(
                b.x,
                b.y,
                b.vx,
                b.vy,
                engine.maze,
                lookahead,
                Math.min(3, TANK_STATS.bulletMaxBounces - b.bounces),
            );
            out.push({ bullet: b, segments: segs });
        }
        return out;
    }

    private sampleBulletAt(pb: PredictedBullet, t: number): { x: number; y: number } | null {
        for (let i = 0; i < pb.segments.length; i++) {
            const s = pb.segments[i];
            if (t >= s.tStart && t <= s.tEnd) {
                const dur = s.tEnd - s.tStart;
                const frac = dur > 1e-6 ? (t - s.tStart) / dur : 0;
                return { x: s.x1 + (s.x2 - s.x1) * frac, y: s.y1 + (s.y2 - s.y1) * frac };
            }
        }
        return null;
    }

    private assessImmediateThreat(
        me: TankEntity,
        predictedBullets: PredictedBullet[],
        maxTti: number,
        margin: number,
    ): { underThreat: boolean; minClearance: number } {
        const dangerR = TANK_STATS.radius + TANK_STATS.bulletRadius + margin;
        let minClearance = Infinity;
        let underThreat = false;
        for (let i = 0; i < predictedBullets.length; i++) {
            const pb = predictedBullets[i];
            for (let si = 0; si < pb.segments.length; si++) {
                const seg = pb.segments[si];
                if (
                    pb.bullet.ownerId === me.id &&
                    pb.bullet.bounces === 0 &&
                    seg.bounceIndex === 0 &&
                    pb.bullet.age + seg.tEnd < TANK_STATS.selfHitGraceSec
                ) {
                    continue;
                }
                const info = pointToSegmentDist(me.x, me.y, seg.x1, seg.y1, seg.x2, seg.y2);
                const tti = seg.tStart + (seg.tEnd - seg.tStart) * info.t;
                if (info.dist < minClearance) minClearance = info.dist;
                if (info.dist < dangerR && tti < maxTti) underThreat = true;
            }
        }
        return { underThreat, minClearance };
    }

    private computeRetreatInput(
        me: TankEntity,
        threats: TankEntity[],
        maze: MazeData,
        predictedBullets: PredictedBullet[],
    ): TankInput {
        const cur = worldToCell(maze, me.x, me.y);
        const open = maze.openDirs[cur.row][cur.col];
        const candidates = [{ col: cur.col, row: cur.row }];
        if (open.N) candidates.push({ col: cur.col, row: cur.row - 1 });
        if (open.S) candidates.push({ col: cur.col, row: cur.row + 1 });
        if (open.E) candidates.push({ col: cur.col + 1, row: cur.row });
        if (open.W) candidates.push({ col: cur.col - 1, row: cur.row });

        let best = candidates[0];
        let bestS = -Infinity;
        for (const c of candidates) {
            const p = cellCenter(maze, c.col, c.row);
            let exposed = 0;
            let minD = Infinity;
            for (const e of threats) {
                const d = Math.hypot(p.x - e.x, p.y - e.y);
                if (d < minD) minD = d;
                if (hasLineOfSight(p.x, p.y, e.x, e.y, maze)) exposed++;
            }
            const sc = (threats.length - exposed) * 150 + Math.min(minD, 320);
            if (sc > bestS) {
                bestS = sc;
                best = c;
            }
        }
        const dst = cellCenter(maze, best.col, best.row);
        return this.steerSafe(me, dst.x, dst.y, predictedBullets, maze);
    }

    private navigateTowardNearest(
        me: TankEntity,
        enemies: TankEntity[],
        maze: MazeData,
        tick: number,
        predictedBullets: PredictedBullet[],
    ): TankInput {
        const myCell = worldToCell(maze, me.x, me.y);
        if (tick - this.lastPathTick >= 10 || this.cachedPath.length === 0) {
            let bestPath: Array<{ col: number; row: number }> = [];
            let bestLen = Infinity;
            for (const e of enemies) {
                const ec = worldToCell(maze, e.x, e.y);
                const p = findMazePath(maze, myCell.col, myCell.row, ec.col, ec.row);
                if (p.length > 0 && p.length < bestLen) {
                    bestLen = p.length;
                    bestPath = p;
                }
            }
            this.cachedPath = bestPath;
            this.lastPathTick = tick;
        }
        let dst = { x: enemies[0].x, y: enemies[0].y };
        if (this.cachedPath.length >= 2) {
            let idx = 1;
            if (this.cachedPath.length >= 3) {
                const p2 = cellCenter(maze, this.cachedPath[2].col, this.cachedPath[2].row);
                if (hasLineOfSight(me.x, me.y, p2.x, p2.y, maze, TANK_STATS.radius + 3)) idx = 2;
            }
            dst = cellCenter(maze, this.cachedPath[idx].col, this.cachedPath[idx].row);
        }
        return this.steerSafe(me, dst.x, dst.y, predictedBullets, maze);
    }

    private steerSafe(
        me: TankEntity,
        tx: number,
        ty: number,
        predictedBullets: PredictedBullet[],
        maze: MazeData,
    ): TankInput {
        const dist = Math.hypot(tx - me.x, ty - me.y);
        if (dist < 10) return { move: 0, turn: 0, fire: false };
        const desired = Math.atan2(ty - me.y, tx - me.x);
        const diff = normalizeAngle(desired - me.angle);

        let move = 1;
        let turn = 0;
        if (Math.abs(diff) > 2.35 && dist < 130) {
            const backDiff = normalizeAngle(desired + Math.PI - me.angle);
            move = -1;
            turn = Math.abs(backDiff) < 0.08 ? 0 : backDiff > 0 ? 1 : -1;
        } else {
            turn = Math.abs(diff) < 0.08 ? 0 : Math.max(-1, Math.min(1, diff * 2.5));
            if (Math.abs(diff) > 1.25) move = 0;
            else if (Math.abs(diff) > 0.65) move = 0.55;
            else move = 1;
        }

        if (!this.isMoveSafe(me, move, turn, predictedBullets, maze)) {
            if (this.isMoveSafe(me, 0, turn, predictedBullets, maze)) move = 0;
            else if (this.isMoveSafe(me, -move, turn, predictedBullets, maze)) move = -move;
        }
        return { move, turn, fire: false };
    }

    private isMoveSafe(me: TankEntity, move: number, turn: number, predictedBullets: PredictedBullet[], maze: MazeData): boolean {
        if (predictedBullets.length === 0) return true;
        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius + 6;
        let px = me.x;
        let py = me.y;
        let ang = me.angle;
        for (let s = 1; s <= 4; s++) {
            const t = s * 0.075;
            ang = normalizeAngle(ang + turn * TANK_STATS.turnSpeed * 0.075);
            const spd = move >= 0 ? move * TANK_STATS.forwardSpeed : move * TANK_STATS.reverseSpeed;
            const res = resolveCircleMazeCollision(
                px + Math.cos(ang) * spd * 0.075,
                py + Math.sin(ang) * spd * 0.075,
                TANK_STATS.radius,
                maze,
            );
            px = res.x;
            py = res.y;
            for (let bi = 0; bi < predictedBullets.length; bi++) {
                const pb = predictedBullets[bi];
                if (pb.bullet.ownerId === me.id && pb.bullet.bounces === 0 && pb.bullet.age + t < TANK_STATS.selfHitGraceSec) continue;
                const bp = this.sampleBulletAt(pb, t);
                if (bp && Math.hypot(px - bp.x, py - bp.y) < hitR) return false;
            }
        }
        return true;
    }

    private findNearestEnemy(me: TankEntity, enemies: TankEntity[]): TankEntity {
        let best = enemies[0];
        let bestD = Infinity;
        for (const e of enemies) {
            const d = Math.hypot(e.x - me.x, e.y - me.y);
            if (d < bestD) {
                bestD = d;
                best = e;
            }
        }
        return best;
    }
}
