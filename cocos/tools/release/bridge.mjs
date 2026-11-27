/**
 * 发布流水线 · 编辑器扩展桥接客户端
 *
 * 双模 + 自愈架构：
 *   1. 常驻复用模式：若本工程已打开 Cocos Creator，直接通过本地 HTTP 桥接
 *      调用 refresh-asset + 进程内构建，零重启、100% 稳定、约 10~15 秒完成；
 *   2. 冷启动单实例 + 自愈模式：若未打开编辑器（如全新 clone / 刚清理 library），
 *      拉起编辑器并监控 importer 注册表与 .meta 完整性；一旦命中 Cocos 3.8.8
 *      自身的 `engine-extends` 冷启动异步注册竞态，先尝试进程内 `/heal` 原地重导，
 *      若 worker 未挂上 importer 则自动回滚 .meta 快照、优雅退出并重新拉起。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
    CREATOR_BIN,
    CREATOR_PROXY_ARGS,
    ROOT,
    BRIDGE_FILE,
    cleanCreatorEnv,
    info,
    ok,
    warn,
    die,
    cocosProcesses,
    anyCocosProcess,
} from './lib.mjs';

const BOOT_TIMEOUT_MS = 4 * 60 * 1000;
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_COLD_ATTEMPTS = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(port, method, pathname, body, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
        const payload = body !== undefined ? JSON.stringify(body) : null;
        const req = http.request(
            {
                hostname: '127.0.0.1',
                port,
                path: pathname,
                method,
                headers: payload
                    ? {
                          'Content-Type': 'application/json',
                          'Content-Length': Buffer.byteLength(payload),
                      }
                    : {},
            },
            (res) => {
                let raw = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => (raw += chunk));
                res.on('end', () => {
                    let parsed = null;
                    try {
                        parsed = raw ? JSON.parse(raw) : {};
                    } catch {
                        parsed = { ok: false, raw };
                    }
                    resolve({ status: res.statusCode || 0, data: parsed });
                });
            },
        );
        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`HTTP ${method} ${pathname} 超时（${timeoutMs}ms）`));
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

/** 探测当前是否已有本工程的 release-bridge 在线 */
export async function probeBridge() {
    if (!fs.existsSync(BRIDGE_FILE)) return null;
    let meta;
    try {
        meta = JSON.parse(fs.readFileSync(BRIDGE_FILE, 'utf8'));
    } catch {
        return null;
    }
    if (!meta?.port) return null;
    try {
        const res = await httpJson(meta.port, 'GET', '/status', undefined, 3000);
        if (res.status === 200 && res.data?.ok && path.resolve(res.data.projectPath) === ROOT) {
            return { port: meta.port, pid: res.data.pid, state: res.data };
        }
    } catch {
        // 陈旧的 bridge 文件（上次异常退出遗留）
    }
    return null;
}

/** 等待所有 Cocos 进程彻底退出；超时则清理残留 helper */
async function waitCreatorExit(graceMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < graceMs) {
        if (!anyCocosProcess()) return;
        await sleep(400);
    }
    for (const p of cocosProcesses()) {
        try {
            process.kill(p.pid, 'SIGTERM');
        } catch {
            /* ignore */
        }
    }
    const termDeadline = Date.now() + 8000;
    while (Date.now() < termDeadline) {
        if (!anyCocosProcess()) return;
        await sleep(400);
    }
    for (const p of cocosProcesses()) {
        try {
            process.kill(p.pid, 'SIGKILL');
        } catch {
            /* ignore */
        }
    }
    const killDeadline = Date.now() + 5000;
    while (Date.now() < killDeadline) {
        if (!anyCocosProcess()) return;
        await sleep(300);
    }
}

