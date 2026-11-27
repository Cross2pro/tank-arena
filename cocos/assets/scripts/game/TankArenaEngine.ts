/**
 * 坦克对战 · 纯确定性核心仿真引擎（零 Cocos UI 依赖，可在 Node 无头、浏览器工作台与微信小游戏共用）
 *
 * 设计要点：
 *  - 固定时间步长 60Hz（step(dt, inputs)）
 *  - 玩家与 AI 坦克完全共享 TANK_STATS，物理运动/开火/反弹/自伤判定一视同仁
 *  - 经典 Tank Arena 规则：单发致命、反弹子弹可击毁自己、0.85s 同归于尽平局窗口（胜 +1 / 平 +0.5）
 *  - 支持完整状态摘要哈希，为后续联机锁步同步校验打底
 */
import {
    ARENA_DEFAULTS,
    ArenaConfig,
    BulletEntity,
    DEFAULT_TANK_BUFF,
    EMPTY_INPUT,
    MatchEvent,
    MazeData,
    ParticleFX,
    RGB,
    RoundPhase,
    ScorchMark,
    TANK_STATS,
    TankBuffConfig,
    TankEntity,
    TankInput,
    TargetDummy,
    WaypointZone,
} from '../GameTypes';
import {
    computeSafeMuzzlePos,
    normalizeAngle,
    resolveCircleMazeCollision,
    segmentCircleHitT,
    sweepBulletAgainstWalls,
} from './Ballistics';
import { cellCenter, generateMaze } from './MazeGenerator';
import { Prng } from './Prng';

export class TankArenaEngine {
    public maze!: MazeData;
    public tanks: TankEntity[] = [];
    public bullets: BulletEntity[] = [];
    public dummies: TargetDummy[] = [];
    public waypoints: WaypointZone[] = [];
    public particles: ParticleFX[] = [];
    public scorches: ScorchMark[] = [];

    public scores: Record<number, number> = {};
    public roundIndex = 1;
    public targetScore: number;
    public roundPhase: RoundPhase = 'playing';
    public roundTime = 0;
    public roundEndTimer = 0;
    public bannerTimer = 0;
    public tickCount = 0;
    public lastRoundWinnerIds: number[] = [];
    public lastRoundDraw = false;
    public matchWinnerIds: number[] = [];
    public tutorialMode: boolean;

    private readonly baseConfig: ArenaConfig;
    private rng: Prng;
    private nextBulletId = 1;
    private pendingEvents: MatchEvent[] = [];

    constructor(config: ArenaConfig) {
        this.baseConfig = config;
        this.targetScore = config.targetScore ?? ARENA_DEFAULTS.targetScore;
        this.tutorialMode = Boolean(config.tutorialMode);
        this.rng = new Prng(config.seed);
        for (const s of config.slots) {
            this.scores[s.id] = 0;
        }
        this.startRound(1, config.customMaze);
    }

