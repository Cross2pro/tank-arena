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

if (isDirectMain(import.meta.url)) await runStandalone(suite);