async function bootOnce({ keepEditor, restoreMetas, attempt }) {
    fs.rmSync(BRIDGE_FILE, { force: true });
    const bootLogPath = path.join(ROOT, 'build_release', 'cocos-editor.log');
    fs.mkdirSync(path.dirname(bootLogPath), { recursive: true });
    const logFd = fs.openSync(bootLogPath, 'w');

    if (attempt === 1) {
        info('当前未运行编辑器，拉起单实例 Cocos Creator 并等待资源库就绪…');
    } else {
        info(`第 ${attempt}/${MAX_COLD_ATTEMPTS} 次拉起 Cocos Creator（已回滚 meta 并清理残缺缓存）…`);
    }

    const child = spawn(CREATOR_BIN, ['--project', ROOT, '--nologin', ...CREATOR_PROXY_ARGS], {
        stdio: ['ignore', logFd, logFd],
        detached: keepEditor,
        env: cleanCreatorEnv(),
    });
    if (keepEditor) child.unref();

    const closeLogFd = () => {
        try {
            fs.closeSync(logFd);
        } catch {
            /* ignore */
        }
    };

    const stopThisInstance = async () => {
        const live = await probeBridge();
        if (live) {
            try {
                await httpJson(live.port, 'POST', '/quit', {}, 5000);
            } catch {
                /* ignore */
            }
        }
        await waitCreatorExit(15000);
        closeLogFd();
    };

    const started = Date.now();
    let lastJsonCount = -1;
    let healAttempted = false;

    while (Date.now() - started < BOOT_TIMEOUT_MS) {
        if (child.exitCode !== null) {
            closeLogFd();
            if (restoreMetas) restoreMetas();
            return { ok: false, reason: `进程异常退出（exit=${child.exitCode}）`, bootLogPath };
        }

        const live = await probeBridge();
        if (live) {
            const st = live.state;

            // 命中 Cocos 3.8.8 AssetDBManager.init 异步挂载 enable 事件竞态：优先在进程内原地修复并重导（零重启）
            const hitStartupRace =
                st.brokenMetaCount > 0 ||
                st.brokenInternalMetaCount > 0 ||
                (st.assetDbReady && !st.assetDbBusy && (!st.importersRegistered || st.mainSceneImporter === '*'));

            if (hitStartupRace) {
                if (!healAttempted) {
                    healAttempted = true;
                    warn(
                        `检测到 Cocos 3.8.8 冷启动 importer 注册竞态（project=${st.brokenMetaCount}, internal=${st.brokenInternalMetaCount}），执行进程内零重启自愈…`,
                    );
                    try {
                        const healRes = await httpJson(live.port, 'POST', '/heal', {}, 150000);
                        if (healRes.data?.ok && healRes.data?.state?.ready) {
                            ok(
                                `进程内自愈完成（补挂 [${(healRes.data.repairedPackages || []).join(', ')}] 共 ${healRes.data.handlerCount} 个处理器，还原 ${healRes.data.restored} 个 meta，library=${healRes.data.state.importJsonCount} json）`,
                            );
                            continue;
                        }
                        warn(`进程内自愈未达就绪态（${healRes.data?.reason || 'unknown'}），转为冷重启恢复…`);
                    } catch (e) {
                        warn(`进程内自愈请求异常（${e.message}），转为冷重启恢复…`);
                    }
                }

                warn(
                    `命中 Cocos 3.8.8 冷启动 importer 注册竞态（projectBroken=${st.brokenMetaCount}, internalBroken=${st.brokenInternalMetaCount}），自动回滚快照并重启编辑器…`,
                );
                await stopThisInstance();
                const restored = restoreMetas ? restoreMetas() : 0;
                if (restored) info(`已从快照无损还原 ${restored} 个 .meta`);
                fs.rmSync(path.join(ROOT, 'library'), { recursive: true, force: true });
                fs.rmSync(path.join(ROOT, 'temp'), { recursive: true, force: true });
                await sleep(3000);
                return { ok: false, retryable: true, reason: 'cold_start_importer_race', bootLogPath };
            }

            if (st.importJsonCount !== lastJsonCount) {
                lastJsonCount = st.importJsonCount;
                info(
                    `资源导入进度：library json=${st.importJsonCount}，importers=${st.importerCount}，asset-db=${st.assetDbReady ? 'ready' : 'loading'}`,
                );
            }

            if (st.ready) {
                await sleep(1000);
                const recheck = await probeBridge();
                if (recheck?.state?.ready) {
                    const secs = ((Date.now() - started) / 1000).toFixed(1);
                    ok(`单实例编辑器就绪（${recheck.state.importJsonCount} 个 import json，用时 ${secs}s）`);
                    if (keepEditor) closeLogFd();
                    const bridgePort = recheck.port;
                    const bridgePid = recheck.pid;
                    return {
                        ok: true,
                        bridge: {
                            port: bridgePort,
                            pid: bridgePid,
                            spawnedByUs: true,
                            bootLogPath,
                            async release() {
                                if (keepEditor) {
                                    info(`--keep-editor：保留 Cocos Creator 常驻后台（pid=${bridgePid}），后续构建直接秒级复用`);
                                    return;
                                }
                                try {
                                    await httpJson(bridgePort, 'POST', '/quit', {}, 5000);
                                } catch {
                                    /* ignore */
                                }
                                await waitCreatorExit(20000);
                                closeLogFd();
                            },
                        },
                    };
                }
            }
        }
        await sleep(1000);
    }

    await stopThisInstance();
    if (restoreMetas) restoreMetas();
    return { ok: false, retryable: true, reason: '等待资源导入就绪超时', bootLogPath };
}