    public startRound(roundNum: number, customMaze?: MazeData): void {
        this.roundIndex = roundNum;
        this.roundPhase = 'playing';
        this.roundTime = 0;
        this.roundEndTimer = 0;
        this.bannerTimer = 0;
        this.lastRoundWinnerIds = [];
        this.lastRoundDraw = false;
        this.bullets = [];
        this.particles = [];
        this.scorches = [];
        this.dummies = [];
        this.waypoints = [];
        this.nextBulletId = 1;

        const roundSeed = (this.baseConfig.seed ^ Math.imul(roundNum, 0x9e3779b1)) >>> 0;
        this.rng = new Prng(roundSeed);
        this.maze =
            customMaze ||
            generateMaze(
                roundSeed,
                this.baseConfig.cols ?? ARENA_DEFAULTS.cols,
                this.baseConfig.rows ?? ARENA_DEFAULTS.rows,
                this.baseConfig.cellSize ?? ARENA_DEFAULTS.cellSize,
            );

        this.tanks = this.baseConfig.slots.map((slot, idx) => {
            const sp = this.maze.spawnCells[idx % this.maze.spawnCells.length];
            const pos = cellCenter(this.maze, sp.col, sp.row);
            const prev = this.tanks.find((t) => t.id === slot.id);
            const bIn = slot.buff || {};
            const buff: TankBuffConfig = {
                maxHp: Math.max(1, Math.min(10, Math.round(bIn.maxHp ?? DEFAULT_TANK_BUFF.maxHp))),
                speedMul: Math.max(0.5, Math.min(2.5, bIn.speedMul ?? DEFAULT_TANK_BUFF.speedMul)),
                turnMul: Math.max(0.5, Math.min(2.5, bIn.turnMul ?? DEFAULT_TANK_BUFF.turnMul)),
                fireRateMul: Math.max(0.5, Math.min(3.0, bIn.fireRateMul ?? DEFAULT_TANK_BUFF.fireRateMul)),
                bulletSpeedMul: Math.max(0.5, Math.min(2.0, bIn.bulletSpeedMul ?? DEFAULT_TANK_BUFF.bulletSpeedMul)),
                maxBullets: Math.max(1, Math.min(12, Math.round(bIn.maxBullets ?? DEFAULT_TANK_BUFF.maxBullets))),
            };
            return {
                id: slot.id,
                name: slot.name,
                color: slot.color,
                hex: slot.hex,
                controller: slot.controller,
                difficulty: slot.difficulty,
                x: pos.x,
                y: pos.y,
                angle: sp.angle,
                vx: 0,
                vy: 0,
                alive: true,
                hp: buff.maxHp,
                maxHp: buff.maxHp,
                hitInvuln: 0,
                buff,
                fireCooldown: 0.25,
                recoil: 0,
                deathTick: -1,
                kills: prev ? prev.kills : 0,
                deaths: prev ? prev.deaths : 0,
                selfKills: prev ? prev.selfKills : 0,
                shotsFired: prev ? prev.shotsFired : 0,
                aiState: undefined,
                aiAimPath: undefined,
            };
        });
    }

    /** 消费本帧产生的音频/UI 事件 */
    public drainEvents(): MatchEvent[] {
        if (this.pendingEvents.length === 0) return [];
        const out = this.pendingEvents;
        this.pendingEvents = [];
        return out;
    }

    /** 动态更新指定坦克的属性强化（立即生效于当前局并持续至后续回合） */
    public updateTankBuff(tankId: number, patch: Partial<TankBuffConfig>): void {
        const buff: TankBuffConfig = {
            maxHp: Math.max(1, Math.min(10, Math.round(patch.maxHp ?? DEFAULT_TANK_BUFF.maxHp))),
            speedMul: Math.max(0.5, Math.min(2.5, patch.speedMul ?? DEFAULT_TANK_BUFF.speedMul)),
            turnMul: Math.max(0.5, Math.min(2.5, patch.turnMul ?? DEFAULT_TANK_BUFF.turnMul)),
            fireRateMul: Math.max(0.5, Math.min(3.0, patch.fireRateMul ?? DEFAULT_TANK_BUFF.fireRateMul)),
            bulletSpeedMul: Math.max(0.5, Math.min(2.0, patch.bulletSpeedMul ?? DEFAULT_TANK_BUFF.bulletSpeedMul)),
            maxBullets: Math.max(1, Math.min(12, Math.round(patch.maxBullets ?? DEFAULT_TANK_BUFF.maxBullets))),
        };
        const slot = this.baseConfig.slots.find((s) => s.id === tankId);
        if (slot) slot.buff = { ...buff };
        const tank = this.tanks.find((t) => t.id === tankId);
        if (tank) {
            const deltaHp = buff.maxHp - tank.maxHp;
            tank.buff = { ...buff };
            tank.maxHp = buff.maxHp;
            if (tank.alive) {
                tank.hp = Math.max(1, Math.min(buff.maxHp, deltaHp > 0 ? tank.hp + deltaHp : Math.min(tank.hp, buff.maxHp)));
            }
        }
    }

    public countActiveBulletsFor(tankId: number): number {
        let count = 0;
        for (let i = 0; i < this.bullets.length; i++) {
            if (this.bullets[i].alive && this.bullets[i].ownerId === tankId) count++;
        }
        return count;
    }

