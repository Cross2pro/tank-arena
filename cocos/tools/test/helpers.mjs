/**
 * 坦克对战 · 无头自动化测试底座（零外部依赖，直接加载真实 TS 5.8 源码）
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installPlaygroundHooks } from '../playground/loader.mjs';

installPlaygroundHooks();

export { assert };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const COCOS_ROOT = path.resolve(__dirname, '../..');

export function createSuiteRunner(suiteName) {
    const cases = [];
    return {
        name: suiteName,
        test(name, fn) {
            cases.push({ name, fn });
        },
        async execute({ filter = '', silent = false } = {}) {
            if (!silent) console.log(`\n\x1b[1m\x1b[36m▸ ${suiteName}\x1b[0m`);
            const results = [];
            for (const c of cases) {
                if (filter && !c.name.includes(filter) && !suiteName.includes(filter)) continue;
                const t0 = performance.now();
                try {
                    await c.fn();
                    const ms = Math.round(performance.now() - t0);
                    results.push({ suite: suiteName, name: c.name, ok: true, ms });
                    if (!silent) console.log(`  \x1b[32m✓\x1b[0m ${c.name} \x1b[2m(${ms}ms)\x1b[0m`);
                } catch (err) {
                    const ms = Math.round(performance.now() - t0);
                    results.push({
                        suite: suiteName,
                        name: c.name,
                        ok: false,
                        ms,
                        error: err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err),
                    });
                    if (!silent) {
                        console.error(`  \x1b[31m✗ ${c.name} (${ms}ms)\x1b[0m`);
                        console.error(`    \x1b[31m${err instanceof Error ? err.message : String(err)}\x1b[0m`);
                    }
                }
            }
            return results;
        },
    };
}

export function isDirectMain(metaUrl) {
    if (!process.argv[1]) return false;
    return metaUrl === pathToFileURL(path.resolve(process.argv[1])).href;
}

export async function runStandalone(suite) {
    const results = await suite.execute();
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) {
        console.error(`\n\x1b[31m✖ ${failed.length}/${results.length} 项测试未通过\x1b[0m`);
        process.exit(1);
    }
    console.log(`\n\x1b[32m✔ 全部通过（${results.length}/${results.length}）\x1b[0m`);
}
