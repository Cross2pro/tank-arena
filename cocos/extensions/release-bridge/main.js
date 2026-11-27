'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const EXPECTED_JSON_MIN = 150;
const BUILD_SUCCESS_CODE = 36;
const REQUIRED_IMPORTERS = ['directory', 'image', 'scene', 'typescript', 'audio-clip', 'effect', 'json', 'bitmap-font'];

let server = null;
let bridgeFile = '';
let isBuilding = false;
let healPromise = null;
let assetDbReadyEventSeen = false;

function walkMetas(dir, out = []) {
    if (!fs.existsSync(dir)) return out;
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return out;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkMetas(full, out);
        else if (entry.name.endsWith('.meta')) out.push(full);
    }
    return out;
}

function countImportJson(projectPath) {
    const lib = path.join(projectPath, 'library');
    if (!fs.existsSync(lib)) return 0;
    let count = 0;
    const walk = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.json')) count++;
        }
    };
    walk(lib);
    return count;
}

function countBrokenMetas(projectPath) {
    const files = walkMetas(path.join(projectPath, 'assets'));
    let broken = 0;
    for (const full of files) {
        try {
            const meta = JSON.parse(fs.readFileSync(full, 'utf8'));
            if (meta.importer === '*') broken++;
        } catch {
            broken++;
        }
    }
    return broken;
}

function restoreFromSnapshot(projectPath) {
    const snapshotRoot = path.join(projectPath, 'build_release', 'meta-snapshot');
    if (!fs.existsSync(snapshotRoot)) return 0;
    let restored = 0;
    for (const src of walkMetas(snapshotRoot)) {
        const dst = path.join(projectPath, path.relative(snapshotRoot, src));
        const same = fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === fs.readFileSync(src, 'utf8');
        if (!same) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
            restored++;
        }
    }
    return restored;
}

async function safeRequest(pkg, msg, ...args) {
    try {
        return await Editor.Message.request(pkg, msg, ...args);
    } catch {
        return undefined;
    }
}

function countBrokenInternalMetas() {
    const internalRoot = path.resolve(
        process.execPath,
        '..',
        '..',
        'Resources',
        'resources',
        '3d',
        'engine',
        'editor',
        'assets',
    );
    if (!fs.existsSync(internalRoot)) return 0;
    let broken = 0;
    for (const full of walkMetas(internalRoot)) {
        try {
            const meta = JSON.parse(fs.readFileSync(full, 'utf8'));
            if (meta.importer === '*' && meta.ver === '0.0.1') broken++;
        } catch {
            broken++;
        }
    }
    return broken;
}