    /**
     * 推进单个固定步长仿真
     */
    public step(dt: number, inputs: Record<number, TankInput>): void {
        this.tickCount++;
        this.updateParticles(dt);

        if (this.roundPhase === 'round_over') {
            this.bannerTimer -= dt;
            if (this.bannerTimer <= 0 && !this.tutorialMode) {
                this.startRound(this.roundIndex + 1);
            }
            return;
        }
        if (this.roundPhase === 'match_over') {
            return;
        }

        this.roundTime += dt;

        // 1. 更新所有存活坦克的转向、移动、墙体滑行与开火
        for (let i = 0; i < this.tanks.length; i++) {
            const tank = this.tanks[i];
            if (!tank.alive) continue;

            const inp = inputs[tank.id] || EMPTY_INPUT;
            const moveCmd = Math.max(-1, Math.min(1, Number.isFinite(inp.move) ? inp.move : 0));
            const turnCmd = Math.max(-1, Math.min(1, Number.isFinite(inp.turn) ? inp.turn : 0));

            if (typeof inp.aimAngle === 'number' && Number.isFinite(inp.aimAngle)) {
                tank.angle = normalizeAngle(inp.aimAngle);
            } else {
                tank.angle = normalizeAngle(tank.angle + turnCmd * TANK_STATS.turnSpeed * tank.buff.turnMul * dt);
            }

            const prevX = tank.x;
            const prevY = tank.y;
            let nextX = prevX;
            let nextY = prevY;
            const hasVecMove =
                (typeof inp.moveX === 'number' && Number.isFinite(inp.moveX)) ||
                (typeof inp.moveY === 'number' && Number.isFinite(inp.moveY));
            if (hasVecMove) {
                let mx = Number.isFinite(inp.moveX) ? (inp.moveX as number) : 0;
                let my = Number.isFinite(inp.moveY) ? (inp.moveY as number) : 0;
                const mag = Math.hypot(mx, my);
                if (mag > 1) {
                    mx /= mag;
                    my /= mag;
                }
                const maxSpd = TANK_STATS.forwardSpeed * tank.buff.speedMul;
                nextX = prevX + mx * maxSpd * dt;
                nextY = prevY + my * maxSpd * dt;
            } else {
                const speed =
                    (moveCmd >= 0 ? moveCmd * TANK_STATS.forwardSpeed : moveCmd * TANK_STATS.reverseSpeed) * tank.buff.speedMul;
                nextX = prevX + Math.cos(tank.angle) * speed * dt;
                nextY = prevY + Math.sin(tank.angle) * speed * dt;
            }

            const resolved = resolveCircleMazeCollision(nextX, nextY, TANK_STATS.radius, this.maze);
            tank.x = resolved.x;
            tank.y = resolved.y;
            tank.vx = dt > 1e-6 ? (tank.x - prevX) / dt : 0;
            tank.vy = dt > 1e-6 ? (tank.y - prevY) / dt : 0;

            if (tank.fireCooldown > 0) tank.fireCooldown = Math.max(0, tank.fireCooldown - dt);
            if (tank.recoil > 0) tank.recoil = Math.max(0, tank.recoil - dt * 5.5);
            if (tank.hitInvuln > 0) tank.hitInvuln = Math.max(0, tank.hitInvuln - dt);

            if (inp.fire && tank.fireCooldown <= 0) {
                this.tryFire(tank);
            }
        }

        // 2. 坦克间弹性分离（防止四辆坦克互相重叠）
        this.resolveTankVsTank();

        // 3. 更新子弹连续运动、反弹与命中检测
        this.updateBullets(dt);

        // 4. 教学模式路点检测
        if (this.waypoints.length > 0) {
            const p0 = this.tanks[0];
            if (p0 && p0.alive) {
                for (const wp of this.waypoints) {
                    if (!wp.reached && Math.hypot(p0.x - wp.x, p0.y - wp.y) <= wp.radius + TANK_STATS.radius * 0.6) {
                        wp.reached = true;
                        this.pendingEvents.push({ type: 'waypoint', x: wp.x, y: wp.y, tankId: p0.id });
                        this.spawnBurst(wp.x, wp.y, [16, 185, 129], 14);
                    }
                }
            }
        }

        // 5. 回合胜负判定（非教学模式）
        if (!this.tutorialMode) {
            this.checkRoundEnd(dt);
        }
    }

    private tryFire(tank: TankEntity): void {
        if (this.countActiveBulletsFor(tank.id) >= tank.buff.maxBullets) return;

        const muzzle = computeSafeMuzzlePos(tank.x, tank.y, tank.angle, this.maze);
        const bSpd = TANK_STATS.bulletSpeed * tank.buff.bulletSpeedMul;
        const vx = Math.cos(tank.angle) * bSpd;
        const vy = Math.sin(tank.angle) * bSpd;

        this.bullets.push({
            id: this.nextBulletId++,
            ownerId: tank.id,
            x: muzzle.x,
            y: muzzle.y,
            vx,
            vy,
            age: 0,
            bounces: 0,
            alive: true,
            trail: [{ x: muzzle.x, y: muzzle.y }],
        });

        tank.fireCooldown = TANK_STATS.fireCooldown / tank.buff.fireRateMul;
        tank.recoil = 1;
        tank.shotsFired++;

        this.pendingEvents.push({ type: 'fire', x: muzzle.x, y: muzzle.y, tankId: tank.id });
        this.particles.push({
            x: muzzle.x,
            y: muzzle.y,
            vx: vx * 0.12,
            vy: vy * 0.12,
            life: 0.09,
            maxLife: 0.09,
            size: 7.5,
            color: [251, 191, 36],
            kind: 'muzzle',
        });
    }

