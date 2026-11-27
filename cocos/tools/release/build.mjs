/**
 * 流水线第 2 步：Cocos 进程内稳定构建（wechatgame / release-bridge）
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    ROOT,
    BUILD_DIR,
    BUILD_CONFIG_PATH,
    ENGINE_INTERNAL_ASSETS,
    SUB_BUNDLES,
    section,
    info,
    ok,
    warn,
    c,
    die,
    readRelease,
    dirSize,
    kb,
} from './lib.mjs';
import { acquireBridge, requestBridgeBuild } from './bridge.mjs';

const META_SNAPSHOT = path.join(ROOT, 'build_release', 'meta-snapshot');
const INTERNAL_META_SNAPSHOT = path.join(ROOT, 'build_release', 'meta-snapshot-internal');
const MIN_BUNDLE_BYTES = 8 * 1024;
const EXPECTED_JSON_MIN = 150;

function countImportJson() {
    const lib = path.join(ROOT, 'library');
    if (!fs.existsSync(lib)) return 0;
    let n = 0;
    const walk = (d) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.json')) n++;
        }
    };
    walk(lib);
    return n;
}

function walkMetas(dir, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkMetas(full, out);
        else if (entry.name.endsWith('.meta')) out.push(full);
    }
    return out;
}

export function brokenMetas() {
    return walkMetas(path.join(ROOT, 'assets')).filter((f) => {
        try {
            return JSON.parse(fs.readFileSync(f, 'utf8')).importer === '*';
        } catch {
            return true;
        }
    });
}

export function brokenInternalMetas() {
    if (!fs.existsSync(ENGINE_INTERNAL_ASSETS)) return [];
    return walkMetas(ENGINE_INTERNAL_ASSETS).filter((f) => {
        try {
            const m = JSON.parse(fs.readFileSync(f, 'utf8'));
            return m.importer === '*' && m.ver === '0.0.1';
        } catch {
            return true;
        }
    });
}

function snapshotMetas() {
    fs.rmSync(META_SNAPSHOT, { recursive: true, force: true });
    const files = walkMetas(path.join(ROOT, 'assets'));
    for (const src of files) {
        const dst = path.join(META_SNAPSHOT, path.relative(ROOT, src));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
    }
    if (fs.existsSync(ENGINE_INTERNAL_ASSETS) && brokenInternalMetas().length === 0) {
        fs.rmSync(INTERNAL_META_SNAPSHOT, { recursive: true, force: true });
        for (const src of walkMetas(ENGINE_INTERNAL_ASSETS)) {
            const dst = path.join(INTERNAL_META_SNAPSHOT, path.relative(ENGINE_INTERNAL_ASSETS, src));
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
        }
    }
    return files.length;
}

export function restoreMetas() {
    let n = 0;
    if (fs.existsSync(META_SNAPSHOT)) {
        for (const src of walkMetas(META_SNAPSHOT)) {
            const dst = path.join(ROOT, path.relative(META_SNAPSHOT, src));
            const same = fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === fs.readFileSync(src, 'utf8');
            if (!same) {
                fs.mkdirSync(path.dirname(dst), { recursive: true });
                fs.copyFileSync(src, dst);
                n++;
            }
        }
    }
    if (fs.existsSync(INTERNAL_META_SNAPSHOT) && fs.existsSync(ENGINE_INTERNAL_ASSETS)) {
        for (const src of walkMetas(INTERNAL_META_SNAPSHOT)) {
            const dst = path.join(ENGINE_INTERNAL_ASSETS, path.relative(INTERNAL_META_SNAPSHOT, src));
            const same = fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === fs.readFileSync(src, 'utf8');
            if (!same) {
                fs.mkdirSync(path.dirname(dst), { recursive: true });
                fs.copyFileSync(src, dst);
                n++;
            }
        }
    }
    return n;
}

function diagnose(logText) {
    const problems = [];
    const warnings = (logText.match(/Importer exec warning/g) || []).length;
    if (warnings) problems.push(`日志出现 ${warnings} 条 importer 注册失败警告`);
    if (/当前初始场景不存在|selected scene does not exist/i.test(logText)) {
        problems.push('日志报「初始场景不存在或在 Bundle 中」');
    }

    const broken = brokenMetas();
    if (broken.length) {
        problems.push(`${broken.length}/${walkMetas(path.join(ROOT, 'assets')).length} 个 meta 被回写成 importer:"*"`);
    }
    const brokenInternal = brokenInternalMetas();
    if (brokenInternal.length) {
        problems.push(`Cocos 内置引擎 ${brokenInternal.length} 个 meta 被回写成 importer:"*"`);
    }

    const json = countImportJson();
    if (json < EXPECTED_JSON_MIN) {
        problems.push(`构建期间资源未完整导入（library 仅 ${json} 个 import json，应 ≥ ${EXPECTED_JSON_MIN}）`);
    }

    for (const name of SUB_BUNDLES) {
        const candidates = [path.join(BUILD_DIR, 'assets', name), path.join(BUILD_DIR, 'subpackages', name)];
        const bytes = candidates.reduce((m, d) => Math.max(m, fs.existsSync(d) ? dirSize(d) : 0), 0);
        if (bytes < MIN_BUNDLE_BYTES) problems.push(`分包 ${name} 只有 ${kb(bytes)}（资源未打入）`);
    }
    return { problems, broken };
}

export async function runBuild({ clean = true, keepEditor = false } = {}) {
    section('Cocos 构建（wechatgame · release-bridge）');

    const preBroken = brokenMetas();
    if (preBroken.length) {
        die(`构建前发现 ${preBroken.length} 个损坏的 .meta（importer:"*"）：${path.relative(ROOT, preBroken[0])}`);
    }

    const appid = readRelease().appid;
    const baseConfigPath = path.join(ROOT, 'tools', 'wechat_build_config.json');
    if (!fs.existsSync(baseConfigPath)) die(`缺少构建配置 ${baseConfigPath}`);
    const config = JSON.parse(fs.readFileSync(baseConfigPath, 'utf8'));

    config.packages = config.packages || {};
    config.packages.wechatgame = { ...(config.packages.wechatgame || {}), appid };
    config.debug = false;
    config.sourceMaps = false;
    config.packages.wechatgame.orientation = 'landscape';

    fs.mkdirSync(path.dirname(BUILD_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(BUILD_CONFIG_PATH, JSON.stringify(config, null, 2) + '\n', 'utf8');
    info(`构建配置：${path.relative(ROOT, BUILD_CONFIG_PATH)}`);
    info(`已快照 ${snapshotMetas()} 个 meta`);

    const exitGuard = () => {
        if (brokenMetas().length || brokenInternalMetas().length) restoreMetas();
    };
    process.once('exit', exitGuard);

    if (clean && fs.existsSync(BUILD_DIR)) {
        fs.rmSync(BUILD_DIR, { recursive: true, force: true });
        info('已清理上次构建产物');
    }

    const bridge = await acquireBridge({
        keepEditor: keepEditor || process.env.RELEASE_KEEP_EDITOR === '1',
        restoreMetas,
    });

    const logPath = path.join(ROOT, 'build_release', 'cocos-build.log');
    try {
        const started = Date.now();
        const res = await requestBridgeBuild(bridge.port, {
            configPath: BUILD_CONFIG_PATH,
            refreshFirst: !bridge.spawnedByUs,
        });

        const logText = Array.isArray(res.logs) ? res.logs.join('\n') : JSON.stringify(res, null, 2);
        fs.writeFileSync(logPath, logText + '\n', 'utf8');

        if (!res.ok || !fs.existsSync(path.join(BUILD_DIR, 'game.js'))) {
            const { broken } = diagnose(logText);
            if (broken.length) warn(`已回滚 ${restoreMetas()} 个 meta`);
            die(
                `编辑器进程内构建失败（code=${res.code ?? 'unknown'}${res.error ? `, error=${res.error}` : ''}）。\n` +
                    `  日志：${path.relative(ROOT, logPath)}`,
            );
        }

        const { problems, broken } = diagnose(logText);
        if (problems.length) {
            if (broken.length) warn(`已回滚 ${restoreMetas()} 个 meta`);
            die(`构建产物未通过可信度校验：${problems.join('；')}\n  日志：${path.relative(ROOT, logPath)}`);
        }

        const secs = ((Date.now() - started) / 1000).toFixed(1);
        ok(`构建完成，用时 ${c.bold(secs)}s → ${path.relative(ROOT, BUILD_DIR)}`);
    } finally {
        await bridge.release();
    }
}