async function queryState() {
    const projectPath = Editor.Project.path;
    const assetDbReady = Boolean(await safeRequest('asset-db', 'query-ready'));
    const assetDbBusy = Boolean(await safeRequest('asset-db', 'is-busy'));
    const packerRes = await safeRequest('programming', 'packer-driver/ready', 'editor');
    const packerReady = packerRes === undefined ? true : Boolean(packerRes);
    const builderWorkerReady = Boolean(await safeRequest('builder', 'query-worker-ready'));
    const assetConfigMap = await safeRequest('asset-db', 'query-asset-config-map');
    const handlerNames =
        assetConfigMap && typeof assetConfigMap === 'object' ? Object.keys(assetConfigMap) : [];
    const allAssetTypes = (await safeRequest('asset-db', 'query-all-asset-types')) || [];
    const mainSceneInfo = await safeRequest('asset-db', 'query-asset-info', 'db://assets/main.scene');
    const hasValidMainScene = Boolean(
        mainSceneInfo &&
            mainSceneInfo.uuid &&
            mainSceneInfo.importer === 'scene',
    );
    const importersRegistered =
        hasValidMainScene ||
        handlerNames.includes('scene') ||
        (Array.isArray(allAssetTypes) && allAssetTypes.some((t) => /SceneAsset|scene/i.test(String(t))));
    const importJsonCount = countImportJson(projectPath);
    const brokenMetaCount = countBrokenMetas(projectPath);
    const brokenInternalMetaCount = countBrokenInternalMetas();

    const ready =
        assetDbReady &&
        !assetDbBusy &&
        packerReady &&
        hasValidMainScene &&
        importJsonCount >= EXPECTED_JSON_MIN &&
        brokenMetaCount === 0 &&
        brokenInternalMetaCount === 0;

    return {
        ok: true,
        pid: process.pid,
        projectPath,
        editorVersion: Editor.App.version,
        assetDbReady,
        assetDbBusy,
        assetDbReadyEventSeen,
        packerReady,
        builderWorkerReady,
        importerCount: handlerNames.length || (Array.isArray(allAssetTypes) ? allAssetTypes.length : 0),
        importersRegistered,
        hasMainScene: hasValidMainScene,
        mainSceneImporter: mainSceneInfo ? mainSceneInfo.importer : null,
        importJsonCount,
        brokenMetaCount,
        brokenInternalMetaCount,
        building: isBuilding,
        healing: Boolean(healPromise),
        ready,
    };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function healInPlace() {
    if (healPromise) return healPromise;
    healPromise = (async () => {
        try {
            // 等待当前初始化收尾（避免在 worker 仍在半途时并发操作）
            const waitStart = Date.now();
            while (Date.now() - waitStart < 15000) {
                const st = await queryState();
                if (st.assetDbReady && !st.assetDbBusy) break;
                await sleep(500);
            }

            const repairRes = await safeRequest('asset-db', 'execute-script', {
                name: 'release-bridge',
                method: 'repairAndRestartDB',
                args: [{}],
            });
            if (!repairRes || !repairRes.ok) {
                return {
                    ok: false,
                    canHealInPlace: false,
                    reason: 'worker_repair_failed',
                    repairRes,
                    state: await queryState(),
                };
            }

            const deadline = Date.now() + 120000;
            let consecutive = 0;
            while (Date.now() < deadline) {
                const st = await queryState();
                if (st.brokenMetaCount > 0 || st.brokenInternalMetaCount > 0) {
                    return {
                        ok: false,
                        canHealInPlace: false,
                        repairRes,
                        reason: 'reimport_corrupted_again',
                        state: st,
                    };
                }
                if (st.ready) {
                    consecutive++;
                    if (consecutive >= 2) {
                        return {
                            ok: true,
                            canHealInPlace: true,
                            restored: repairRes.restored || 0,
                            repairedPackages: repairRes.repairedPackages || [],
                            handlerCount: repairRes.handlerCount || 0,
                            state: st,
                        };
                    }
                } else {
                    consecutive = 0;
                }
                await sleep(800);
            }
            return {
                ok: false,
                canHealInPlace: true,
                restored: repairRes.restored || 0,
                reason: 'timeout',
                state: await queryState(),
            };
        } finally {
            healPromise = null;
        }
    })();
    return healPromise;
}

async function waitForReady(timeoutMs = 300000) {
    const started = Date.now();
    let consecutiveReady = 0;
    let lastState = null;

    while (Date.now() - started < timeoutMs) {
        lastState = await queryState();
        if (lastState.brokenMetaCount > 0) {
            throw new Error(`检测到 ${lastState.brokenMetaCount} 个损坏的 .meta（importer:"*"）`);
        }
        if (lastState.ready) {
            consecutiveReady++;
            if (consecutiveReady >= 2) return lastState;
        } else {
            consecutiveReady = 0;
        }
        await sleep(800);
    }
    throw new Error(`等待编辑器资源就绪超时：${JSON.stringify(lastState)}`);
}

async function executeBuild({ configPath, refreshFirst = true }) {
    if (isBuilding) {
        const err = new Error('当前已有构建任务正在执行');
        err.statusCode = 409;
        throw err;
    }
    if (!configPath || !fs.existsSync(configPath)) {
        const err = new Error(`找不到构建配置文件：${configPath}`);
        err.statusCode = 400;
        throw err;
    }

    isBuilding = true;
    const started = Date.now();
    const logs = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    const pushLog = (level, args) => {
        try {
            const line = `[${level}] ` + args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
            logs.push(line);
            if (logs.length > 1000) logs.shift();
        } catch {
            // ignore formatting errors
        }
    };

    let prevDialogMode = null;
    try {
        if (Editor.Dialog && Editor.Dialog.__protected__ && Editor.Dialog.__protected__.getMode) {
            prevDialogMode = Editor.Dialog.__protected__.getMode();
            Editor.Dialog.__protected__.setMode('command');
        }
    } catch {
        // ignore
    }

    console.log = (...args) => {
        pushLog('INFO', args);
        origLog.apply(console, args);
    };
    console.warn = (...args) => {
        pushLog('WARN', args);
        origWarn.apply(console, args);
    };
    console.error = (...args) => {
        pushLog('ERROR', args);
        origError.apply(console, args);
    };

    try {
        await waitForReady(300000);

        if (refreshFirst) {
            await safeRequest('asset-db', 'refresh-asset', 'db://assets');
            await sleep(600);
            await waitForReady(120000);
        }

        // 确保 builder worker 已完成初始化，并临时开启 window.Build.isCommand 避免无头构建卡在 scene 交互检查
        const bwWaitStart = Date.now();
        while (Date.now() - bwWaitStart < 30000) {
            if (await safeRequest('builder', 'query-worker-ready')) break;
            await sleep(300);
        }
        const cmdModeRes = await safeRequest('asset-db', 'execute-script', {
            name: 'release-bridge',
            method: 'setCommandBuildMode',
            args: [true],
        });

        let code;
        try {
            if (Editor.Startup && Editor.Startup.__protected__ && typeof Editor.Startup.__protected__.build === 'function') {
                code = await Editor.Startup.__protected__.build({ configPath }, false);
            } else {
                code = await Editor.Message.request('builder', 'command-build', { configPath });
            }
        } finally {
            if (cmdModeRes && cmdModeRes.ok) {
                await safeRequest('asset-db', 'execute-script', {
                    name: 'release-bridge',
                    method: 'setCommandBuildMode',
                    args: [Boolean(cmdModeRes.prev)],
                });
            }
        }

        const stateAfter = await queryState();
        return {
            ok: code === BUILD_SUCCESS_CODE,
            code,
            elapsedMs: Date.now() - started,
            stateAfter,
            logs,
        };
    } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
        try {
            if (prevDialogMode && Editor.Dialog && Editor.Dialog.__protected__ && Editor.Dialog.__protected__.setMode) {
                Editor.Dialog.__protected__.setMode(prevDialogMode);
            }
        } catch {
            // ignore
        }
        isBuilding = false;
    }
}