    private resolveTankVsTank(): void {
        const minDist = TANK_STATS.radius * 2;
        const minDistSq = minDist * minDist;
        for (let i = 0; i < this.tanks.length; i++) {
            const a = this.tanks[i];
            if (!a.alive) continue;
            for (let j = i + 1; j < this.tanks.length; j++) {
                const b = this.tanks[j];
                if (!b.alive) continue;
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const dSq = dx * dx + dy * dy;
                if (dSq < minDistSq && dSq > 1e-8) {
                    const d = Math.sqrt(dSq);
                    const overlap = (minDist - d) * 0.5;
                    const nx = dx / d;
                    const ny = dy / d;
                    const ra = resolveCircleMazeCollision(a.x - nx * overlap, a.y - ny * overlap, TANK_STATS.radius, this.maze);
                    const rb = resolveCircleMazeCollision(b.x + nx * overlap, b.y + ny * overlap, TANK_STATS.radius, this.maze);
                    a.x = ra.x;
                    a.y = ra.y;
                    b.x = rb.x;
                    b.y = rb.y;
                }
            }
        }
    }

    private updateBullets(dt: number): void {
        const hitRadiusTank = TANK_STATS.radius + TANK_STATS.bulletRadius;
        for (let i = 0; i < this.bullets.length; i++) {
            const b = this.bullets[i];
            if (!b.alive) continue;

            b.age += dt;
            if (b.age >= TANK_STATS.bulletLifetime) {
                b.alive = false;
                continue;
            }

            let remDt = dt;
            let guard = 0;
            while (remDt > 1e-6 && b.alive && guard++ < 4) {
                const dx = b.vx * remDt;
                const dy = b.vy * remDt;
                const wallHit = sweepBulletAgainstWalls(b.x, b.y, dx, dy, TANK_STATS.bulletRadius, this.maze);
                const segEndX = wallHit ? wallHit.x : b.x + dx;
                const segEndY = wallHit ? wallHit.y : b.y + dy;

                // 检查该位移段是否击中任何存活坦克
                let hitTank: TankEntity | null = null;
                let bestTankT = 2;
                for (let ti = 0; ti < this.tanks.length; ti++) {
                    const tank = this.tanks[ti];
                    if (!tank.alive) continue;
                    // 刚出膛短暂保护自己，避免炮口自爆；超过自伤保护时间后反弹子弹同样会杀掉自己！
                    if (tank.id === b.ownerId && b.age < TANK_STATS.selfHitGraceSec && b.bounces === 0) {
                        continue;
                    }
                    const tHit = segmentCircleHitT(b.x, b.y, segEndX, segEndY, tank.x, tank.y, hitRadiusTank);
                    if (tHit >= 0 && tHit < bestTankT) {
                        bestTankT = tHit;
                        hitTank = tank;
                    }
                }

                // 检查是否击中教学标靶
                let hitDummy: TargetDummy | null = null;
                let bestDummyT = bestTankT;
                for (let di = 0; di < this.dummies.length; di++) {
                    const dm = this.dummies[di];
                    if (!dm.alive) continue;
                    const tHit = segmentCircleHitT(
                        b.x,
                        b.y,
                        segEndX,
                        segEndY,
                        dm.x,
                        dm.y,
                        dm.radius + TANK_STATS.bulletRadius,
                    );
                    if (tHit >= 0 && tHit < bestDummyT) {
                        bestDummyT = tHit;
                        hitDummy = dm;
                        hitTank = null;
                    }
                }

                if (hitTank) {
                    b.x = b.x + (segEndX - b.x) * bestTankT;
                    b.y = b.y + (segEndY - b.y) * bestTankT;
                    b.alive = false;
                    this.damageTank(hitTank, b.ownerId);
                    break;
                }

                if (hitDummy) {
                    b.x = b.x + (segEndX - b.x) * bestDummyT;
                    b.y = b.y + (segEndY - b.y) * bestDummyT;
                    b.alive = false;
                    if (!hitDummy.requireBounce || b.bounces >= 1) {
                        hitDummy.alive = false;
                        this.spawnBurst(hitDummy.x, hitDummy.y, [245, 158, 11], 18);
                        this.pendingEvents.push({ type: 'dummy_hit', x: hitDummy.x, y: hitDummy.y, killerId: b.ownerId });
                    } else {
                        this.spawnBurst(b.x, b.y, [148, 163, 184], 8);
                    }
                    break;
                }

                if (wallHit) {
                    b.x = wallHit.x + wallHit.nx * 0.08;
                    b.y = wallHit.y + wallHit.ny * 0.08;
                    b.bounces++;
                    if (b.bounces > TANK_STATS.bulletMaxBounces) {
                        b.alive = false;
                        this.spawnBurst(b.x, b.y, [71, 85, 105], 5);
                        break;
                    }
                    const dot = b.vx * wallHit.nx + b.vy * wallHit.ny;
                    b.vx = b.vx - 2 * dot * wallHit.nx;
                    b.vy = b.vy - 2 * dot * wallHit.ny;
                    remDt *= 1 - wallHit.t;
                    this.pendingEvents.push({ type: 'bounce', x: wallHit.x, y: wallHit.y, tankId: b.ownerId });
                    this.spawnSparks(wallHit.x, wallHit.y, wallHit.nx, wallHit.ny, 4);
                } else {
                    b.x = segEndX;
                    b.y = segEndY;
                    remDt = 0;
                }
            }

            if (b.alive) {
                b.trail.push({ x: b.x, y: b.y });
                if (b.trail.length > 7) b.trail.shift();
            }
        }

        if (this.bullets.length > 40) {
            this.bullets = this.bullets.filter((b) => b.alive);
        }
    }

