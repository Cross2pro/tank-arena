#!/usr/bin/env node
/**
 * 微信小游戏构建产物分包对齐与体积红线校验脚本（移植自《列车防线》自动化流水线）
 *
 * - 支持自定义分包对齐（SUB_BUNDLES 可随时按需扩充）
 * - 强制锁定横屏配置与 project.config.json 字段
 * - 修补 game.js 高分屏 DPR 重复缩放与竖切横首帧异常
 * - 严格校验主包体积 < 4.00 MB 提审红线
 */
import fs from 'node:fs';
import path from 'node:path';

const buildDir = path.resolve(process.argv[2] || 'build_release/wechatgame');
const SUB_BUNDLES = [];

if (!fs.existsSync(buildDir)) {
    console.error(`[finalize] Build dir not found: ${buildDir}`);
    process.exit(1);
}

const subRoot = path.join(buildDir, 'subpackages');
if (SUB_BUNDLES.length > 0) {
    fs.mkdirSync(subRoot, { recursive: true });
    for (const name of SUB_BUNDLES) {
        const srcInAssets = path.join(buildDir, 'assets', name);
        const dstInSub = path.join(subRoot, name);
        if (fs.existsSync(srcInAssets)) {
            if (fs.existsSync(dstInSub)) fs.rmSync(dstInSub, { recursive: true, force: true });
            fs.renameSync(srcInAssets, dstInSub);
            console.log(`[finalize] Moved assets/${name} -> subpackages/${name}`);
        }
        if (!fs.existsSync(dstInSub)) {
            console.error(`[finalize] Missing bundle output for ${name}`);
            process.exit(1);
        }
        const subGameJs = path.join(dstInSub, 'game.js');
        const subIndexJs = path.join(dstInSub, 'index.js');
        if (!fs.existsSync(subGameJs)) {
            const loader = fs.existsSync(subIndexJs) ? `require('./index.js');\n` : `// subpackage ${name}\n`;
            fs.writeFileSync(subGameJs, loader, 'utf8');
        }
    }

    const settingsPath = path.join(buildDir, 'src', 'settings.json');
    if (fs.existsSync(settingsPath)) {
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        settings.assets = settings.assets || {};
        const existingSubs = new Set(settings.assets.subpackages || []);
        for (const name of SUB_BUNDLES) existingSubs.add(name);
        settings.assets.subpackages = Array.from(existingSubs);
        if (Array.isArray(settings.assets.remoteBundles)) {
            settings.assets.remoteBundles = settings.assets.remoteBundles.filter((b) => !SUB_BUNDLES.includes(b));
        }
        fs.writeFileSync(settingsPath, JSON.stringify(settings), 'utf8');
    }
}

// 对齐 game.json -> 横屏 + 分包声明
const gameJsonPath = path.join(buildDir, 'game.json');
if (fs.existsSync(gameJsonPath)) {
    const gameJson = JSON.parse(fs.readFileSync(gameJsonPath, 'utf8'));
    gameJson.deviceOrientation = 'landscape';
    if (SUB_BUNDLES.length > 0) {
        gameJson.subpackages = SUB_BUNDLES.map((name) => ({
            name,
            root: `subpackages/${name}`,
        }));
    }
    fs.writeFileSync(gameJsonPath, JSON.stringify(gameJson, null, 2) + '\n', 'utf8');
}

// 对齐 project.config.json
const projCfgPath = path.join(buildDir, 'project.config.json');
if (fs.existsSync(projCfgPath)) {
    const projCfg = JSON.parse(fs.readFileSync(projCfgPath, 'utf8'));
    projCfg.projectname = '坦克对战';
    projCfg.setting = projCfg.setting || {};
    projCfg.setting.urlCheck = false;
    fs.writeFileSync(projCfgPath, JSON.stringify(projCfg, null, 2) + '\n', 'utf8');
}

// 修补 game.js：防止高分屏重复乘以 devicePixelRatio 并在竖屏切横屏未就绪时顺延一帧启动
const rootGameJsPath = path.join(buildDir, 'game.js');
if (fs.existsSync(rootGameJsPath)) {
    let gjs = fs.readFileSync(rootGameJsPath, 'utf8');
    gjs = gjs.replace(
        'if (canvas && window.devicePixelRatio >= 2) {canvas.width *= info.devicePixelRatio; canvas.height *= info.devicePixelRatio;}',
        'if (canvas && window.devicePixelRatio >= 2 && canvas.width <= Math.max(info.screenWidth, info.screenHeight)) {canvas.width *= info.devicePixelRatio; canvas.height *= info.devicePixelRatio;}',
    );
    gjs = gjs.replace(
        "if (sysInfo.platform.toLocaleLowerCase() === 'android') {",
        "if (sysInfo.platform.toLocaleLowerCase() === 'android' || sysInfo.windowWidth < sysInfo.windowHeight) {",
    );
    fs.writeFileSync(rootGameJsPath, gjs, 'utf8');
}

function dirSize(p) {
    let total = 0;
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
        const full = path.join(p, entry.name);
        if (entry.isDirectory()) total += dirSize(full);
        else total += fs.statSync(full).size;
    }
    return total;
}

const totalBytes = dirSize(buildDir);
const subBytes = fs.existsSync(subRoot) ? dirSize(subRoot) : 0;
const mainBytes = totalBytes - subBytes;
const mb = (b) => (b / (1024 * 1024)).toFixed(2) + ' MB';

console.log(`=== 微信小游戏包体核验 ===`);
console.log(`主包体积 (Main Package): ${mb(mainBytes)}  [红线 < 4.00 MB]`);
for (const name of SUB_BUNDLES) {
    console.log(`  └─ 分包 ${name}: ${mb(dirSize(path.join(subRoot, name)))}`);
}
console.log(`总包体积 (Total):        ${mb(totalBytes)}  [上限 < 30.00 MB]`);

if (mainBytes >= 4 * 1024 * 1024) {
    console.error(`[finalize] FAIL: Main package exceeds 4MB limit!`);
    process.exit(1);
}
console.log(`[finalize] PASS: Package & settings verified!`);
