#!/usr/bin/env node
/**
 * 方案 A（解耦三神经头 + 残差直连）两阶段机器学习训练管线（12 核原生加速）
 *
 *  阶段 1 — Listwise Softmax KL 排序模仿蒸馏（EvadeValueNet + ShotPolicyNet + CombatMoveNet）
 *  阶段 2 — 103 维高信噪比子空间 League 自博弈 RL（末层 Readout + 特征残差 + 战术元参数）
 *  阶段 3 — 100 张全新未见迷宫严格验收 & 导出 < 20 KB 纯 TS 权重
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { installPlaygroundHooks } from '../playground/loader.mjs';

installPlaygroundHooks();

const { ARENA_DEFAULTS, DEFAULT_SLOTS } = await import('../../assets/scripts/GameTypes.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');
const { TacticalAIController } = await import('../../assets/scripts/game/TacticalAI.ts');
const { Prng } = await import('../../assets/scripts/game/Prng.ts');
const { TinyMLP } = await import('../../assets/scripts/game/NeuralNet.ts');
const {
    COMBAT_NET_SPECS,
    COMBAT_SKIP_DIM,
    EVADE_NET_SPECS,
    EVADE_SKIP_DIM,
    META_PARAM_DIM,
    NeuralTacticalAI,
    SHOT_NET_SPECS,
    SHOT_SKIP_DIM,
    getRlSubspaceDim,
    getTotalNeuralParamCount,
} = await import('../../assets/scripts/game/NeuralAI.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEIGHTS_OUT = path.resolve(__dirname, '../../assets/scripts/game/NeuralAIWeights.ts');
const WORKER_SCRIPT = path.join(__dirname, 'eval_worker.mjs');

const args = process.argv.slice(2);
const cfg = {
    imitationRounds: 20,
    imitationEpochs: 34,
    gens: 20,
    pairs: 16,
    workers: Math.max(2, Math.min(10, os.cpus().length - 2)),
    sigmaStart: 0.04,
    sigmaEnd: 0.012,
    lr: 0.012,
    seed: 20261127,
    auditRounds: 100,
};
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--gens' && args[i + 1]) cfg.gens = Number(args[++i]);
    else if (args[i] === '--pairs' && args[i + 1]) cfg.pairs = Number(args[++i]);
    else if (args[i] === '--workers' && args[i + 1]) cfg.workers = Number(args[++i]);
    else if (args[i] === '--audit' && args[i + 1]) cfg.auditRounds = Number(args[++i]);
}

function gauss(rng) {
    const u1 = Math.max(1e-7, rng.next());
    const u2 = rng.next();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

class AdamOptimizer {
    constructor(dim, lr, wd = 1e-4) {
        this.lr = lr;
        this.wd = wd;
        this.m = new Float32Array(dim);
        this.v = new Float32Array(dim);
        this.t = 0;
    }
    step(params, grad, lrOverride) {
        this.t++;
        const lr = lrOverride ?? this.lr;
        const b1 = 0.9;
        const b2 = 0.999;
        const eps = 1e-8;
        const corr1 = 1 - Math.pow(b1, this.t);
        const corr2 = 1 - Math.pow(b2, this.t);
        for (let i = 0; i < params.length; i++) {
            const g = grad[i] + this.wd * params[i];
            this.m[i] = b1 * this.m[i] + (1 - b1) * g;
            this.v[i] = b2 * this.v[i] + (1 - b2) * g * g;
            const mh = this.m[i] / corr1;
            const vh = this.v[i] / corr2;
            params[i] -= (lr * mh) / (Math.sqrt(vh) + eps);
        }
    }
}

class WorkerPool {
    constructor(size) {
        this.workers = Array.from({ length: size }, () => new Worker(WORKER_SCRIPT));
        this.idle = [...this.workers];
        this.queue = [];
        this.pending = new Map();
        this.nextId = 1;
        for (const w of this.workers) {
            w.on('message', (msg) => {
                const entry = this.pending.get(msg.taskId);
                this.pending.delete(msg.taskId);
                if (!entry?.broadcast) {
                    this.idle.push(w);
                    this.pump();
                }
                if (entry) entry.resolve(msg);
            });
        }
    }
    async broadcastBase(baseBundle) {
        await Promise.all(
            this.workers.map(
                (w) =>
                    new Promise((resolve) => {
                        const taskId = this.nextId++;
                        this.pending.set(taskId, { resolve, broadcast: true });
                        w.postMessage({ type: 'init_base', taskId, baseBundle });
                    }),
            ),
        );
    }
    run(payload) {
        return new Promise((resolve) => {
            const taskId = this.nextId++;
            this.pending.set(taskId, { resolve, broadcast: false });
            this.queue.push({ ...payload, taskId });
            this.pump();
        });
    }
    pump() {
        while (this.idle.length > 0 && this.queue.length > 0) {
            const w = this.idle.pop();
            w.postMessage(this.queue.shift());
        }
    }
    async close() {
        await Promise.all(this.workers.map((w) => w.terminate()));
    }
}

// ==================== 阶段 1：三神经头 Listwise 排序蒸馏 ====================
function runImitationStage(rng) {
    console.log('\n==============================================================');
    console.log('▶ 阶段 1/3：三神经头 Listwise Softmax KL 排序模仿蒸馏');
    console.log('==============================================================');

    const evadeGroups = [];
    const shotGroups = [];
    const combatGroups = [];

    const slots = DEFAULT_SLOTS.map((s, idx) => ({
        ...s,
        controller: 'ai',
        difficulty: idx === 0 ? 'neural' : 'master',
    }));
    const engine = new TankArenaEngine({ seed: 4000, slots, targetScore: 9999 });
    const teacher = new NeuralTacticalAI(0, { oracleMode: true });
    const opps = [1, 2, 3].map((id) => new TacticalAIController(id, 'master'));

    for (let r = 1; r <= cfg.imitationRounds; r++) {
        engine.startRound(4000 + r * 37);
        teacher.reset();
        opps.forEach((o) => o.reset());
        for (let tick = 0; tick < 60 * 26; tick++) {
            const sink = tick % 2 === 0 ? [] : undefined;
            const inputs = {
                0: teacher.computeInput(engine, sink),
                1: opps[0].computeInput(engine),
                2: opps[1].computeInput(engine),
                3: opps[2].computeInput(engine),
            };
            if (sink && sink.length > 0) {
                const s = sink[0];
                if (s.evadeInputs?.length >= 2) evadeGroups.push({ inputs: s.evadeInputs, targets: s.evadeTargets });
                if (s.shotInputs?.length >= 2) shotGroups.push({ inputs: s.shotInputs, targets: s.shotTargets });
                if (s.combatInputs?.length >= 2) combatGroups.push({ inputs: s.combatInputs, targets: s.combatTargets });
            }
            engine.step(ARENA_DEFAULTS.fixedDt, inputs);
            if (engine.roundPhase !== 'playing') break;
        }
    }

    const totalSamples =
        evadeGroups.reduce((s, g) => s + g.inputs.length, 0) +
        shotGroups.reduce((s, g) => s + g.inputs.length, 0) +
        combatGroups.reduce((s, g) => s + g.inputs.length, 0);
    console.log(
        `  采样完成：Evade组=${evadeGroups.length} | Shot组=${shotGroups.length} | CombatMove组=${combatGroups.length} (总特征样本 ${totalSamples})`,
    );

    const evadeNet = new TinyMLP(EVADE_NET_SPECS);
    const shotNet = new TinyMLP(SHOT_NET_SPECS);
    const combatNet = new TinyMLP(COMBAT_NET_SPECS);
    evadeNet.initXavier(() => rng.next());
    shotNet.initXavier(() => rng.next());
    combatNet.initXavier(() => rng.next());

    const trainListwise = (name, net, groups, epochs, baseLr) => {
        const opt = new AdamOptimizer(net.paramCount, baseLr, 1e-4);
        const grad = new Float32Array(net.paramCount);
        const batchGroups = 32;
        let lastAcc = 0;
        let firstLoss = 0;
        let lastLoss = 0;
        for (let ep = 1; ep <= epochs; ep++) {
            rng.shuffle(groups);
            const lr = baseLr * (0.15 + 0.85 * 0.5 * (1 + Math.cos((Math.PI * (ep - 1)) / epochs)));
            let epLoss = 0;
            let matches = 0;
            for (let i = 0; i < groups.length; i += batchGroups) {
                grad.fill(0);
                const end = Math.min(groups.length, i + batchGroups);
                const bs = end - i;
                for (let j = i; j < end; j++) {
                    const r = net.accumulateListwiseGrad(groups[j].inputs, groups[j].targets, grad, 0.35);
                    epLoss += r.loss;
                    if (r.top1Match) matches++;
                }
                const inv = 1 / bs;
                for (let k = 0; k < grad.length; k++) grad[k] *= inv;
                opt.step(net.weights, grad, lr);
            }
            const avg = epLoss / Math.max(1, groups.length);
            if (ep === 1) firstLoss = avg;
            lastLoss = avg;
            lastAcc = matches / Math.max(1, groups.length);
        }
        console.log(
            `  ✔ ${name.padEnd(14)} (${net.paramCount} 参数) KL损失: ${firstLoss.toFixed(3)} → ${lastLoss.toFixed(3)} | Top-1 动作一致率=${(lastAcc * 100).toFixed(1)}%`,
        );
    };

    trainListwise('EvadeValueNet', evadeNet, evadeGroups, cfg.imitationEpochs, 0.008);
    trainListwise('ShotPolicyNet', shotNet, shotGroups, cfg.imitationEpochs, 0.008);
    trainListwise('CombatMoveNet', combatNet, combatGroups, cfg.imitationEpochs, 0.008);

    const baseBundle = {
        moveNet: Array.from(evadeNet.weights),
        shotNet: Array.from(shotNet.weights),
        fireNet: Array.from(combatNet.weights),
        moveSkip: new Array(EVADE_SKIP_DIM).fill(0),
        shotSkip: new Array(SHOT_SKIP_DIM).fill(0),
        combatSkip: new Array(COMBAT_SKIP_DIM).fill(0),
        metaParams: new Array(META_PARAM_DIM).fill(0),
    };
    const helper = new NeuralTacticalAI(0, { weights: baseBundle });
    return { baseBundle, initSubspace: helper.extractRlSubspace(), totalSamples };
}

// ==================== 阶段 2：子空间 League 自博弈 RL ====================
async function runRLStage(pool, baseBundle, initSubspace, rng) {
    const dim = initSubspace.length;
    console.log('\n==============================================================');
    console.log(`▶ 阶段 2/3：${cfg.workers} 核子空间 League 自博弈强化学习 (Antithetic Rank-NES + Adam)`);
    console.log(`  RL 子空间维度=${dim} | 代数=${cfg.gens} | 每代镜像候选=${cfg.pairs * 2}`);
    console.log('==============================================================');

    await pool.broadcastBase(baseBundle);

    const theta = new Float32Array(initSubspace);
    const bestTheta = new Float32Array(initSubspace);
    const opt = new AdamOptimizer(dim, cfg.lr, 2e-4);

    // 独立 80 局验证集（40 局 1v3 + 40 局 1v1），显著降低验证波动
    const valFfaSeeds = Array.from({ length: 40 }, (_, i) => 70000 + i * 13);
    const valDuelSeeds = Array.from({ length: 40 }, (_, i) => 75000 + i * 17);

    const evalVal = async (subVec) => {
        const arr = Array.from(subVec);
        const chunks = 8;
        const parts = await Promise.all(
            Array.from({ length: chunks }, (_, i) =>
                pool.run({
                    candidateSub: arr,
                    leagueSub: null,
                    ffaSeeds: valFfaSeeds.filter((_, k) => k % chunks === i),
                    duelSeeds: valDuelSeeds.filter((_, k) => k % chunks === i),
                    leagueSeeds: [],
                }),
            ),
        );
        return {
            fitness: parts.reduce((s, p) => s + p.fitness, 0) / chunks,
            ffaShare: parts.reduce((s, p) => s + p.ffaShare, 0) / chunks,
            duelWinRate: parts.reduce((s, p) => s + p.duelWinRate, 0) / chunks,
            kills: parts.reduce((s, p) => s + p.kills, 0),
            deaths: parts.reduce((s, p) => s + p.deaths, 0),
            selfKills: parts.reduce((s, p) => s + p.selfKills, 0),
        };
    };

    const initVal = await evalVal(theta);
    let bestValScore = initVal.fitness;
    const leaguePool = [new Float32Array(theta)];
    let totalRoundsTrained = 0;

    console.log(
        `  [Gen 00 排序蒸馏基线] ValFit=${initVal.fitness.toFixed(3)} | 1v3宗师得分=${(initVal.ffaShare * 100).toFixed(1)}% | 1v1宗师胜率=${(initVal.duelWinRate * 100).toFixed(1)}% | K/D=${initVal.kills}/${initVal.deaths} 自爆=${initVal.selfKills}`,
    );

    const tStart = performance.now();
    for (let gen = 1; gen <= cfg.gens; gen++) {
        const progress = (gen - 1) / Math.max(1, cfg.gens - 1);
        const sigma = cfg.sigmaStart + (cfg.sigmaEnd - cfg.sigmaStart) * progress;
        const lr = cfg.lr * (0.25 + 0.75 * 0.5 * (1 + Math.cos(Math.PI * progress)));

        const seedBase = 10000 + gen * 97;
        const ffaSeeds = Array.from({ length: 6 }, (_, i) => seedBase + i * 7);
        const duelSeeds = Array.from({ length: 6 }, (_, i) => seedBase + 500 + i * 11);
        const leagueSeeds = Array.from({ length: 4 }, (_, i) => seedBase + 900 + i * 13);
        const leagueSnap = Array.from(leaguePool[rng.int(0, leaguePool.length - 1)]);

        const noises = [];
        const jobs = [];
        for (let p = 0; p < cfg.pairs; p++) {
            const eps = new Float32Array(dim);
            for (let d = 0; d < dim; d++) eps[d] = gauss(rng);
            noises.push(eps);

            const plus = new Array(dim);
            const minus = new Array(dim);
            for (let d = 0; d < dim; d++) {
                plus[d] = theta[d] + sigma * eps[d];
                minus[d] = theta[d] - sigma * eps[d];
            }
            jobs.push(pool.run({ candidateSub: plus, leagueSub: leagueSnap, ffaSeeds, duelSeeds, leagueSeeds }));
            jobs.push(pool.run({ candidateSub: minus, leagueSub: leagueSnap, ffaSeeds, duelSeeds, leagueSeeds }));
        }

        const results = await Promise.all(jobs);
        totalRoundsTrained += results.length * (ffaSeeds.length + duelSeeds.length + leagueSeeds.length);

        const nCand = results.length;
        const order = results.map((r, idx) => ({ idx, fit: r.fitness })).sort((a, b) => a.fit - b.fit);
        const shaped = new Float32Array(nCand);
        for (let rank = 0; rank < nCand; rank++) shaped[order[rank].idx] = rank / (nCand - 1) - 0.5;

        const negGrad = new Float32Array(dim);
        const scale = 1 / (cfg.pairs * 2 * sigma);
        for (let p = 0; p < cfg.pairs; p++) {
            const diff = shaped[2 * p] - shaped[2 * p + 1];
            const eps = noises[p];
            for (let d = 0; d < dim; d++) negGrad[d] -= diff * eps[d] * scale;
        }
        opt.step(theta, negGrad, lr);

        if (gen % 4 === 0 || gen === cfg.gens) {
            const val = await evalVal(theta);
            let tag = '';
            if (val.fitness > bestValScore) {
                bestValScore = val.fitness;
                bestTheta.set(theta);
                leaguePool.push(new Float32Array(theta));
                if (leaguePool.length > 6) leaguePool.shift();
                tag = ' ★ NEW BEST';
            }
            const avgFfa = results.reduce((s, r) => s + r.ffaShare, 0) / nCand;
            const avgDuel = results.reduce((s, r) => s + r.duelWinRate, 0) / nCand;
            const elapsed = ((performance.now() - tStart) / 1000).toFixed(1);
            console.log(
                `  [Gen ${String(gen).padStart(2, '0')}/${cfg.gens}] (${elapsed}s) Train(1v3=${(avgFfa * 100).toFixed(1)}% 1v1=${(avgDuel * 100).toFixed(1)}%) | ValFit=${val.fitness.toFixed(3)} (1v3=${(val.ffaShare * 100).toFixed(1)}% 1v1=${(val.duelWinRate * 100).toFixed(1)}% K/D=${val.kills}/${val.deaths} 自爆=${val.selfKills})${tag}`,
            );
        }
    }

    return { bestSubspace: bestTheta, totalRoundsTrained };
}

// ==================== 阶段 3：100 张未见迷宫严格验收 ====================
async function runHeldOutAudit(pool, baseBundle, bestSubspace) {
    console.log('\n==============================================================');
    console.log(`▶ 阶段 3/3：严格未见测试集验收（${cfg.auditRounds} 张全新随机迷宫）`);
    console.log('==============================================================');

    const chunks = Math.min(cfg.workers, 10);
    const splitSeeds = (start, count) => {
        const all = Array.from({ length: count }, (_, i) => start + i * 29);
        const groups = Array.from({ length: chunks }, () => []);
        all.forEach((s, idx) => groups[idx % chunks].push(s));
        return groups;
    };

    const subArr = Array.from(bestSubspace);
    const ffaGroups = splitSeeds(90000, cfg.auditRounds);
    const duelGroups = splitSeeds(95000, cfg.auditRounds);

    const t0 = performance.now();
    const parts = await Promise.all(
        Array.from({ length: chunks }, (_, i) =>
            pool.run({
                candidateSub: subArr,
                leagueSub: null,
                ffaSeeds: ffaGroups[i],
                duelSeeds: duelGroups[i],
                leagueSeeds: [],
                maxRoundSec: 42,
            }),
        ),
    );
    const wallMs = performance.now() - t0;

    const vs3MasterScoreShare = parts.reduce((s, p) => s + p.ffaShare, 0) / parts.length;
    const vs1MasterWinRate = parts.reduce((s, p) => s + p.duelWinRate, 0) / parts.length;
    const kills = parts.reduce((s, p) => s + p.kills, 0);
    const deaths = parts.reduce((s, p) => s + p.deaths, 0);
    const selfKills = parts.reduce((s, p) => s + p.selfKills, 0);

    const easySlots = DEFAULT_SLOTS.map((s, idx) => ({
        ...s,
        controller: 'ai',
        difficulty: idx === 0 ? 'neural' : 'easy',
    }));
    const engEasy = new TankArenaEngine({ seed: 98000, slots: easySlots, targetScore: 9999 });
    const nAI = new NeuralTacticalAI(0, { weights: baseBundle, rlSubspace: bestSubspace });
    const eAIs = [1, 2, 3].map((id) => new TacticalAIController(id, 'easy'));
    const tSingle = performance.now();
    let singleTicks = 0;
    for (let r = 0; r < 40; r++) {
        engEasy.startRound(98000 + r * 31);
        nAI.reset();
        eAIs.forEach((a) => a.reset());
        for (let t = 0; t < 60 * 35; t++) {
            engEasy.step(ARENA_DEFAULTS.fixedDt, {
                0: nAI.computeInput(engEasy),
                1: eAIs[0].computeInput(engEasy),
                2: eAIs[1].computeInput(engEasy),
                3: eAIs[2].computeInput(engEasy),
            });
            singleTicks++;
            if (engEasy.roundPhase !== 'playing') break;
        }
    }
    const avgFrameMs = (performance.now() - tSingle) / Math.max(1, singleTicks);
    const easyTotal = Object.values(engEasy.scores).reduce((a, b) => a + b, 0);
    const vs3EasyScoreShare = easyTotal > 0 ? (engEasy.scores[0] || 0) / easyTotal : 0;

    console.log(`  1 绝境 RL AI vs 3 宗师 FSM（${cfg.auditRounds} 局未见迷宫）得分占比: ${(vs3MasterScoreShare * 100).toFixed(1)}%  [公平基准 25.0%]`);
    console.log(`  1 绝境 RL AI vs 1 宗师 FSM（${cfg.auditRounds} 局未见迷宫）单挑胜率: ${(vs1MasterWinRate * 100).toFixed(1)}%  [公平基准 50.0%]`);
    console.log(`  1 绝境 RL AI vs 3 新手 FSM（40 局未见迷宫） 得分占比: ${(vs3EasyScoreShare * 100).toFixed(1)}%  [公平基准 25.0%]`);
    console.log(`  累计战绩: 击杀=${kills} / 阵亡=${deaths} / 自爆=${selfKills} | 推理帧耗=${avgFrameMs.toFixed(3)}ms/帧 (${Math.round(1000 / Math.max(0.001, avgFrameMs))} FPS) | 验收耗时 ${(wallMs / 1000).toFixed(1)}s`);

    return {
        vs3MasterScoreShare: Number(vs3MasterScoreShare.toFixed(4)),
        vs1MasterWinRate: Number(vs1MasterWinRate.toFixed(4)),
        vs3EasyScoreShare: Number(vs3EasyScoreShare.toFixed(4)),
        avgFrameMs: Number(avgFrameMs.toFixed(4)),
    };
}

function exportWeightsTs({ baseBundle, bestSubspace, imitationSamples, rlTotalRounds, heldOutMetrics }) {
    const ai = new NeuralTacticalAI(0, { weights: baseBundle, rlSubspace: bestSubspace });
    const roundArr = (a) => Array.from(a, (v) => Number(v.toFixed(5)));
    const bundle = {
        version: '1.1.0-rl',
        trainedAt: new Date().toISOString(),
        method: 'Plan-A Decoupled 3-Head ResMLP (Listwise KL Imitation + Subspace League Self-Play Rank-NES)',
        paramCount: getTotalNeuralParamCount(),
        rlSubspaceDim: getRlSubspaceDim(),
        imitationSamples,
        rlGenerations: cfg.gens,
        rlTotalRounds,
        heldOutMetrics,
        moveNet: roundArr(ai.evadeNet.weights),
        shotNet: roundArr(ai.shotNet.weights),
        fireNet: roundArr(ai.combatNet.weights),
        moveSkip: roundArr(ai.evadeSkip),
        shotSkip: roundArr(ai.shotSkip),
        combatSkip: roundArr(ai.combatSkip),
        metaParams: roundArr(ai.metaParams),
    };

    const content = `/**
 * 方案 A（解耦三神经头 + 残差直连 AlphaZero）实训权重（自动生成，请勿手改）
 * 训练方法：${bundle.method}
 * 严格未见测试集战绩（${cfg.auditRounds} 张全新随机迷宫，100% 同数值）：
 *  - 1v3 宗师 FSM 得分占比：${(heldOutMetrics.vs3MasterScoreShare * 100).toFixed(1)}%（同数值公平基准 25.0%）
 *  - 1v1 宗师 FSM 单挑胜率：${(heldOutMetrics.vs1MasterWinRate * 100).toFixed(1)}%（同数值公平基准 50.0%）
 *  - 1v3 新手 FSM 得分占比：${(heldOutMetrics.vs3EasyScoreShare * 100).toFixed(1)}%
 */