function removeBridgeFile() {
    if (!bridgeFile) return;
    try {
        if (fs.existsSync(bridgeFile)) {
            const info = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'));
            if (info && info.pid === process.pid) {
                fs.unlinkSync(bridgeFile);
            }
        }
    } catch {
        // ignore
    }
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.setEncoding('utf8');
        req.on('data', (chunk) => {
            raw += chunk;
            if (raw.length > 2 * 1024 * 1024) {
                reject(new Error('Request body too large'));
            }
        });
        req.on('end', () => {
            if (!raw.trim()) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (e) {
                reject(new Error(`Invalid JSON: ${e.message}`));
            }
        });
        req.on('error', reject);
    });
}

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
}

function load() {
    const projectPath = Editor.Project.path;
    bridgeFile = path.join(projectPath, 'build_release', 'release-bridge.json');

    server = http.createServer(async (req, res) => {
        try {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            if (req.method === 'GET' && url.pathname === '/status') {
                const state = await queryState();
                return sendJson(res, 200, state);
            }
            if (req.method === 'GET' && url.pathname === '/diag') {
                const workerDiag = await safeRequest('asset-db', 'execute-script', {
                    name: 'release-bridge',
                    method: 'queryHandlerSummary',
                    args: [],
                });
                return sendJson(res, 200, { ok: true, workerDiag });
            }
            if (req.method === 'POST' && url.pathname === '/heal') {
                const result = await healInPlace();
                return sendJson(res, result.ok ? 200 : 422, result);
            }
            if (req.method === 'POST' && url.pathname === '/refresh') {
                await safeRequest('asset-db', 'refresh-asset', 'db://assets');
                await sleep(600);
                const state = await waitForReady(120000);
                return sendJson(res, 200, state);
            }
            if (req.method === 'POST' && url.pathname === '/build') {
                const body = await readJsonBody(req);
                const result = await executeBuild({
                    configPath: body.configPath,
                    refreshFirst: body.refreshFirst !== false,
                });
                return sendJson(res, result.ok ? 200 : 500, result);
            }
            if (req.method === 'POST' && url.pathname === '/quit') {
                sendJson(res, 200, { ok: true, pid: process.pid });
                removeBridgeFile();
                setTimeout(() => {
                    try {
                        if (server) server.close();
                    } catch {
                        // ignore
                    }
                    try {
                        Editor.App.quit();
                    } catch {
                        process.exit(0);
                    }
                }, 150);
                return;
            }
            sendJson(res, 404, { ok: false, error: `Unknown route: ${req.method} ${url.pathname}` });
        } catch (err) {
            sendJson(res, err.statusCode || 500, {
                ok: false,
                error: err && err.message ? err.message : String(err),
                stack: err && err.stack ? err.stack : undefined,
            });
        }
    });

    server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        fs.mkdirSync(path.dirname(bridgeFile), { recursive: true });
        fs.writeFileSync(
            bridgeFile,
            JSON.stringify(
                {
                    pid: process.pid,
                    port,
                    projectPath,
                    editorVersion: Editor.App.version,
                    startedAt: new Date().toISOString(),
                },
                null,
                2,
            ) + '\n',
            'utf8',
        );
        console.log(`[release-bridge] Listening on http://127.0.0.1:${port} (pid=${process.pid})`);

        // 若用户直接从 Dashboard 手动打开编辑器且命中了 Cocos 3.8.8 冷启动竞态，自动在后台静默自愈（与 /heal 共享 healPromise 幂等锁）
        setTimeout(async () => {
            try {
                const snapDir = path.join(projectPath, 'build_release', 'meta-snapshot');
                if (!fs.existsSync(snapDir)) return;
                const st = await queryState();
                const needHeal =
                    st.brokenMetaCount > 0 ||
                    st.brokenInternalMetaCount > 0 ||
                    (st.assetDbReady && !st.assetDbBusy && (!st.importersRegistered || st.mainSceneImporter === '*'));
                if (needHeal) {
                    console.warn('[release-bridge] Detected Cocos 3.8.8 startup importer race, running in-process heal...');
                    await healInPlace();
                }
            } catch {
                // ignore background auto-heal error
            }
        }, 1500);
    });

    process.on('exit', removeBridgeFile);
}

function unload() {
    removeBridgeFile();
    if (server) {
        try {
            server.close();
        } catch {
            // ignore
        }
        server = null;
    }
}

exports.methods = {
    onAssetDbReady() {
        assetDbReadyEventSeen = true;
    },
    async ping() {
        return queryState();
    },
};

exports.load = load;
exports.unload = unload;
