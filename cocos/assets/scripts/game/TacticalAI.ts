/**
 * 坦克对战 · 高强度传统状态机战术 AI（零大模型、100% 与玩家同数值）
 *
 * 五态有限状态机（FSM）：
 *  1. EVADE         - 精确反弹弹道预测 + 9 动作前向推演躲弹（含躲避自己反弹的子弹）
 *  2. KILL_SHOT     - 直射提前量 + 墙面镜像反射 + 多反弹光线搜索，零自伤校验后一击必杀
 *  3. PEEK_AMBUSH   - 隔墙探角/卡位：利用反弹走廊盲射掩体后敌人而不暴露自身
 *  4. FLANK_RETREAT - 弹仓耗尽或陷入多人交叉火力时主动撤回掩体，坐山观虎斗
 *  5. HUNT          - 迷宫 BFS 最短路径追击 + 切角平滑转向 + 倒车快速掉头 + 防卡墙
 *
 * 严格公平保证：AI 仅输出标准 TankInput { move, turn, fire }，完全受 TANK_STATS 约束。
 */
import {
    AIDifficulty,
    AIStateName,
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
import { NeuralTacticalAI } from './NeuralAI';
import { TankArenaEngine } from './TankArenaEngine';

interface DifficultyProfile {
    /** 躲弹前瞻时间 (s) */
    evadeLookahead: number;
    /** 躲弹预测反弹次数 */
    evadeMaxBounces: number;
    /** 躲弹额外安全边距 (px) */
    evadeMargin: number;
    /** 开火搜索最大反弹次数 */
    shotMaxBounces: number;
    /** 弹道全角扫描步数 */
    sweepRays: number;
    /** 提前量预判系数 [0..1] */
    leadFactor: number;
    /** 瞄准误差容忍度 (rad) */
    aimToleranceDirect: number;
    aimToleranceBounce: number;
    /** 开火最小反应间隔 (ticks) */
    fireDelayTicks: number;
    /** 角度抖动幅度 (rad，仅新手模式有轻微抖动) */
    aimJitter: number;
    /** 是否启用交叉火力退避与镜像反弹 */
    tacticalPositioning: boolean;
}

const PROFILES: Record<AIDifficulty, DifficultyProfile> = {
    easy: {
        evadeLookahead: 0.32,
        evadeMaxBounces: 0,
        evadeMargin: 2,
        shotMaxBounces: 0,
        sweepRays: 0,
        leadFactor: 0.15,
        aimToleranceDirect: 0.16,
        aimToleranceBounce: 0.09,
        fireDelayTicks: 32,
        aimJitter: 0.14,
        tacticalPositioning: false,
    },
    hard: {
        evadeLookahead: 1.05,
        evadeMaxBounces: 2,
        evadeMargin: 11,
        shotMaxBounces: 1,
        sweepRays: 36,
        leadFactor: 0.78,
        aimToleranceDirect: 0.075,
        aimToleranceBounce: 0.05,
        fireDelayTicks: 6,
        aimJitter: 0.02,
        tacticalPositioning: true,
    },
    master: {
        evadeLookahead: 1.35,
        evadeMaxBounces: 3,
        evadeMargin: 13,
        shotMaxBounces: 2,
        sweepRays: 54,
        leadFactor: 0.96,
        aimToleranceDirect: 0.055,
        aimToleranceBounce: 0.038,
        fireDelayTicks: 0,
        aimJitter: 0,
        tacticalPositioning: true,
    },
    neural: {
        evadeLookahead: 1.35,
        evadeMaxBounces: 3,
        evadeMargin: 13,
        shotMaxBounces: 2,
        sweepRays: 54,
        leadFactor: 0.96,
        aimToleranceDirect: 0.055,
        aimToleranceBounce: 0.038,
        fireDelayTicks: 0,
        aimJitter: 0,
        tacticalPositioning: true,
    },
};

interface ShotPlan {
    angle: number;
    targetId: number;
    bounces: number;
    flightTime: number;
    score: number;
    path: Array<{ x: number; y: number }>;
}

interface PredictedBullet {
    bullet: BulletEntity;
    segments: TrajectorySegment[];
}

export class TacticalAIController {
    private readonly tankId: number;
    private readonly difficulty: AIDifficulty;
    private readonly profile: DifficultyProfile;
    private readonly neuralDelegate: NeuralTacticalAI | null;

    private state: AIStateName = 'HUNT';
    private cachedShot: ShotPlan | null = null;
    private lastSweepTick = -999;
    private lastFireTick = -999;
    private lastPosX = 0;
    private lastPosY = 0;
    private stuckTicks = 0;
    private unstuckTimer = 0;
    private unstuckTurnDir = 1;
    private cachedPath: Array<{ col: number; row: number }> = [];
    private lastPathTick = -999;
    private commitEvadeTicks = 0;
    private lastEvadeAction: { move: number; turn: number } = { move: 0, turn: 0 };
    private ambushShotsInRow = 0;
    private forcePushTicks = 0;

    constructor(tankId: number, difficulty: AIDifficulty = 'master') {
        this.tankId = tankId;
        this.difficulty = difficulty;
        this.profile = PROFILES[difficulty];
        this.neuralDelegate = difficulty === 'neural' ? new NeuralTacticalAI(tankId) : null;
    }

    public reset(): void {
        if (this.neuralDelegate) {
            this.neuralDelegate.reset();
            return;
        }
        this.state = 'HUNT';
        this.cachedShot = null;
        this.lastSweepTick = -999;
        this.lastFireTick = -999;
        this.stuckTicks = 0;
        this.unstuckTimer = 0;
        this.cachedPath = [];
        this.lastPathTick = -999;
        this.commitEvadeTicks = 0;
        this.ambushShotsInRow = 0;
        this.forcePushTicks = 0;
    }

    public computeInput(engine: TankArenaEngine): TankInput {
        if (this.neuralDelegate) {
            return this.neuralDelegate.computeInput(engine);
        }
        const me = engine.tanks.find((t) => t.id === this.tankId);
        if (!me || !me.alive) return EMPTY_INPUT;

        const enemies = engine.tanks.filter((t) => t.alive && t.id !== me.id);
        if (enemies.length === 0) {
            me.aiState = 'HUNT';
            me.aiAimPath = undefined;
            return EMPTY_INPUT;
        }

        const maze = engine.maze;
        const prof = this.profile;

        // 0. 卡墙检测
        const movedDist = Math.hypot(me.x - this.lastPosX, me.y - this.lastPosY);
        this.lastPosX = me.x;
        this.lastPosY = me.y;
        if (this.unstuckTimer > 0) this.unstuckTimer--;
        else if (movedDist < 0.35 && this.state === 'HUNT') {
            this.stuckTicks++;
            if (this.stuckTicks > 24) {
                this.unstuckTimer = 18;
                this.unstuckTurnDir = ((engine.tickCount + me.id) & 1) === 0 ? 1 : -1;
                this.stuckTicks = 0;
            }
        } else {
            this.stuckTicks = Math.max(0, this.stuckTicks - 2);
        }

        // 1. 预测场上所有存活子弹未来轨迹
        const predictedBullets = this.predictAllBullets(engine);

        // 2. 最高优先级：评估致命弹道威胁并执行多动作推演闪避 (EVADE)
        const suddenPush = engine.roundTime > 20;
        const lateDuel = enemies.length === 1 && engine.roundTime > 14;
        const threatScore = this.assessImmediateThreat(me, predictedBullets, suddenPush ? 0.55 : lateDuel ? 0.72 : 1.05);
        const canFire =
            me.fireCooldown <= 0 &&
            engine.tickCount - this.lastFireTick >= prof.fireDelayTicks &&
            engine.countActiveBulletsFor(me.id) < TANK_STATS.maxActiveBullets;

        // 顺手检查当前炮口朝向是否恰好已有必杀且安全的机会炮（边躲边反杀！）
        const opportunisticShot = canFire ? this.checkInstantBarrelKill(me, enemies, maze) : null;

        if (threatScore.underThreat) {
            this.state = 'EVADE';
            me.aiState = this.state;
            const evadeAction = this.chooseBestEvadeAction(me, enemies, predictedBullets, maze);
            this.commitEvadeTicks = 2;
            this.lastEvadeAction = evadeAction;
            const fireNow = Boolean(opportunisticShot);
            if (fireNow) this.lastFireTick = engine.tickCount;
            me.aiAimPath = opportunisticShot?.path;
            return {
                move: evadeAction.move,
                turn: evadeAction.turn,
                fire: fireNow,
            };
        }

        if (this.commitEvadeTicks > 0) {
            this.commitEvadeTicks--;
            // 刚刚躲开危险后短暂保持脱离惯性，避免在子弹边缘反复横跳
            if (threatScore.minClearance < TANK_STATS.radius + TANK_STATS.bulletRadius + prof.evadeMargin * 1.15) {
                me.aiState = 'EVADE';
                return { move: this.lastEvadeAction.move, turn: this.lastEvadeAction.turn, fire: Boolean(opportunisticShot) };
            }
        }

        // 3. 交叉火力避险（FLANK_RETREAT）：同时暴露在 2 名以上敌方直视火力下才战术撤回掩体
        const activeBullets = engine.countActiveBulletsFor(me.id);
        const visibleEnemies = enemies.filter((e) => hasLineOfSight(me.x, me.y, e.x, e.y, maze));
        if (prof.tacticalPositioning && visibleEnemies.length >= 2 && enemies.length >= 2) {
            this.state = 'FLANK_RETREAT';
            me.aiState = this.state;
            const retreatInput = this.computeRetreatInput(me, visibleEnemies.length ? visibleEnemies : enemies, maze, predictedBullets);
            if (opportunisticShot && activeBullets < TANK_STATS.maxActiveBullets) {
                this.lastFireTick = engine.tickCount;
                return { move: retreatInput.move, turn: retreatInput.turn, fire: true };
            }
            return retreatInput;
        }

        if (this.forcePushTicks > 0) this.forcePushTicks--;

        // 4. 弹道解算：寻找最佳直射提前量或 1~2 次反弹绝杀弹道 (KILL_SHOT / PEEK_AMBUSH)
        const needRefresh =
            !this.cachedShot ||
            engine.tickCount - this.lastSweepTick >= (this.difficulty === 'master' ? 3 : 5) ||
            !enemies.some((e) => e.id === this.cachedShot!.targetId);

        let bestShot = this.findDirectOrMirrorShot(me, enemies, maze);
        if (needRefresh) {
            this.lastSweepTick = engine.tickCount;
            if (prof.sweepRays > 0) {
                const sweepShot = this.findSweepBounceShot(me, enemies, maze);
                if (sweepShot && (!bestShot || sweepShot.score > bestShot.score)) {
                    bestShot = sweepShot;
                }
            }
            this.cachedShot = bestShot;
        } else if (this.cachedShot && (!bestShot || this.cachedShot.score > bestShot.score)) {
            // 复检缓存方案是否仍然安全有效
            const recheck = this.verifyShotAngle(me, this.cachedShot.angle, enemies, maze, prof.shotMaxBounces);
            if (recheck) {
                bestShot = recheck;
                this.cachedShot = recheck;
            } else {
                this.cachedShot = bestShot;
            }
        }

        // 若刚刚连续打了两发隔墙反弹压制弹，主动切换前压逼近（声东击西：反弹逼走位 + 贴脸收割！）
        const suppressAmbush = this.forcePushTicks > 0 && bestShot && bestShot.bounces >= 1;

        if (bestShot && !suppressAmbush && activeBullets < TANK_STATS.maxActiveBullets) {
            const isAmbush = bestShot.bounces >= 1 && visibleEnemies.length === 0;
            this.state = isAmbush ? 'PEEK_AMBUSH' : 'KILL_SHOT';
            me.aiState = this.state;
            me.aiAimPath = bestShot.path;

            // 宗师连射封走位：当场上已有自己子弹在飞时，第二发略微偏向敌方逃跑侧形成夹击扇面
            let bracketOffset = 0;
            if (this.difficulty === 'master' && activeBullets >= 1 && bestShot.bounces === 0 && bestShot.flightTime > 0.28) {
                bracketOffset = ((me.shotsFired & 1) === 0 ? 1 : -1) * 0.085;
            }
            const jitter = prof.aimJitter > 0 ? Math.sin(engine.tickCount * 0.37 + me.id * 2.1) * prof.aimJitter : 0;
            const targetAngle = normalizeAngle(bestShot.angle + bracketOffset + jitter);
            const diff = normalizeAngle(targetAngle - me.angle);
            const tol = bestShot.bounces === 0 ? prof.aimToleranceDirect : prof.aimToleranceBounce;
            const turn = Math.abs(diff) < 0.015 ? 0 : Math.max(-1, Math.min(1, diff / (TANK_STATS.turnSpeed * (1 / 60) * 1.4)));

            let fire = false;
            if (Math.abs(diff) <= tol && canFire) {
                // 最终开火前再次验证当前精确炮口不会自伤
                if (this.isAngleSafeFromSelfHit(me, me.angle, maze, bestShot.flightTime)) {
                    fire = true;
                    this.lastFireTick = engine.tickCount;
                    if (isAmbush) {
                        this.ambushShotsInRow++;
                        if (this.ambushShotsInRow >= 3) {
                            this.ambushShotsInRow = 0;
                            this.forcePushTicks = 42; // 连续反弹压制后主动换位前压，打破僵局
                        }
                    } else {
                        this.ambushShotsInRow = 0;
                    }
                }
            }

            // 走位策略：多人混战保持安全距离拉扯，进入 1v1 残局或超过 14s 后主动压迫缩短反应窗！
            let move = 0;
            const duelPressure = enemies.length === 1 || engine.roundTime > 14;
            if (bestShot.bounces === 0) {
                const target = enemies.find((e) => e.id === bestShot!.targetId) || enemies[0];
                const d = Math.hypot(target.x - me.x, target.y - me.y);
                const minSafe = suddenPush ? 62 : duelPressure ? 95 : 125;
                const idealMax = suddenPush ? 105 : duelPressure ? 170 : 275;
                if (d < minSafe) move = -0.7;
                else if (d > idealMax && Math.abs(diff) < 0.6) move = duelPressure ? 1.0 : 0.7;
                else if (fire && !duelPressure) move = -0.5;
            } else if (suddenPush) {
                // 20s 残局拉锯时，反弹打完立即贴近转角强杀
                if (me.fireCooldown > 0.04) move = 0.65;
            }
            if (move !== 0 && !this.isActionSafe(me, move, turn, predictedBullets, maze)) {
                move = 0;
            }

            return { move, turn, fire };
        }

        // 5. 无即刻必杀弹道：迷宫 BFS 战术追击 (HUNT)
        this.state = 'HUNT';
        me.aiState = this.state;
        me.aiAimPath = undefined;

        if (this.unstuckTimer > 0) {
            return { move: -0.85, turn: this.unstuckTurnDir, fire: false };
        }

        const target = this.pickHuntTarget(me, enemies, maze);
        const navInput = this.navigateToward(me, target.x, target.y, maze, engine.tickCount, predictedBullets);
        return navInput;
    }

    /** 预测所有子弹未来路径 */
    private predictAllBullets(engine: TankArenaEngine): PredictedBullet[] {
        const out: PredictedBullet[] = [];
        const prof = this.profile;
        for (let i = 0; i < engine.bullets.length; i++) {
            const b = engine.bullets[i];
            if (!b.alive) continue;
            const remLife = Math.max(0.05, TANK_STATS.bulletLifetime - b.age);
            const lookahead = Math.min(prof.evadeLookahead, remLife);
            const segs = traceBulletTrajectory(
                b.x,
                b.y,
                b.vx,
                b.vy,
                engine.maze,
                lookahead,
                Math.min(prof.evadeMaxBounces, TANK_STATS.bulletMaxBounces - b.bounces),
            );
            out.push({ bullet: b, segments: segs });
        }
        return out;
    }

    /** 采样某子弹在未来时间 t 时的精确坐标 */
    private sampleBulletAt(pb: PredictedBullet, t: number): { x: number; y: number } | null {
        const segs = pb.segments;
        for (let i = 0; i < segs.length; i++) {
            const s = segs[i];
            if (t >= s.tStart && t <= s.tEnd) {
                const dur = s.tEnd - s.tStart;
                const frac = dur > 1e-6 ? (t - s.tStart) / dur : 0;
                return {
                    x: s.x1 + (s.x2 - s.x1) * frac,
                    y: s.y1 + (s.y2 - s.y1) * frac,
                };
            }
        }
        return null;
    }

    /** 判断当前站位是否面临即将命中的子弹威胁 */
    private assessImmediateThreat(
        me: TankEntity,
        predictedBullets: PredictedBullet[],
        maxTti = 1.05,
    ): { underThreat: boolean; minClearance: number; earliestTti: number } {
        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius;
        const dangerR = hitR + this.profile.evadeMargin;
        let minClearance = Infinity;
        let earliestTti = Infinity;
        let underThreat = false;

        for (let i = 0; i < predictedBullets.length; i++) {
            const pb = predictedBullets[i];
            for (let si = 0; si < pb.segments.length; si++) {
                const seg = pb.segments[si];
                // 自己刚发射还未离开自伤保护期的首段子弹不算威胁
                if (
                    pb.bullet.ownerId === me.id &&
                    pb.bullet.bounces === 0 &&
                    seg.bounceIndex === 0 &&
                    pb.bullet.age + seg.tEnd < TANK_STATS.selfHitGraceSec
                ) {
                    continue;
                }
                const info = pointToSegmentDist(me.x, me.y, seg.x1, seg.y1, seg.x2, seg.y2);
                const tAtClosest = seg.tStart + (seg.tEnd - seg.tStart) * info.t;
                if (info.dist < minClearance) minClearance = info.dist;
                if (info.dist < dangerR && tAtClosest < maxTti) {
                    underThreat = true;
                    if (tAtClosest < earliestTti) earliestTti = tAtClosest;
                }
            }
        }

        return { underThreat, minClearance, earliestTti };
    }

    /** 9 动作前向运动学推演：挑选存活余量最大且不钻死角的躲弹机动 */
    private chooseBestEvadeAction(
        me: TankEntity,
        enemies: TankEntity[],
        predictedBullets: PredictedBullet[],
        maze: MazeData,
    ): { move: number; turn: number } {
        const actions = [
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

        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius;
        const stepDt = 0.045;
        const steps = 10; // 0.45s 精细推演窗口（每步子弹仅飞 14.8px < 命中半径，彻底消除采样漏判）
        const nearestEnemy = enemies[0];
        const enemyAngle = nearestEnemy ? Math.atan2(nearestEnemy.y - me.y, nearestEnemy.x - me.x) : me.angle;

        let bestAction = actions[0];
        let bestScore = -Infinity;

        for (let ai = 0; ai < actions.length; ai++) {
            const act = actions[ai];
            let px = me.x;
            let py = me.y;
            let ang = me.angle;
            let minBulletDist = Infinity;
            let hitPenalty = 0;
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
                    if (d < hitR + 4) {
                        hitPenalty += ((hitR + 7 - d) * 260) / (0.12 + t);
                    }
                }
            }

            // 预判敌方直视炮口射线：避开正被敌人瞄准的枪口轴线
            let enemyAimPenalty = 0;
            if (this.profile.tacticalPositioning) {
                for (let ei = 0; ei < enemies.length; ei++) {
                    const e = enemies[ei];
                    const toMe = Math.atan2(py - e.y, px - e.x);
                    const aimErr = Math.abs(normalizeAngle(toMe - e.angle));
                    if (aimErr < 0.22 && hasLineOfSight(e.x, e.y, px, py, maze)) {
                        enemyAimPenalty += (0.22 - aimErr) * 140;
                    }
                }
            }

            // 同时检查推演终点离所有子弹未来线段的横向垂直距离（确保彻底闪出弹道线）
            let lineClearance = Infinity;
            for (let bi = 0; bi < predictedBullets.length; bi++) {
                const pb = predictedBullets[bi];
                for (let si = 0; si < pb.segments.length; si++) {
                    const seg = pb.segments[si];
                    if (seg.tEnd < 0.1) continue;
                    if (pb.bullet.ownerId === me.id && pb.bullet.bounces === 0 && seg.bounceIndex === 0) continue;
                    const d = pointToSegmentDist(px, py, seg.x1, seg.y1, seg.x2, seg.y2).dist;
                    if (d < lineClearance) lineClearance = d;
                }
            }

            const clampedMin = Math.min(minBulletDist, 140);
            const clampedLine = Math.min(lineClearance, 110);
            const faceBonus = Math.cos(normalizeAngle(enemyAngle - ang)) * 8;
            const score = clampedMin * 2.5 + clampedLine * 2.0 - hitPenalty - enemyAimPenalty - wallHits * 14 + faceBonus;

            if (score > bestScore) {
                bestScore = score;
                bestAction = act;
            }
        }

        return bestAction;
    }

    /** 快速检查某个单步动作是否安全（防止追击/瞄准时自己一头撞向飞来的子弹） */
    private isActionSafe(
        me: TankEntity,
        move: number,
        turn: number,
        predictedBullets: PredictedBullet[],
        maze: MazeData,
    ): boolean {
        if (predictedBullets.length === 0) return true;
        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius + 6;
        let px = me.x;
        let py = me.y;
        let ang = me.angle;
        const stepDt = 0.08;
        for (let s = 1; s <= 4; s++) {
            const t = s * stepDt;
            ang = normalizeAngle(ang + turn * TANK_STATS.turnSpeed * stepDt);
            const spd = move >= 0 ? move * TANK_STATS.forwardSpeed : move * TANK_STATS.reverseSpeed;
            const res = resolveCircleMazeCollision(
                px + Math.cos(ang) * spd * stepDt,
                py + Math.sin(ang) * spd * stepDt,
                TANK_STATS.radius,
                maze,
            );
            px = res.x;
            py = res.y;
            for (let bi = 0; bi < predictedBullets.length; bi++) {
                const pb = predictedBullets[bi];
                if (pb.bullet.ownerId === me.id && pb.bullet.bounces === 0 && pb.bullet.age + t < TANK_STATS.selfHitGraceSec) {
                    continue;
                }
                const bp = this.sampleBulletAt(pb, t);
                if (bp && Math.hypot(px - bp.x, py - bp.y) < hitR) {
                    return false;
                }
            }
        }
        return true;
    }

    /** 检查当前炮口角度是否恰好已经锁住敌方坦克（用于边躲边反击） */
    private checkInstantBarrelKill(me: TankEntity, enemies: TankEntity[], maze: MazeData): ShotPlan | null {
        return this.verifyShotAngle(me, me.angle, enemies, maze, Math.min(1, this.profile.shotMaxBounces));
    }

    /**
     * 核心直射 + 墙面镜像反射解算：
     *  - 对每个存活敌人做 2 次迭代速度提前量预判；
     *  - 对近邻墙段计算镜像虚像点，精准命中躲在墙角/走廊后的敌人。
     */
    private findDirectOrMirrorShot(me: TankEntity, enemies: TankEntity[], maze: MazeData): ShotPlan | null {
        const prof = this.profile;
        let best: ShotPlan | null = null;

        for (let ei = 0; ei < enemies.length; ei++) {
            const enemy = enemies[ei];
            const dist0 = Math.hypot(enemy.x - me.x, enemy.y - me.y);
            // 2 次迭代解算移动提前量
            let tFlight = dist0 / TANK_STATS.bulletSpeed;
            let predX = enemy.x + enemy.vx * tFlight * prof.leadFactor;
            let predY = enemy.y + enemy.vy * tFlight * prof.leadFactor;
            tFlight = Math.hypot(predX - me.x, predY - me.y) / TANK_STATS.bulletSpeed;
            predX = Math.max(20, Math.min(maze.width - 20, enemy.x + enemy.vx * tFlight * prof.leadFactor));
            predY = Math.max(20, Math.min(maze.height - 20, enemy.y + enemy.vy * tFlight * prof.leadFactor));

            // 1. 直射检测（预测点 + 实际点双尝试，防止敌人刚拐弯时提前量撞墙）
            const directAngles = [
                Math.atan2(predY - me.y, predX - me.x),
                Math.atan2(enemy.y - me.y, enemy.x - me.x),
            ];
            for (const ang of directAngles) {
                const plan = this.verifyShotAngle(me, ang, enemies, maze, 0);
                if (plan && (!best || plan.score > best.score)) {
                    best = plan;
                }
            }

            // 2. 墙面镜像反射 1-bounce 精准反弹解算
            if (prof.shotMaxBounces >= 1) {
                for (let wi = 0; wi < maze.walls.length; wi++) {
                    const w = maze.walls[wi];
                    let mx: number;
                    let my: number;
                    if (w.axis === 'H') {
                        // 仅反射与双方距离合理的水平墙
                        if (Math.abs(w.y1 - me.y) > 290 && Math.abs(w.y1 - enemy.y) > 290) continue;
                        mx = predX;
                        my = 2 * w.y1 - predY;
                    } else {
                        if (Math.abs(w.x1 - me.x) > 290 && Math.abs(w.x1 - enemy.x) > 290) continue;
                        mx = 2 * w.x1 - predX;
                        my = predY;
                    }
                    const ang = Math.atan2(my - me.y, mx - me.x);
                    const plan = this.verifyShotAngle(me, ang, enemies, maze, 1);
                    if (plan && (!best || plan.score > best.score)) {
                        best = plan;
                    }
                }
            }
        }

        return best;
    }

    /**
     * 360° 多反弹弹道扫描（发现 1~2 次反弹绝杀角度并二次微调精准锁定）
     */
    private findSweepBounceShot(me: TankEntity, enemies: TankEntity[], maze: MazeData): ShotPlan | null {
        const prof = this.profile;
        const rays = prof.sweepRays;
        if (rays <= 0) return null;

        let best: ShotPlan | null = null;
        const step = (Math.PI * 2) / rays;

        for (let i = 0; i < rays; i++) {
            const ang = normalizeAngle(me.angle + i * step);
            const plan = this.verifyShotAngle(me, ang, enemies, maze, prof.shotMaxBounces);
            if (plan && (!best || plan.score > best.score)) {
                best = plan;
            }
        }

        // 在最优角周围做细粒度精修，提升长距离反弹精度
        if (best) {
            const base = best.angle;
            for (const delta of [-step * 0.45, -step * 0.2, step * 0.2, step * 0.45]) {
                const refined = this.verifyShotAngle(me, normalizeAngle(base + delta), enemies, maze, prof.shotMaxBounces);
                if (refined && refined.score > best.score) {
                    best = refined;
                }
            }
        }

        return best;
    }

    /**
     * 物理验证给定发射角能否在 maxBounces 内击中任意敌人，并严格校验不会反杀自己！
     */
    private verifyShotAngle(
        me: TankEntity,
        angle: number,
        enemies: TankEntity[],
        maze: MazeData,
        maxBounces: number,
    ): ShotPlan | null {
        const muzzle = computeSafeMuzzlePos(me.x, me.y, angle, maze);
        if (muzzle.blocked) return null;

        const vx = Math.cos(angle) * TANK_STATS.bulletSpeed;
        const vy = Math.sin(angle) * TANK_STATS.bulletSpeed;
        const maxFlight = maxBounces === 0 ? 1.55 : maxBounces === 1 ? 2.1 : 2.55;
        const segs = traceBulletTrajectory(muzzle.x, muzzle.y, vx, vy, maze, maxFlight, maxBounces);

        const hitR = TANK_STATS.radius + TANK_STATS.bulletRadius - 1.5; // 略微内收，确保命中圆心附近而非擦边
        const selfSafeR = TANK_STATS.radius + TANK_STATS.bulletRadius + 10;
        const pathPts: Array<{ x: number; y: number }> = [{ x: muzzle.x, y: muzzle.y }];

        for (let si = 0; si < segs.length; si++) {
            const seg = segs[si];

            // 先检查是否会在击中敌人之前先反弹打中自己！
            if (seg.bounceIndex > 0 || seg.tEnd >= TANK_STATS.selfHitGraceSec) {
                const selfHitT = segmentCircleHitT(seg.x1, seg.y1, seg.x2, seg.y2, me.x, me.y, selfSafeR);
                if (selfHitT >= 0) {
                    const tSelf = seg.tStart + (seg.tEnd - seg.tStart) * selfHitT;
                    if (seg.bounceIndex > 0 || tSelf >= TANK_STATS.selfHitGraceSec) {
                        return null; // 绝对禁止自杀弹道！
                    }
                }
            }

            // 检查是否命中任意敌人（含考虑其飞行期间的位移预测）
            let hitEnemy: TankEntity | null = null;
            let bestT = 2;
            for (let ei = 0; ei < enemies.length; ei++) {
                const e = enemies[ei];
                const midT = (seg.tStart + seg.tEnd) * 0.5;
                const leadScale = this.profile.leadFactor * Math.min(1, 0.7 / (0.35 + midT));
                const ex = Math.max(18, Math.min(maze.width - 18, e.x + e.vx * midT * leadScale));
                const ey = Math.max(18, Math.min(maze.height - 18, e.y + e.vy * midT * leadScale));
                const tHit = segmentCircleHitT(seg.x1, seg.y1, seg.x2, seg.y2, ex, ey, hitR);
                if (tHit >= 0 && tHit < bestT) {
                    bestT = tHit;
                    hitEnemy = e;
                }
            }

            if (hitEnemy) {
                const hx = seg.x1 + (seg.x2 - seg.x1) * bestT;
                const hy = seg.y1 + (seg.y2 - seg.y1) * bestT;
                pathPts.push({ x: hx, y: hy });
                const flightTime = seg.tStart + (seg.tEnd - seg.tStart) * bestT;
                const turnCost = Math.abs(normalizeAngle(angle - me.angle)) / TANK_STATS.turnSpeed;

                // 评分：飞行越快、反弹越少、转身越快得分越高；反弹阴人仍有极高优先级
                const score =
                    120 -
                    flightTime * 38 -
                    seg.bounceIndex * 18 -
                    turnCost * 26 +
                    (seg.bounceIndex === 0 && flightTime < 0.7 ? 24 : 0);

                return {
                    angle,
                    targetId: hitEnemy.id,
                    bounces: seg.bounceIndex,
                    flightTime,
                    score,
                    path: pathPts,
                };
            }

            pathPts.push({ x: seg.x2, y: seg.y2 });
        }

        return null;
    }

    /** 开火瞬间二次校验：绝不贴墙反弹回脸上自爆 */
    private isAngleSafeFromSelfHit(me: TankEntity, angle: number, maze: MazeData, maxCheckTime: number): boolean {
        const muzzle = computeSafeMuzzlePos(me.x, me.y, angle, maze);
        if (muzzle.blocked) return false;
        const vx = Math.cos(angle) * TANK_STATS.bulletSpeed;
        const vy = Math.sin(angle) * TANK_STATS.bulletSpeed;
        const segs = traceBulletTrajectory(muzzle.x, muzzle.y, vx, vy, maze, Math.min(1.1, maxCheckTime + 0.35), 2);
        const dangerR = TANK_STATS.radius + TANK_STATS.bulletRadius + 7;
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

    /** 交叉火力 / 弹仓耗尽时撤往附近有墙体遮挡的安全格 */
    private computeRetreatInput(
        me: TankEntity,
        threats: TankEntity[],
        maze: MazeData,
        predictedBullets: PredictedBullet[],
    ): TankInput {
        const cur = worldToCell(maze, me.x, me.y);
        const open = maze.openDirs[cur.row][cur.col];
        const candidates: Array<{ col: number; row: number }> = [{ col: cur.col, row: cur.row }];
        if (open.N) candidates.push({ col: cur.col, row: cur.row - 1 });
        if (open.S) candidates.push({ col: cur.col, row: cur.row + 1 });
        if (open.E) candidates.push({ col: cur.col + 1, row: cur.row });
        if (open.W) candidates.push({ col: cur.col - 1, row: cur.row });

        let bestCell = candidates[0];
        let bestSafety = -Infinity;
        for (const c of candidates) {
            const p = cellCenter(maze, c.col, c.row);
            let exposed = 0;
            let minEnemyDist = Infinity;
            for (const e of threats) {
                const d = Math.hypot(p.x - e.x, p.y - e.y);
                if (d < minEnemyDist) minEnemyDist = d;
                if (hasLineOfSight(p.x, p.y, e.x, e.y, maze)) exposed++;
            }
            const safety = (threats.length - exposed) * 140 + Math.min(minEnemyDist, 320);
            if (safety > bestSafety) {
                bestSafety = safety;
                bestCell = c;
            }
        }

        const dst = cellCenter(maze, bestCell.col, bestCell.row);
        return this.steerToPoint(me, dst.x, dst.y, predictedBullets, maze);
    }

    /** 挑选追击目标：综合考虑直线距离与迷宫可达步数 */
    private pickHuntTarget(me: TankEntity, enemies: TankEntity[], maze: MazeData): TankEntity {
        const myCell = worldToCell(maze, me.x, me.y);
        let best = enemies[0];
        let bestCost = Infinity;
        for (const e of enemies) {
            const ec = worldToCell(maze, e.x, e.y);
            const path = findMazePath(maze, myCell.col, myCell.row, ec.col, ec.row);
            const steps = path.length > 0 ? path.length : 30;
            const cost = steps * maze.cellSize + Math.hypot(e.x - me.x, e.y - me.y) * 0.2;
            if (cost < bestCost) {
                bestCost = cost;
                best = e;
            }
        }
        return best;
    }

    /** BFS 迷宫导航 + 切角平滑前瞻 */
    private navigateToward(
        me: TankEntity,
        goalX: number,
        goalY: number,
        maze: MazeData,
        tick: number,
        predictedBullets: PredictedBullet[],
    ): TankInput {
        const myCell = worldToCell(maze, me.x, me.y);
        const goalCell = worldToCell(maze, goalX, goalY);

        if (tick - this.lastPathTick >= 10 || this.cachedPath.length === 0) {
            this.cachedPath = findMazePath(maze, myCell.col, myCell.row, goalCell.col, goalCell.row);
            this.lastPathTick = tick;
        }

        let targetX = goalX;
        let targetY = goalY;

        if (this.cachedPath.length >= 2) {
            // 优先切角直奔更远的无遮挡路点
            let pickIdx = 1;
            if (this.cachedPath.length >= 3) {
                const p2 = cellCenter(maze, this.cachedPath[2].col, this.cachedPath[2].row);
                if (hasLineOfSight(me.x, me.y, p2.x, p2.y, maze, TANK_STATS.radius + 3)) {
                    pickIdx = 2;
                }
            }
            const wp = cellCenter(maze, this.cachedPath[pickIdx].col, this.cachedPath[pickIdx].row);
            targetX = wp.x;
            targetY = wp.y;
        }

        return this.steerToPoint(me, targetX, targetY, predictedBullets, maze);
    }

    /** 坦克底层运动学转向控制器（支持倒车掉头 + 安全防撞弹校验） */
    private steerToPoint(
        me: TankEntity,
        tx: number,
        ty: number,
        predictedBullets: PredictedBullet[],
        maze: MazeData,
    ): TankInput {
        const dist = Math.hypot(tx - me.x, ty - me.y);
        if (dist < 10) return { move: 0, turn: 0, fire: false };

        const desiredAngle = Math.atan2(ty - me.y, tx - me.x);
        const diff = normalizeAngle(desiredAngle - me.angle);

        let move = 1;
        let turn = 0;

        // 目标在正后方且距离较近时，使用倒车机动避免原地掉头浪费时间
        if (Math.abs(diff) > 2.35 && dist < 130) {
            const backDiff = normalizeAngle(desiredAngle + Math.PI - me.angle);
            move = -1;
            turn = Math.abs(backDiff) < 0.08 ? 0 : backDiff > 0 ? 1 : -1;
        } else {
            turn = Math.abs(diff) < 0.08 ? 0 : Math.max(-1, Math.min(1, diff * 2.5));
            if (Math.abs(diff) > 1.25) move = 0; // 大角度先原地快速转正，防止擦墙卡住
            else if (Math.abs(diff) > 0.65) move = 0.55;
            else move = 1;
        }

        // 前进前确认不会主动撞进已有子弹路径
        if (!this.isActionSafe(me, move, turn, predictedBullets, maze)) {
            if (this.isActionSafe(me, 0, turn, predictedBullets, maze)) {
                move = 0;
            } else if (this.isActionSafe(me, -move, turn, predictedBullets, maze)) {
                move = -move;
            }
        }

        return { move, turn, fire: false };
    }
}