/**
 * 获取可用的编辑器桥接连接；若当前未启动编辑器，则拉起受控实例（含冷启动竞态自动自愈）。
 *
 * @param {{ keepEditor?: boolean, restoreMetas?: () => number }} opts
 */
export async function acquireBridge({ keepEditor = false, restoreMetas } = {}) {
    const existing = await probeBridge();
    if (existing) {
        if (existing.state.brokenMetaCount > 0 && restoreMetas) {
            const n = restoreMetas();
            if (n) warn(`复用前自动还原了 ${n} 个损坏的 .meta`);
        }
        ok(`复用已运行的 Cocos Creator 实例（pid=${existing.pid}, port=${existing.port}）`);
        return {
            port: existing.port,
            pid: existing.pid,
            spawnedByUs: false,
            async release() {
                /* 用户或后台常驻的编辑器绝不主动关闭 */
            },
        };
    }

    const stray = cocosProcesses();
    if (stray.length) {
        die(
            `检测到 Cocos Creator 进程正在运行（pid ${stray.map((p) => p.pid).join(', ')}），但未加载 release-bridge 扩展。\n` +
                `  原因通常是该编辑器在安装 release-bridge 之前就已打开，或打开的是其它工程。\n` +
                `  只需重启一次 Cocos Creator（之后即可一直常驻不关），或关闭后再运行本命令。`,
            2,
        );
    }

    let lastBootLog = 'build_release/cocos-editor.log';
    let lastReason = 'unknown';
    for (let attempt = 1; attempt <= MAX_COLD_ATTEMPTS; attempt++) {
        const res = await bootOnce({ keepEditor, restoreMetas, attempt });
        if (res.ok) return res.bridge;
        lastBootLog = path.relative(ROOT, res.bootLogPath || lastBootLog);
        lastReason = res.reason;
        if (!res.retryable) break;
    }

    if (restoreMetas) restoreMetas();
    die(`Cocos Creator 启动未就绪（${lastReason}），日志：${lastBootLog}`);
}

/**
 * 通过 release-bridge 在编辑器进程内触发构建
 */
export async function requestBridgeBuild(port, { configPath, refreshFirst }) {
    const res = await httpJson(
        port,
        'POST',
        '/build',
        { configPath, refreshFirst },
        BUILD_TIMEOUT_MS,
    );
    return res.data || { ok: false, error: `HTTP ${res.status}` };
}
