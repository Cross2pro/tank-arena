#!/usr/bin/env node
/**
 * 坦克对战 · 全套自动化测试总入口（零外部依赖，单进程秒级执行）
 */
import { isDirectMain } from './helpers.mjs';
import { suite as physicsMazeSuite } from './physics_and_maze.test.mjs';
import { suite as aiStrengthSuite } from './ai_strength.test.mjs';
import { suite as tutorialMatchSuite } from './tutorial_and_match.test.mjs';
import { suite as netProtocolSuite } from './net_protocol.test.mjs';

const SUITES = [physicsMazeSuite, aiStrengthSuite, tutorialMatchSuite, netProtocolSuite];

function parseCli(argv) {
    const opts = { filter: '', json: false };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--json') opts.json = true;
        else if (argv[i] === '--filter' && argv[i + 1]) opts.filter = argv[++i];
    }
    return opts;
}

export async function runAllTests({ filter = '', json = false } = {}) {
    const t0 = performance.now();
    if (!json) {
        console.log('\x1b[1m========================================================\x1b[0m');
        console.log('\x1b[1m  《坦克对战》自动化测试套件 (Headless TS 5.8 Runtime)\x1b[0m');
        console.log('\x1b[1m========================================================\x1b[0m');
    }

    const allResults = [];
    for (const s of SUITES) {
        const res = await s.execute({ filter, silent: json });
        allResults.push(...res);
    }

    const totalMs = Math.round(performance.now() - t0);
    const passed = allResults.filter((r) => r.ok).length;
    const failed = allResults.filter((r) => !r.ok);

    const summary = {
        ok: failed.length === 0,
        suiteCount: SUITES.length,
        total: allResults.length,
        passed,
        failed: failed.length,
        durationMs: totalMs,
        failures: failed,
        results: allResults,
    };

    if (json) {
        console.log(JSON.stringify(summary, null, 2));
    } else {
        console.log('\n--------------------------------------------------------');
        if (failed.length === 0) {
            console.log(
                `\x1b[32m\x1b[1m✔ 测试全部通过：${passed}/${allResults.length} 项（${SUITES.length} 大测试集，总耗时 ${totalMs}ms）\x1b[0m`,
            );
        } else {
            console.error(
                `\x1b[31m\x1b[1m✖ 测试未通过：失败 ${failed.length} 项 / 共 ${allResults.length} 项（耗时 ${totalMs}ms）\x1b[0m`,
            );
            for (const f of failed) {
                console.error(`  - [${f.suite}] ${f.name}: ${f.error.split('\n')[0]}`);
            }
        }
        console.log('--------------------------------------------------------');
    }

    return summary;
}

if (isDirectMain(import.meta.url)) {
    const opts = parseCli(process.argv.slice(2));
    const summary = await runAllTests(opts);
    if (!summary.ok) process.exit(1);
}
