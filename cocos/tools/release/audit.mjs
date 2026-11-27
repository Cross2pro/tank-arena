/**
 * 流水线第 3 步：产物体检 + 体积红线校验
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    BUILD_DIR,
    ARTIFACT_DIR,
    SUB_BUNDLES,
    MAIN_PACKAGE_LIMIT,
    TOTAL_PACKAGE_LIMIT,
    section,
    info,
    ok,
    warn,
    fail,
    die,
    readRelease,
    dirSize,
    mb,
    kb,
} from './lib.mjs';

function readJson(p) {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function grep(dir, nameRe, maxBytes = 12 * 1024 * 1024) {
    const hits = [];
    const walk = (d) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (nameRe.test(entry.name) && fs.statSync(full).size <= maxBytes) {
                hits.push(full);
            }
        }
    };
    walk(dir);
    return hits;
}

export function runAudit() {
    section('产物体检');
    const release = readRelease();
    let errors = 0;
    const bad = (msg) => {
        fail(msg);
        errors++;
    };

    const subRoot = path.join(BUILD_DIR, 'subpackages');
    const totalBytes = dirSize(BUILD_DIR);
    const subBytes = fs.existsSync(subRoot) ? dirSize(subRoot) : 0;
    const mainBytes = totalBytes - subBytes;

    info(`主包 ${mb(mainBytes)} / 红线 ${mb(MAIN_PACKAGE_LIMIT)}`);
    for (const name of SUB_BUNDLES) {
        const p = path.join(subRoot, name);
        info(`  └─ 分包 ${name}：${fs.existsSync(p) ? mb(dirSize(p)) : '缺失'}`);
    }
    info(`总包 ${mb(totalBytes)} / 上限 ${mb(TOTAL_PACKAGE_LIMIT)}`);
    if (mainBytes >= MAIN_PACKAGE_LIMIT) bad(`主包超限 ${mb(mainBytes)} ≥ ${mb(MAIN_PACKAGE_LIMIT)}，无法上传`);
    if (totalBytes >= TOTAL_PACKAGE_LIMIT) bad(`总包超限 ${mb(totalBytes)}`);

    const gameJsonPath = path.join(BUILD_DIR, 'game.json');
    if (!fs.existsSync(gameJsonPath)) die('缺少 game.json');
    const gameJson = readJson(gameJsonPath);
    if (gameJson.deviceOrientation !== 'landscape') bad(`game.json 方向为 ${gameJson.deviceOrientation}，应为 landscape`);
    if (SUB_BUNDLES.length > 0) {
        const declared = new Set((gameJson.subpackages || []).map((s) => s.name));
        for (const name of SUB_BUNDLES) {
            if (!declared.has(name)) bad(`game.json 未声明分包 ${name}`);
            if (!fs.existsSync(path.join(subRoot, name, 'game.js'))) bad(`分包 ${name} 缺少入口 game.js`);
        }
    }

    const settingsPath = path.join(BUILD_DIR, 'src', 'settings.json');
    if (!fs.existsSync(settingsPath)) bad('缺少 src/settings.json');
    else {
        const settings = readJson(settingsPath);
        if (settings.engine?.debug) bad('src/settings.json 仍是 debug 构建');
        const res = settings.screen?.designResolution;
        if (res && !(res.width === 1280 && res.height === 720)) warn(`设计分辨率 ${res.width}x${res.height}（预期 1280x720）`);
    }

    const cfgPath = path.join(BUILD_DIR, 'project.config.json');
    if (!fs.existsSync(cfgPath)) bad('缺少 project.config.json');
    else {
        const cfg = readJson(cfgPath);
        if (cfg.appid !== release.appid) bad(`project.config.json appid=${cfg.appid}，与 release.json（${release.appid}）不一致`);
        if (cfg.compileType !== 'game') bad(`project.config.json compileType=${cfg.compileType}，应为 game`);
    }

    if (fs.existsSync(path.join(BUILD_DIR, 'src', 'chunks')) && grep(BUILD_DIR, /\.map$/).length) {
        bad('产物中存在 sourcemap（应关闭 sourceMaps）');
    }

    for (const f of ['game.js', 'application.js', 'first-screen.js', 'engine-adapter.js', 'web-adapter.js']) {
        if (!fs.existsSync(path.join(BUILD_DIR, f))) bad(`缺少首屏文件 ${f}`);
    }

    const largest = [];
    const walkSizes = (d) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) walkSizes(full);
            else if (entry.isFile()) largest.push({ file: path.relative(BUILD_DIR, full), bytes: fs.statSync(full).size });
        }
    };
    walkSizes(BUILD_DIR);
    largest.sort((a, b) => b.bytes - a.bytes);

    info('体积占用 Top 5：');
    for (const item of largest.slice(0, 5)) info(`  ${kb(item.bytes).padStart(8)}  ${item.file}`);

    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    const report = {
        version: release.version,
        generatedAt: new Date().toISOString(),
        mainPackageBytes: mainBytes,
        totalBytes,
        subpackages: Object.fromEntries(SUB_BUNDLES.map((n) => [n, fs.existsSync(path.join(subRoot, n)) ? dirSize(path.join(subRoot, n)) : 0])),
        limits: { mainPackageBytes: MAIN_PACKAGE_LIMIT, totalBytes: TOTAL_PACKAGE_LIMIT },
        largestFiles: largest.slice(0, 20),
    };
    fs.writeFileSync(path.join(ARTIFACT_DIR, `size-report-v${release.version}.json`), JSON.stringify(report, null, 2) + '\n');

    if (errors) die(`产物体检未通过（${errors} 项）`);
    ok(`产物体检通过，主包余量 ${mb(MAIN_PACKAGE_LIMIT - mainBytes)}（${kb(MAIN_PACKAGE_LIMIT - mainBytes)}）`);
    return report;
}