    private damageTank(victim: TankEntity, killerId: number): void {
        if (!victim.alive) return;
        if (victim.hitInvuln > 0) return;

        victim.hp = Math.max(0, victim.hp - 1);
        if (victim.hp > 0) {
            // 护甲/额外生命抵挡本次命中，触发短暂受击无敌保护与破盾特效
            victim.hitInvuln = 0.35;
            this.particles.push({
                x: victim.x,
                y: victim.y,
                vx: 0,
                vy: 0,
                life: 0.28,
                maxLife: 0.28,
                size: TANK_STATS.radius + 4,
                color: [56, 189, 248],
                kind: 'ring',
            });
            this.spawnBurst(victim.x, victim.y, [56, 189, 248], 12);
            this.pendingEvents.push({
                type: 'armor_hit',
                x: victim.x,
                y: victim.y,
                tankId: victim.id,
                killerId,
                hpLeft: victim.hp,
            });
            return;
        }
        this.destroyTank(victim, killerId);
    }

    private destroyTank(victim: TankEntity, killerId: number): void {
        if (!victim.alive) return;
        victim.alive = false;
        victim.deathTick = this.tickCount;
        victim.deaths++;

        const isSelfKill = victim.id === killerId;
        if (isSelfKill) {
            victim.selfKills++;
        } else {
            const killer = this.tanks.find((t) => t.id === killerId);
            if (killer) killer.kills++;
        }

        this.scorches.push({ x: victim.x, y: victim.y, radius: TANK_STATS.radius * 1.45, alpha: 0.32 });
        this.spawnExplosion(victim.x, victim.y, victim.color);
        this.pendingEvents.push({
            type: 'kill',
            x: victim.x,
            y: victim.y,
            tankId: victim.id,
            killerId,
            isSelfKill,
        });
    }

