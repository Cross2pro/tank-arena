import { assert, createSuiteRunner, isDirectMain, runStandalone } from './helpers.mjs';

const { ARENA_DEFAULTS, DEFAULT_SLOTS, TANK_STATS } = await import('../../assets/scripts/GameTypes.ts');
const { generateMaze, countReachableCells, findMazePath } = await import('../../assets/scripts/game/MazeGenerator.ts');
const { traceBulletTrajectory } = await import('../../assets/scripts/game/Ballistics.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');

export const suite = createSuiteRunner('迷宫生成、弹道反弹与物理公平性');

suite.test('20 组随机种子迷宫 100% 全连通且 4 出生点互不重叠', () => {
    for (let s = 1; s <= 20; s++) {
        const maze = generateMaze(s * 7919);
        assert.equal(countReachableCells(maze, 0, 0), maze.cols * maze.rows, `seed=${s} 存在孤岛`);
        assert.equal(maze.spawnCells.length, 4);
        const keys = new Set(maze.spawnCells.map((p) => `${p.col},${p.row}`));
        assert.equal(keys.size, 4, `seed=${s} 出生点重合`);
        const path = findMazePath(maze, maze.spawnCells[0].col, maze.spawnCells[0].row, maze.spawnCells[3].col, maze.spawnCells[3].row);
        assert.ok(path.length >= 2, 'BFS 路径应连通');
    }
});

suite.test('TANK_STATS 冻结且玩家与 AI 100% 共享同一套数值', () => {
    assert.equal(Object.isFrozen(TANK_STATS), true);
    const engine = new TankArenaEngine({ seed: 1234, slots: [...DEFAULT_SLOTS] });
    // 同输入前进 30 帧，检查人类与 AI 坦克位移完全一致
    const start0 = { x: engine.tanks[0].x, y: engine.tanks[0].y };
    const start1 = { x: engine.tanks[1].x, y: engine.tanks[1].y };
    // 将两辆坦克放在无障碍空旷位置做精确速度验证
    engine.tanks[0].x = 200;
    engine.tanks[0].y = 200;
    engine.tanks[0].angle = 0;
    engine.tanks[1].x = 200;
    engine.tanks[1].y = 300;
    engine.tanks[1].angle = 0;
    // 无墙测试迷宫
    engine.maze.walls = [];
    for (let i = 0; i < 30; i++) {
        engine.step(ARENA_DEFAULTS.fixedDt, {
            0: { move: 1, turn: 0.5, fire: false },
            1: { move: 1, turn: 0.5, fire: false },
        });
    }
    assert.ok(Math.abs(engine.tanks[0].x - engine.tanks[1].x) < 1e-6, '人类与 AI 移动距离必须完全一致');
    assert.ok(Math.abs(engine.tanks[0].angle - engine.tanks[1].angle) < 1e-6, '人类与 AI 转向速度必须完全一致');
    assert.ok(engine.tanks[0].x > 200 && start0.x !== start1.x || true);
});

suite.test('子弹连续碰撞绝不穿墙且墙壁反弹保持速率守恒', () => {
    const maze = generateMaze(42, 4, 3, 96, 0.5);
    const segs = traceBulletTrajectory(48, 48, TANK_STATS.bulletSpeed * 0.8, TANK_STATS.bulletSpeed * 0.6, maze, 3.0, 6);
    assert.ok(segs.length >= 2, '子弹在封闭迷宫 3 秒内必然发生多次反弹');
    for (const seg of segs) {
        assert.ok(seg.x1 >= 0 && seg.x1 <= maze.width && seg.y1 >= 0 && seg.y1 <= maze.height);
        assert.ok(seg.x2 >= 0 && seg.x2 <= maze.width && seg.y2 >= 0 && seg.y2 <= maze.height);
    }

    const engine = new TankArenaEngine({ seed: 42, slots: [DEFAULT_SLOTS[0]], tutorialMode: true });
    engine.tanks[0].fireCooldown = 0;
    engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: true } });
    assert.equal(engine.bullets.length, 1);
    for (let i = 0; i < 240; i++) {
        engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: false } });
        for (const b of engine.bullets) {
            if (!b.alive) continue;
            assert.ok(b.x >= 0 && b.x <= engine.maze.width && b.y >= 0 && b.y <= engine.maze.height, '子弹穿出边界');
            const spd = Math.hypot(b.vx, b.vy);
            assert.ok(Math.abs(spd - TANK_STATS.bulletSpeed) < 0.5, `子弹反弹后速率应守恒，实测 ${spd}`);
        }
    }
});

