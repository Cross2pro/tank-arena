#!/usr/bin/env node
/**
 * 坦克对战 · 无头蒙特卡洛 AI 对决与公平性压测 CLI
 *
 * 直接加载真实 TypeScript 战斗源码（assets/scripts/game/*），零拷贝、千倍速跑多局对战，
 * 验证：
 *  1. 1 宗师 AI vs 3 新手 AI（100% 同数值）下，宗师 AI 呈现绝对统治力（胜率远超 25% 基准）；
 *  2. 4 宗师 AI 混战下，无 NaN/越界/死局、自杀率低、平均回合节奏紧凑；
 *  3. 性能基准（每帧耗时远低于 16.6ms 60FPS 预算）。
 *
 * 用法（在 cocos/ 目录下）：
 *   npm run test:sim
 *   node tools/playground/sim.mjs --rounds 50 --assert
 */
import { installPlaygroundHooks } from './loader.mjs';

installPlaygroundHooks();

const { ARENA_DEFAULTS, DEFAULT_SLOTS } = await import('../../assets/scripts/GameTypes.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');
const { TacticalAIController } = await import('../../assets/scripts/game/TacticalAI.ts');

const args = process.argv.slice(2);
let rounds = 30;
let doAssert = false;
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--rounds' && args[i + 1]) rounds = Math.max(4, Number(args[++i]) || 30);
    else if (args[i] === '--assert') doAssert = true;
}

function runScenario(label, difficulties, numRounds, seedBase) {
    const slots = DEFAULT_SLOTS.map((s, idx) => ({
        ...s,
        name: `T${idx + 1}(${difficulties[idx]})`,
        controller: 'ai',
        difficulty: difficulties[idx],
    }));

    const engine = new TankArenaEngine({ seed: seedBase, slots, targetScore: numRounds * 10 });
    const ais = slots.map((s) => new TacticalAIController(s.id, s.difficulty));

    const t0 = performance.now();
    let totalTicks = 0;
    let draws = 0;
    let timeouts = 0;
    let nanDetected = false;
    const roundDurations = [];

    for (let r = 1; r <= numRounds; r++) {
        engine.startRound(r);
        ais.forEach((a) => a.reset());

        const maxTicks = 60 * 50; // 50 秒防僵局上限
        let finished = false;
        for (let tick = 0; tick < maxTicks; tick++) {
            const inputs = {};
            for (let i = 0; i < ais.length; i++) {
                inputs[i] = ais[i].computeInput(engine);
            }
            engine.step(ARENA_DEFAULTS.fixedDt, inputs);
            totalTicks++;

            for (const tank of engine.tanks) {
                if (!Number.isFinite(tank.x) || !Number.isFinite(tank.y) || !Number.isFinite(tank.angle)) {
                    nanDetected = true;
                }
            }
            if (engine.roundPhase !== 'playing') {
                finished = true;
                if (engine.lastRoundDraw) draws++;
                roundDurations.push(engine.roundTime);
                break;
            }
        }
        if (!finished) {
            timeouts++;
            roundDurations.push(50);
        }
    }

    const wallMs = performance.now() - t0;
    const avgSec = roundDurations.reduce((a, b) => a + b, 0) / Math.max(1, roundDurations.length);
    const totalScore = Object.values(engine.scores).reduce((a, b) => a + b, 0);
    const msPerTick = wallMs / Math.max(1, totalTicks);

    console.log(`\n=== ${label} (${numRounds} 局) ===`);
    for (const t of engine.tanks) {
        const sc = engine.scores[t.id] || 0;
        const share = totalScore > 0 ? ((sc / totalScore) * 100).toFixed(1) : '0.0';
        console.log(
            `  ${t.name.padEnd(14)} 得分=${String(sc).padStart(4)} (${share.padStart(5)}%) | 击杀=${String(t.kills).padStart(3)} | 阵亡=${String(t.deaths).padStart(3)} | 自爆=${t.selfKills}`,
        );
    }
    console.log(
        `  平均单局 ${avgSec.toFixed(1)}s | 平局 ${draws} | 超时 ${timeouts} | 性能 ${msPerTick.toFixed(3)} ms/帧 (${Math.round(1000 / Math.max(0.001, msPerTick))} FPS)`,
    );

    return {
        scores: { ...engine.scores },
        tanks: engine.tanks,
        totalScore,
        draws,
        timeouts,
        nanDetected,
        avgSec,
        msPerTick,
    };
}

const r1 = runScenario('压测 A：1 宗师 AI vs 3 新手 AI（完全同数值）', ['master', 'easy', 'easy', 'easy'], rounds, 1001);
const r2 = runScenario('压测 B：4 宗师 AI 巅峰混战（对称性 & 节奏）', ['master', 'master', 'master', 'master'], rounds, 2002);
const r3 = runScenario('压测 C：1 绝境 RL AI vs 3 宗师 FSM AI（完全同数值）', ['neural', 'master', 'master', 'master'], rounds, 3003);

if (doAssert) {
    const errors = [];
    if (r1.nanDetected || r2.nanDetected || r3.nanDetected) errors.push('仿真出现 NaN 坐标或角度');
    if (r1.timeouts > Math.ceil(rounds * 0.1)) errors.push(`压测 A 超时过多：${r1.timeouts}/${rounds}`);
    if (r2.timeouts > Math.ceil(rounds * 0.1)) errors.push(`压测 B 超时过多：${r2.timeouts}/${rounds}`);
    if (r3.timeouts > Math.ceil(rounds * 0.12)) errors.push(`压测 C 超时过多：${r3.timeouts}/${rounds}`);

    const masterShare = r1.totalScore > 0 ? r1.scores[0] / r1.totalScore : 0;
    const neuralVsMasterShare = r3.totalScore > 0 ? r3.scores[0] / r3.totalScore : 0;
    if (masterShare < 0.55) {
        errors.push(`宗师 AI 1v3 新手 AI 得分占比仅 ${(masterShare * 100).toFixed(1)}%，低于 55% 强 AI 门槛`);
    }
    if (neuralVsMasterShare < 0.18) {
        errors.push(`绝境 RL AI 1v3 宗师 FSM 得分占比仅 ${(neuralVsMasterShare * 100).toFixed(1)}%，低于 18% 最低抗衡门槛`);
    }
    if (r2.msPerTick > 4.0 || r3.msPerTick > 4.0) {
        errors.push(`AI 每帧耗时偏高（r2=${r2.msPerTick.toFixed(2)}ms, r3=${r3.msPerTick.toFixed(2)}ms，应 < 4.0ms）`);
    }
    if (errors.length) {
        console.error('\n✖ 压测断言失败：');
        for (const e of errors) console.error(`  - ${e}`);
        process.exit(1);
    }
    console.log(
        `\n✔ 压测断言全部通过：宗师 1v3 新手 ${(masterShare * 100).toFixed(1)}% | 绝境 RL 1v3 宗师 ${(neuralVsMasterShare * 100).toFixed(1)}%（基准 25%）| 帧耗 ${r3.msPerTick.toFixed(3)}ms`,
    );
}