export interface NeuralWeightsBundle {
    version: string;
    trainedAt: string;
    method: string;
    paramCount: number;
    rlSubspaceDim: number;
    imitationSamples: number;
    rlGenerations: number;
    rlTotalRounds: number;
    heldOutMetrics: {
        vs3MasterScoreShare: number;
        vs1MasterWinRate: number;
        vs3EasyScoreShare: number;
        avgFrameMs: number;
    };
    moveNet: number[];
    shotNet: number[];
    fireNet: number[];
    moveSkip: number[];
    shotSkip: number[];
    combatSkip: number[];
    metaParams: number[];
}

export const NEURAL_AI_WEIGHTS: NeuralWeightsBundle = ${JSON.stringify(bundle, null, 4)};
`;
    fs.writeFileSync(WEIGHTS_OUT, content, 'utf8');
    const kb = (Buffer.byteLength(content, 'utf8') / 1024).toFixed(1);
    console.log(`\n✔ 已导出训练权重至 ${path.relative(process.cwd(), WEIGHTS_OUT)}（体积 ${kb} KB，零外部依赖）`);
}

// ==================== 主入口 ====================
const rng = new Prng(cfg.seed);
const { baseBundle, initSubspace, totalSamples } = runImitationStage(rng);
const pool = new WorkerPool(cfg.workers);
try {
    const { bestSubspace, totalRoundsTrained } = await runRLStage(pool, baseBundle, initSubspace, rng);
    const heldOutMetrics = await runHeldOutAudit(pool, baseBundle, bestSubspace);
    exportWeightsTs({
        baseBundle,
        bestSubspace,
        imitationSamples: totalSamples,
        rlTotalRounds: totalRoundsTrained,
        heldOutMetrics,
    });
} finally {
    await pool.close();
}