    private checkRoundEnd(dt: number): void {
        const alive = this.tanks.filter((t) => t.alive);
        if (alive.length > 1) {
            this.roundEndTimer = 0;
            return;
        }

        this.roundEndTimer += dt;
        // 若所有坦克都阵亡且场上已无可能影响结果的逻辑，缩短等待
        const waitLimit = alive.length === 0 ? Math.min(0.45, ARENA_DEFAULTS.roundEndGraceSec) : ARENA_DEFAULTS.roundEndGraceSec;
        if (this.roundEndTimer < waitLimit) return;

        // 结算本局得分（参考截图 OLD RULES: win 1 / draw 0.5）
        let winnerIds: number[] = [];
        let isDraw = false;
        if (alive.length === 1) {
            winnerIds = [alive[0].id];
            this.scores[alive[0].id] = (this.scores[alive[0].id] || 0) + 1;
        } else {
            // 全部阵亡：最后同时阵亡的竞争者平分 0.5 分
            isDraw = true;
            const maxDeathTick = Math.max(...this.tanks.map((t) => t.deathTick));
            const graceTicks = Math.ceil(ARENA_DEFAULTS.roundEndGraceSec / ARENA_DEFAULTS.fixedDt);
            const contenders = this.tanks.filter((t) => maxDeathTick - t.deathTick <= graceTicks);
            winnerIds = contenders.map((t) => t.id);
            for (const id of winnerIds) {
                this.scores[id] = (this.scores[id] || 0) + 0.5;
            }
        }

        this.lastRoundWinnerIds = winnerIds;
        this.lastRoundDraw = isDraw;

        // 检查整场是否有人达到目标胜分
        const topScore = Math.max(...Object.values(this.scores));
        if (topScore >= this.targetScore) {
            this.roundPhase = 'match_over';
            this.matchWinnerIds = Object.entries(this.scores)
                .filter(([, sc]) => sc >= topScore - 1e-6)
                .map(([id]) => Number(id));
            this.pendingEvents.push({
                type: 'match_end',
                winnerIds: this.matchWinnerIds,
                isDraw: this.matchWinnerIds.length > 1,
            });
        } else {
            this.roundPhase = 'round_over';
            this.bannerTimer = ARENA_DEFAULTS.roundBannerSec;
            this.pendingEvents.push({ type: 'round_end', winnerIds, isDraw });
        }
    }

    private spawnSparks(x: number, y: number, nx: number, ny: number, count: number): void {
        const baseAngle = Math.atan2(ny, nx);
        for (let i = 0; i < count; i++) {
            const ang = baseAngle + this.rng.range(-0.9, 0.9);
            const spd = this.rng.range(60, 150);
            this.particles.push({
                x,
                y,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd,
                life: 0.18,
                maxLife: 0.18,
                size: this.rng.range(1.8, 3.2),
                color: [245, 158, 11],
                kind: 'spark',
            });
        }
    }

    private spawnBurst(x: number, y: number, color: RGB, count: number): void {
        for (let i = 0; i < count; i++) {
            const ang = this.rng.range(0, Math.PI * 2);
            const spd = this.rng.range(50, 210);
            const maxLife = this.rng.range(0.25, 0.55);
            this.particles.push({
                x,
                y,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd,
                life: maxLife,
                maxLife,
                size: this.rng.range(2.5, 5.5),
                color,
                kind: 'spark',
            });
        }
    }

    private spawnExplosion(x: number, y: number, tankColor: RGB): void {
        // 冲击波环
        this.particles.push({
            x,
            y,
            vx: 0,
            vy: 0,
            life: 0.38,
            maxLife: 0.38,
            size: 10,
            color: tankColor,
            kind: 'ring',
        });
        // 坦克碎片与火焰火花
        this.spawnBurst(x, y, tankColor, 16);
        this.spawnBurst(x, y, [249, 115, 22], 14);
        this.spawnBurst(x, y, [51, 65, 85], 8);
    }

    private updateParticles(dt: number): void {
        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i];
            p.life -= dt;
            if (p.life <= 0) {
                this.particles.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vx *= 0.93;
            p.vy *= 0.93;
            if (p.kind === 'ring') {
                p.size += 115 * dt;
            }
        }
    }

    /** 确定性状态校验指纹（供联机锁步防不同步验证与回归测试使用） */
    public computeStateHash(): number {
        let h = 2166136261 >>> 0;
        const mix = (n: number) => {
            const q = Math.round(n * 100) | 0;
            h ^= q & 0xff;
            h = Math.imul(h, 16777619) >>> 0;
            h ^= (q >>> 8) & 0xff;
            h = Math.imul(h, 16777619) >>> 0;
        };
        mix(this.tickCount);
        for (const t of this.tanks) {
            mix(t.x);
            mix(t.y);
            mix(t.angle);
            mix(t.alive ? 1 : 0);
        }
        for (const b of this.bullets) {
            if (!b.alive) continue;
            mix(b.x);
            mix(b.y);
            mix(b.vx);
            mix(b.vy);
        }
        return h >>> 0;
    }
}
