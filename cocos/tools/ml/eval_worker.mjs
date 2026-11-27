/**
 * 多核强化学习并行评估工作线程（支持子空间 RL 热注入，避免每代重复序列化全部基础权重）
 */
import { parentPort } from 'node:worker_threads';
import { installPlaygroundHooks } from '../playground/loader.mjs';

installPlaygroundHooks();

const { ARENA_DEFAULTS, DEFAULT_SLOTS } = await import('../../assets/scripts/GameTypes.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');
const { TacticalAIController } = await import('../../assets/scripts/game/TacticalAI.ts');
const { NeuralTacticalAI } = await import('../../assets/scripts/game/NeuralAI.ts');

let baseBundle = null;

function evalMatches({ candidateSub, leagueSub, ffaSeeds, duelSeeds, leagueSeeds, maxRoundSec = 36 }) {
    const maxTicks = Math.round(60 * maxRoundSec);
    let fitness = 0;
    let totalFfaScore = 0;
    let totalFfaAllScore = 0;
    let duelScore = 0;
    let duelRounds = 0;
    let kills = 0;
    let deaths = 0;
    let selfKills = 0;
    let timeouts = 0;
    let totalTicks = 0;

    // 1. 1v3 FFA vs 3 × master FSM
    if (ffaSeeds.length > 0) {
        const slots = DEFAULT_SLOTS.map((s, idx) => ({
            ...s,
            controller: 'ai',
            difficulty: idx === 0 ? 'neural' : 'master',
        }));
        const engine = new TankArenaEngine({ seed: ffaSeeds[0], slots, targetScore: 9999 });
        const cand = new NeuralTacticalAI(0, { weights: baseBundle, rlSubspace: candidateSub });
        const opps = [1, 2, 3].map((id) => new TacticalAIController(id, 'master'));

        for (let r = 0; r < ffaSeeds.length; r++) {
            engine.startRound(ffaSeeds[r]);
            cand.reset();
            opps.forEach((o) => o.reset());
            const prevScore = engine.scores[0] || 0;
            const prevAll = Object.values(engine.scores).reduce((a, b) => a + b, 0);
            const prevK = engine.tanks[0].kills;
            const prevD = engine.tanks[0].deaths;
            const prevSK = engine.tanks[0].selfKills;

            let ended = false;
            for (let t = 0; t < maxTicks; t++) {
                engine.step(ARENA_DEFAULTS.fixedDt, {
                    0: cand.computeInput(engine),
                    1: opps[0].computeInput(engine),
                    2: opps[1].computeInput(engine),
                    3: opps[2].computeInput(engine),
                });
                totalTicks++;
                if (engine.roundPhase !== 'playing') {
                    ended = true;
                    break;
                }
            }
            const dScore = (engine.scores[0] || 0) - prevScore;
            const dAll = Object.values(engine.scores).reduce((a, b) => a + b, 0) - prevAll;
            const dK = engine.tanks[0].kills - prevK;
            const dD = engine.tanks[0].deaths - prevD;
            const dSK = engine.tanks[0].selfKills - prevSK;

            totalFfaScore += dScore;
            totalFfaAllScore += Math.max(1, dAll);
            kills += dK;
            deaths += dD;
            selfKills += dSK;
            if (!ended) timeouts++;

            const speedBonus = ended && dScore >= 1 ? Math.max(0, 0.35 * (1 - engine.roundTime / maxRoundSec)) : 0;
            fitness += dScore * 3.4 + dK * 0.45 - dD * 0.55 - dSK * 2.5 + speedBonus - (ended ? 0 : 0.3);
        }
    }

    // 2. 1v1 Duel vs master FSM
    if (duelSeeds.length > 0) {
        const slots = [
            { ...DEFAULT_SLOTS[0], controller: 'ai', difficulty: 'neural' },
            { ...DEFAULT_SLOTS[1], controller: 'ai', difficulty: 'master' },
        ];
        const engine = new TankArenaEngine({ seed: duelSeeds[0], slots, targetScore: 9999 });
        const cand = new NeuralTacticalAI(0, { weights: baseBundle, rlSubspace: candidateSub });
        const opp = new TacticalAIController(1, 'master');

        for (let r = 0; r < duelSeeds.length; r++) {
            engine.startRound(duelSeeds[r]);
            cand.reset();
            opp.reset();
            const prevScore = engine.scores[0] || 0;
            const prevK = engine.tanks[0].kills;
            const prevD = engine.tanks[0].deaths;
            const prevSK = engine.tanks[0].selfKills;

            let ended = false;
            for (let t = 0; t < maxTicks; t++) {
                engine.step(ARENA_DEFAULTS.fixedDt, {
                    0: cand.computeInput(engine),
                    1: opp.computeInput(engine),
                });
                totalTicks++;
                if (engine.roundPhase !== 'playing') {
                    ended = true;
                    break;
                }
            }
            const dScore = (engine.scores[0] || 0) - prevScore;
            const dK = engine.tanks[0].kills - prevK;
            const dD = engine.tanks[0].deaths - prevD;
            const dSK = engine.tanks[0].selfKills - prevSK;

            duelScore += dScore;
            duelRounds++;
            kills += dK;
            deaths += dD;
            selfKills += dSK;
            if (!ended) timeouts++;

            const speedBonus = ended && dScore >= 1 ? Math.max(0, 0.25 * (1 - engine.roundTime / maxRoundSec)) : 0;
            fitness += (dScore - 0.5) * 3.0 + dK * 0.3 - dD * 0.4 - dSK * 2.2 + speedBonus - (ended ? 0 : 0.35);
        }
    }

    // 3. League Self-Play：1 候选者 vs 1 历史最强自己 + 2 master FSM
    if (leagueSeeds.length > 0 && leagueSub) {
        const slots = DEFAULT_SLOTS.map((s, idx) => ({
            ...s,
            controller: 'ai',
            difficulty: idx <= 1 ? 'neural' : 'master',
        }));
        const engine = new TankArenaEngine({ seed: leagueSeeds[0], slots, targetScore: 9999 });
        const cand = new NeuralTacticalAI(0, { weights: baseBundle, rlSubspace: candidateSub });
        const prevSelf = new NeuralTacticalAI(1, { weights: baseBundle, rlSubspace: leagueSub });
        const opp2 = new TacticalAIController(2, 'master');
        const opp3 = new TacticalAIController(3, 'master');

        for (let r = 0; r < leagueSeeds.length; r++) {
            engine.startRound(leagueSeeds[r]);
            cand.reset();
            prevSelf.reset();
            opp2.reset();
            opp3.reset();
            const prevScore = engine.scores[0] || 0;
            const prevK = engine.tanks[0].kills;
            const prevD = engine.tanks[0].deaths;
            const prevSK = engine.tanks[0].selfKills;

            let ended = false;
            for (let t = 0; t < maxTicks; t++) {
                engine.step(ARENA_DEFAULTS.fixedDt, {
                    0: cand.computeInput(engine),
                    1: prevSelf.computeInput(engine),
                    2: opp2.computeInput(engine),
                    3: opp3.computeInput(engine),
                });
                totalTicks++;
                if (engine.roundPhase !== 'playing') {
                    ended = true;
                    break;
                }
            }
            const dScore = (engine.scores[0] || 0) - prevScore;
            const dK = engine.tanks[0].kills - prevK;
            const dD = engine.tanks[0].deaths - prevD;
            const dSK = engine.tanks[0].selfKills - prevSK;
            kills += dK;
            deaths += dD;
            selfKills += dSK;
            if (!ended) timeouts++;
            fitness += dScore * 3.5 + dK * 0.45 - dD * 0.55 - dSK * 2.5 - (ended ? 0 : 0.3);
        }
    }

    const totalRounds = ffaSeeds.length + duelSeeds.length + leagueSeeds.length;
    return {
        fitness: fitness / Math.max(1, totalRounds),
        ffaShare: totalFfaAllScore > 0 ? totalFfaScore / totalFfaAllScore : 0,
        duelWinRate: duelRounds > 0 ? duelScore / duelRounds : 0,
        kills,
        deaths,
        selfKills,
        timeouts,
        totalTicks,
    };
}

parentPort.on('message', (msg) => {
    if (msg.type === 'init_base') {
        baseBundle = msg.baseBundle;
        parentPort.postMessage({ taskId: msg.taskId, ok: true });
        return;
    }
    const res = evalMatches(msg);
    parentPort.postMessage({ taskId: msg.taskId, ...res });
});
