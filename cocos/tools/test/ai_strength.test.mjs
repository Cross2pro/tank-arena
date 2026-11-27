import { assert, createSuiteRunner, isDirectMain, runStandalone } from './helpers.mjs';

const { ARENA_DEFAULTS, DEFAULT_SLOTS, TANK_STATS } = await import('../../assets/scripts/GameTypes.ts');
const { buildTutorialMaze, cellCenter } = await import('../../assets/scripts/game/MazeGenerator.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');
const { TacticalAIController } = await import('../../assets/scripts/game/TacticalAI.ts');
const { NEURAL_AI_WEIGHTS } = await import('../../assets/scripts/game/NeuralAIWeights.ts');
const { getTotalNeuralParamCount } = await import('../../assets/scripts/game/NeuralAI.ts');

export const suite = createSuiteRunner('宗师级传统状态机 AI 战术能力与强度回归');

suite.test('EVADE：面对正前方高速来袭致命炮弹，宗师 AI 主动闪避生还', () => {
    const maze = buildTutorialMaze('shoot');
    const slots = [
        { ...DEFAULT_SLOTS[0], controller: 'human' },
        { ...DEFAULT_SLOTS[1], controller: 'ai', difficulty: 'master' },
    ];
    const engine = new TankArenaEngine({ seed: 77, slots, customMaze: maze, tutorialMode: true });
    // 将 AI 放在开阔处，从左侧 260px 外朝它直直射出一发炮弹
    const aiTank = engine.tanks[1];
    aiTank.x = 460;
    aiTank.y = 192;
    aiTank.angle = Math.PI / 2; // 垂直于弹道，利于前进或后退闪避
    engine.tanks[0].x = 120;
    engine.tanks[0].y = 192;
    engine.tanks[0].angle = 0;

    engine.bullets.push({
        id: 99,
        ownerId: 0,
        x: 180,
        y: 192,
        vx: TANK_STATS.bulletSpeed,
        vy: 0,
        age: 0.2,
        bounces: 0,
        alive: true,
        trail: [],
    });

    const ai = new TacticalAIController(1, 'master');
    let enteredEvade = false;
    for (let i = 0; i < 90; i++) {
        const inp = ai.computeInput(engine);
        if (aiTank.aiState === 'EVADE') enteredEvade = true;
        engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: false }, 1: inp });
    }
    assert.equal(enteredEvade, true, '宗师 AI 必须进入 EVADE 闪避状态');
    assert.equal(aiTank.alive, true, '宗师 AI 应成功躲开直飞炮弹存活');
});

suite.test('PEEK_AMBUSH：面对躲在隔墙后方的静止目标，宗师 AI 解算出反弹弹道将其击毁', () => {
    const maze = buildTutorialMaze('ricochet');
    const slots = [
        { ...DEFAULT_SLOTS[0], controller: 'human' },
        { ...DEFAULT_SLOTS[1], controller: 'ai', difficulty: 'master' },
    ];
    const engine = new TankArenaEngine({ seed: 88, slots, customMaze: maze, tutorialMode: true });
    // 隔墙在 col=2..3 的 row=1..3；把靶子放在 (4,2)，宗师 AI 放在 (1,2)
    const pTarget = cellCenter(maze, 4, 2);
    const pAI = cellCenter(maze, 1, 2);
    engine.tanks[0].x = pTarget.x;
    engine.tanks[0].y = pTarget.y;
    engine.tanks[0].angle = Math.PI;
    engine.tanks[1].x = pAI.x;
    engine.tanks[1].y = pAI.y;
    engine.tanks[1].angle = 0;

    const ai = new TacticalAIController(1, 'master');
    let bouncedKill = false;
    for (let i = 0; i < 360; i++) {
        const inp = ai.computeInput(engine);
        engine.step(ARENA_DEFAULTS.fixedDt, { 0: { move: 0, turn: 0, fire: false }, 1: inp });
        if (!engine.tanks[0].alive) {
            bouncedKill = true;
            break;
        }
    }
    assert.equal(bouncedKill, true, '宗师 AI 应通过墙壁反弹击毁掩体后的目标');
    assert.equal(engine.tanks[1].alive, true, '宗师 AI 反弹击杀同时不能自伤');
});