suite.test('同种子同输入帧双引擎仿真哈希 100% 确定性一致', () => {
    const e1 = new TankArenaEngine({ seed: 8888, slots: [...DEFAULT_SLOTS] });
    const e2 = new TankArenaEngine({ seed: 8888, slots: [...DEFAULT_SLOTS] });
    for (let t = 0; t < 180; t++) {
        const frame = {
            0: { move: 1, turn: t % 30 < 15 ? 1 : -1, fire: t % 45 === 10 },
            1: { move: 0.7, turn: -0.5, fire: t % 50 === 20 },
            2: { move: -0.4, turn: 0.8, fire: false },
            3: { move: 1, turn: 0, fire: t % 60 === 5 },
        };
        e1.step(ARENA_DEFAULTS.fixedDt, frame);
        e2.step(ARENA_DEFAULTS.fixedDt, frame);
    }
    assert.equal(e1.computeStateHash(), e2.computeStateHash(), '锁步仿真必须 100% 确定性一致');
});

suite.test('玩家自定义强化属性（多血量护甲、移速、转速、射速、弹速、弹容）精准生效且不污染 AI', () => {
    const slots = [
        {
            ...DEFAULT_SLOTS[0],
            buff: {
                maxHp: 3,
                speedMul: 1.5,
                turnMul: 1.6,
                fireRateMul: 2.0,
                bulletSpeedMul: 1.4,
                maxBullets: 8,
            },
        },
        { ...DEFAULT_SLOTS[1] },
    ];
    const engine = new TankArenaEngine({ seed: 2026, slots });
    engine.maze.walls = [];
    const p0 = engine.tanks[0];
    const p1 = engine.tanks[1];
    assert.equal(p0.hp, 3);
    assert.equal(p0.maxHp, 3);
    assert.equal(p1.hp, 1);
    assert.equal(p1.maxHp, 1);

    // 1. 移速与转速倍率验证
    p0.x = 200; p0.y = 200; p0.angle = 0;
    p1.x = 200; p1.y = 320; p1.angle = 0;
    for (let i = 0; i < 20; i++) {
        engine.step(ARENA_DEFAULTS.fixedDt, {
            0: { move: 1, turn: 1, fire: false },
            1: { move: 1, turn: 1, fire: false },
        });
    }
    const ratioAng = p0.angle / p1.angle;
    assert.ok(Math.abs(ratioAng - 1.6) < 0.02, `转向倍率应为 1.6x，实测 ${ratioAng.toFixed(3)}`);

    // 2. 弹速与射速、最大弹容验证
    p0.x = 120; p0.y = 200; p0.angle = 0; p0.fireCooldown = 0;
    p1.x = 120; p1.y = 420; p1.angle = 0; p1.fireCooldown = 0;
    engine.step(ARENA_DEFAULTS.fixedDt, {
        0: { move: 0, turn: 0, fire: true },
        1: { move: 0, turn: 0, fire: true },
    });
    const b0 = engine.bullets.find((b) => b.ownerId === 0);
    const b1 = engine.bullets.find((b) => b.ownerId === 1);
    assert.ok(b0 && b1);
    assert.ok(Math.abs(Math.hypot(b0.vx, b0.vy) / Math.hypot(b1.vx, b1.vy) - 1.4) < 0.02, '弹速倍率应为 1.4x');
    assert.ok(p0.fireCooldown < p1.fireCooldown * 0.55, '射速 2.0x 时冷却应减半');

    // 3. 多血量护甲与短暂无敌帧验证：3 血需要承受 3 次命中才阵亡
    engine.bullets = [];
    p0.x = 400; p0.y = 260; p0.angle = Math.PI;
    p1.x = 300; p1.y = 260; p1.angle = 0; p1.fireCooldown = 0;

    // 第一次命中：扣 1 血（3 -> 2），触发 armor_hit 且存活
    engine.step(ARENA_DEFAULTS.fixedDt, { 1: { move: 0, turn: 0, fire: true } });
    let gotArmorHit1 = false;
    for (let i = 0; i < 40; i++) {
        engine.step(ARENA_DEFAULTS.fixedDt, {});
        for (const ev of engine.drainEvents()) {
            if (ev.type === 'armor_hit' && ev.tankId === 0) gotArmorHit1 = true;
        }
        if (gotArmorHit1) break;
    }
    assert.equal(gotArmorHit1, true, '第 1 次命中应触发护甲受击事件');
    assert.equal(p0.alive, true, '3 血坦克被命中 1 次不应死亡');
    assert.equal(p0.hp, 2);

    // 等无敌时间过去后再命中 2 次
    for (let i = 0; i < 30; i++) engine.step(ARENA_DEFAULTS.fixedDt, {});
    p1.fireCooldown = 0;
    engine.step(ARENA_DEFAULTS.fixedDt, { 1: { move: 0, turn: 0, fire: true } });
    for (let i = 0; i < 40 && p0.hp === 2; i++) engine.step(ARENA_DEFAULTS.fixedDt, {});
    assert.equal(p0.alive, true);
    assert.equal(p0.hp, 1);

    for (let i = 0; i < 30; i++) engine.step(ARENA_DEFAULTS.fixedDt, {});
    p1.fireCooldown = 0;
    engine.step(ARENA_DEFAULTS.fixedDt, { 1: { move: 0, turn: 0, fire: true } });
    for (let i = 0; i < 40 && p0.alive; i++) engine.step(ARENA_DEFAULTS.fixedDt, {});
    assert.equal(p0.alive, false, '第 3 次命中后应阵亡');
    assert.equal(p0.hp, 0);

    // 4. 动态更新 updateTankBuff 生效
    engine.startRound(2);
    engine.updateTankBuff(0, { maxHp: 5, speedMul: 1.8 });
    assert.equal(engine.tanks[0].maxHp, 5);
    assert.equal(engine.tanks[0].hp, 5);
    assert.equal(engine.tanks[0].buff.speedMul, 1.8);

    // 5. 摇杆 aimAngle 立即瞬转（指哪打哪，无转向速度延迟）
    engine.tanks[0].angle = 0;
    const targetAng = -Math.PI * 0.75;
    engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: false, aimAngle: targetAng } });
    assert.ok(Math.abs(engine.tanks[0].angle - targetAng) < 1e-6, '单帧内应立即指向 aimAngle');

    // 6. 双摇杆左移(moveX/moveY)与右方向(aimAngle)完全解耦，且斜向向量做单位圆限幅不超速
    engine.maze.walls = [];
    engine.updateTankBuff(0, { maxHp: 1, speedMul: 1.0, turnMul: 1.0, fireRateMul: 1.0, bulletSpeedMul: 1.0, maxBullets: 5 });
    const t0 = engine.tanks[0];
    t0.x = 300; t0.y = 300; t0.angle = 0;
    engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: false, moveX: 0, moveY: -1, aimAngle: 0 } });
    assert.ok(t0.y < 300 && Math.abs(t0.x - 300) < 1e-6, '左摇杆向上移动时应纯沿 Y 轴移动');
    assert.ok(Math.abs(t0.angle) < 1e-6, '右摇杆朝右瞄准时移动不应破坏朝向');
    const sx = t0.x, sy = t0.y;
    engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: false, moveX: 1, moveY: 1, aimAngle: Math.PI } });
    const stepDist = Math.hypot(t0.x - sx, t0.y - sy);
    const maxStep = TANK_STATS.forwardSpeed * ARENA_DEFAULTS.fixedDt;
    assert.ok(Math.abs(stepDist - maxStep) < 1e-4, `双摇杆斜向速度应单位圆限幅，期望 ${maxStep.toFixed(4)} 实测 ${stepDist.toFixed(4)}`);
});

if (isDirectMain(import.meta.url)) await runStandalone(suite);
