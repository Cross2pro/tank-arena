import { assert, createSuiteRunner, isDirectMain, runStandalone } from './helpers.mjs';

const { ARENA_DEFAULTS, DEFAULT_SLOTS, TANK_STATS } = await import('../../assets/scripts/GameTypes.ts');
const { TutorialManager } = await import('../../assets/scripts/game/TutorialManager.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');

export const suite = createSuiteRunner('新手引导流程与 4 坦克回合积分结算');

suite.test('新手教学 4 阶段完整状态流转（移动 -> 射击 -> 反弹 -> 热身 -> 完成）', () => {
    const tut = new TutorialManager();
    assert.equal(tut.stage, 'move');
    assert.equal(tut.getPrompt().stepIndex, 1);

    // 阶段 1：直接驶入路点触发完成
    const wp = tut.engine.waypoints[0];
    tut.engine.tanks[0].x = wp.x;
    tut.engine.tanks[0].y = wp.y;
    let advanced = false;
    for (let i = 0; i < 90; i++) {
        const res = tut.step(ARENA_DEFAULTS.fixedDt, { move: 0, turn: 0, fire: false });
        if (res.stageAdvanced) {
            advanced = true;
            break;
        }
    }
    assert.equal(advanced, true);
    assert.equal(tut.stage, 'shoot');

    // 阶段 2：对准标靶开火击毁
    const dm = tut.engine.dummies[0];
    const t0 = tut.engine.tanks[0];
    t0.angle = Math.atan2(dm.y - t0.y, dm.x - t0.x);
    t0.fireCooldown = 0;
    advanced = false;
    for (let i = 0; i < 180; i++) {
        const res = tut.step(ARENA_DEFAULTS.fixedDt, { move: 0, turn: 0, fire: i === 0 });
        if (res.stageAdvanced) {
            advanced = true;
            break;
        }
    }
    assert.equal(advanced, true);
    assert.equal(tut.stage, 'ricochet');
    assert.ok((tut.getPrompt().guideLine || []).length === 3, '反弹教学必须提供金色虚线引导');

    // 阶段 3：验证反弹标靶拒绝 0 次反弹直射、接受 >=1 次反弹命中
    const rDm = tut.engine.dummies[0];
    assert.equal(rDm.requireBounce, true);
    // 注入一发未反弹子弹：命中标靶不应击毁它
    tut.engine.bullets.push({
        id: 500,
        ownerId: 0,
        x: rDm.x - 10,
        y: rDm.y,
        vx: TANK_STATS.bulletSpeed,
        vy: 0,
        age: 0.3,
        bounces: 0,
        alive: true,
        trail: [],
    });
    tut.step(ARENA_DEFAULTS.fixedDt, { move: 0, turn: 0, fire: false });
    assert.equal(rDm.alive, true, '未反弹子弹不应完成反弹标靶');

    // 注入一发已反弹子弹：命中即摧毁标靶并推进到 1v1 热身
    tut.engine.bullets.push({
        id: 501,
        ownerId: 0,
        x: rDm.x - 10,
        y: rDm.y,
        vx: TANK_STATS.bulletSpeed,
        vy: 0,
        age: 0.4,
        bounces: 1,
        alive: true,
        trail: [],
    });
    advanced = false;
    for (let i = 0; i < 100; i++) {
        const res = tut.step(ARENA_DEFAULTS.fixedDt, { move: 0, turn: 0, fire: false });
        if (res.stageAdvanced) {
            advanced = true;
            break;
        }
    }
    assert.equal(advanced, true);
    assert.equal(tut.stage, 'spar');

    // 阶段 4：击毁训练 AI 完成全部教学
    tut.engine.tanks[1].alive = false;
    let finishedAll = false;
    for (let i = 0; i < 120; i++) {
        const res = tut.step(ARENA_DEFAULTS.fixedDt, { move: 0, turn: 0, fire: false });
        if (res.finishedAll) {
            finishedAll = true;
            break;
        }
    }
    assert.equal(finishedAll, true);
    assert.equal(tut.stage, 'done');
});

suite.test('4 坦克积分规则：单人生还 +1 分，同归于尽各 +0.5 分，达目标分结束整场', () => {
    const engine = new TankArenaEngine({ seed: 99, slots: [...DEFAULT_SLOTS], targetScore: 2 });
    // 模拟 0 号单人生还
    engine.tanks[1].alive = false;
    engine.tanks[1].deathTick = 5;
    engine.tanks[2].alive = false;
    engine.tanks[2].deathTick = 6;
    engine.tanks[3].alive = false;
    engine.tanks[3].deathTick = 7;
    for (let i = 0; i < 80; i++) engine.step(ARENA_DEFAULTS.fixedDt, {});
    assert.equal(engine.scores[0], 1);
    assert.equal(engine.roundPhase, 'round_over');

    // 开第 2 局模拟 0 号与 1 号同归于尽平局
    engine.startRound(2);
    engine.tanks[2].alive = false;
    engine.tanks[2].deathTick = 10;
    engine.tanks[3].alive = false;
    engine.tanks[3].deathTick = 10;
    engine.tickCount = 200;
    engine.tanks[0].alive = false;
    engine.tanks[0].deathTick = 198;
    engine.tanks[1].alive = false;
    engine.tanks[1].deathTick = 200;
    for (let i = 0; i < 60; i++) engine.step(ARENA_DEFAULTS.fixedDt, {});
    assert.equal(engine.lastRoundDraw, true);
    assert.equal(engine.scores[0], 1.5);
    assert.equal(engine.scores[1], 0.5);
});

if (isDirectMain(import.meta.url)) await runStandalone(suite);