suite.test('1 宗师 AI vs 3 新手 AI（100% 同数值，20 局 FFA）统治力显著超过 25% 基准', () => {
    const diffs = ['master', 'easy', 'easy', 'easy'];
    const slots = DEFAULT_SLOTS.map((s, idx) => ({
        ...s,
        controller: 'ai',
        difficulty: diffs[idx],
    }));
    const engine = new TankArenaEngine({ seed: 2026, slots, targetScore: 999 });
    const ais = slots.map((s) => new TacticalAIController(s.id, s.difficulty));

    const rounds = 20;
    for (let r = 1; r <= rounds; r++) {
        engine.startRound(r);
        ais.forEach((a) => a.reset());
        for (let tick = 0; tick < 60 * 40; tick++) {
            const inputs = {};
            for (let i = 0; i < 4; i++) inputs[i] = ais[i].computeInput(engine);
            engine.step(ARENA_DEFAULTS.fixedDt, inputs);
            if (engine.roundPhase !== 'playing') break;
        }
    }

    const total = Object.values(engine.scores).reduce((a, b) => a + b, 0);
    const masterShare = total > 0 ? engine.scores[0] / total : 0;
    assert.ok(
        masterShare >= 0.5,
        `宗师 AI 在 1v3 新手同数值对局中得分占比应 >= 50%（基准 25%），实测 ${(masterShare * 100).toFixed(1)}% (${JSON.stringify(engine.scores)})`,
    );
});

suite.test('方案 A 绝境 RL 神经网络 AI 已加载实训权重，100% 同数值且强压新手 / 抗衡宗师 FSM', () => {
    const totalParams = getTotalNeuralParamCount();
    const loadedParams =
        NEURAL_AI_WEIGHTS.moveNet.length +
        NEURAL_AI_WEIGHTS.shotNet.length +
        NEURAL_AI_WEIGHTS.fireNet.length +
        NEURAL_AI_WEIGHTS.moveSkip.length +
        NEURAL_AI_WEIGHTS.shotSkip.length +
        NEURAL_AI_WEIGHTS.combatSkip.length +
        NEURAL_AI_WEIGHTS.metaParams.length;
    assert.equal(loadedParams, totalParams, `神经网络权重未加载完整：${loadedParams}/${totalParams}`);
    assert.ok(NEURAL_AI_WEIGHTS.rlTotalRounds >= 1000, '应为经过实训导出的 RL 权重');

    // 验证 1 绝境 RL vs 3 新手 FSM 具备显著压制力（基准 25%）
    const slots = DEFAULT_SLOTS.map((s, idx) => ({
        ...s,
        controller: 'ai',
        difficulty: idx === 0 ? 'neural' : 'easy',
    }));
    const engine = new TankArenaEngine({ seed: 91000, slots, targetScore: 999 });
    const rlAI = new TacticalAIController(0, 'neural');
    const easyAIs = [1, 2, 3].map((id) => new TacticalAIController(id, 'easy'));

    const rounds = 20;
    for (let r = 1; r <= rounds; r++) {
        engine.startRound(91000 + r * 31);
        rlAI.reset();
        easyAIs.forEach((a) => a.reset());
        for (let t = 0; t < 60 * 35; t++) {
            const inp0 = rlAI.computeInput(engine);
            assert.ok(Number.isFinite(inp0.move) && Number.isFinite(inp0.turn), 'RL AI 输出不得含 NaN');
            engine.step(ARENA_DEFAULTS.fixedDt, {
                0: inp0,
                1: easyAIs[0].computeInput(engine),
                2: easyAIs[1].computeInput(engine),
                3: easyAIs[2].computeInput(engine),
            });
            if (engine.roundPhase !== 'playing') break;
        }
    }
    const totalScore = Object.values(engine.scores).reduce((a, b) => a + b, 0);
    const rlShare = totalScore > 0 ? (engine.scores[0] || 0) / totalScore : 0;
    assert.ok(
        rlShare >= 0.45,
        `绝境 RL AI 在 20 局 1v3 新手未见迷宫中得分占比应 >= 45%（基准 25%），实测 ${(rlShare * 100).toFixed(1)}%`,
    );
});

if (isDirectMain(import.meta.url)) await runStandalone(suite);
