'use strict';

const fs = require('fs');
const path = require('path');

const ASAR = '/Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/Resources/app.asar';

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

function restoreDirSnapshot(snapshotDir, targetBaseDir) {
    if (!snapshotDir || !targetBaseDir || !fs.existsSync(snapshotDir) || !fs.existsSync(targetBaseDir)) {
        return 0;
    }
    let restored = 0;
    for (const src of walkMetas(snapshotDir)) {
        const dst = path.join(targetBaseDir, path.relative(snapshotDir, src));
        const same = fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === fs.readFileSync(src, 'utf8');
        if (!same) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
            restored++;
        }
    }
    return restored;
}

exports.load = function load() {};
exports.unload = function unload() {};

exports.methods = {
    /**
     * 修复 Cocos Creator 3.8.8 AssetDBManager.init() 的原生异步竞态：
     *   AssetDBManager.init 在 await pluginManager.init() 之后又执行了 6 个异步 IPC，
     *   然后才挂载 pluginManager.on('enable', ...)，导致在此窗口期内完成 enable 的
     *   engine-extends 等内置扩展发出的 enable 事件丢失，assetHandlerManager 为空。
     *
     * 本方法在 worker 进程内补全所有已启用扩展的 asset-handler 注册，还原快照 .meta，
     * 并重新执行完整的 AssetDBManager._start() 导入流水线（全程无需重启编辑器进程）。
     */
    async repairAndRestartDB(opts = {}) {
        const admMod = require(`${ASAR}/builtin/asset-db/dist/worker/asset-db-manager.ccc`);
        const adm = admMod.assetDBManager;
        if (!adm) throw new Error('assetDBManager not found in worker');

        // 1. 补注册所有因竞态丢失 enable 事件的扩展 asset-handler
        const repairedPackages = [];
        const regMap = adm.pluginManager && adm.pluginManager.packageRegisterInfo ? adm.pluginManager.packageRegisterInfo : {};
        for (const [pkgName, info] of Object.entries(regMap)) {
            if (info && info.enable && Array.isArray(info.assetHandlerInfos) && info.assetHandlerInfos.length > 0) {
                const sample = info.assetHandlerInfos.find((h) => h.name && h.name !== '*') || info.assetHandlerInfos[0];
                if (sample && !adm.assetHandlerManager.name2handler[sample.name]) {
                    adm.assetHandlerManager.register(pkgName, info.assetHandlerInfos, info.internal);
                    repairedPackages.push(pkgName);
                }
            }
        }
        await adm.assetHandlerManager.activateRegisterAll();

        // 2. 停止当前残缺的 internal / assets 数据库实例
        for (const dbName of Object.keys(adm.assetDBMap || {})) {
            const db = adm.assetDBMap[dbName];
            if (db) {
                try {
                    await db.stop();
                } catch {
                    // ignore stop error
                }
                delete adm.assetDBMap[dbName];
            }
            if (adm.assetDBInfo && adm.assetDBInfo[dbName]) {
                adm.assetDBInfo[dbName].state = 'none';
            }
        }

        // 3. 从快照还原被兜底 '*' 污染的工程与引擎内置 .meta，并清空残缺的 library
        const projectPath = Editor.Project.path;
        const snapshotRoot = opts.snapshotRoot || path.join(projectPath, 'build_release', 'meta-snapshot');
        const internalSnapshotRoot =
            opts.internalSnapshotRoot || path.join(projectPath, 'build_release', 'meta-snapshot-internal');
        const internalTargetRoot =
            opts.internalTargetRoot ||
            (adm.assetDBInfo && adm.assetDBInfo.internal ? adm.assetDBInfo.internal.target : '');

        const restoredProject = restoreDirSnapshot(snapshotRoot, projectPath);
        const restoredInternal = restoreDirSnapshot(internalSnapshotRoot, internalTargetRoot);

        const libDir = path.join(projectPath, 'library');
        fs.rmSync(libDir, { recursive: true, force: true });
        fs.mkdirSync(libDir, { recursive: true });

        // 4. 按原生顺序完整重跑 _start()（含 beforePreStart / afterPreStart effect.bin / programming 编译）
        adm.ready = false;
        await adm._start();
        await adm.pluginManager.runHook('beforeReady');
        adm.ready = true;
        Editor.Message.broadcast('asset-db:ready');
        await adm.pluginManager.runHook('afterReady');
        await adm.assetHandlerManager.activateRegisterAll();
        await adm.step();

        return {
            ok: true,
            repairedPackages,
            restoredProject,
            restoredInternal,
            restored: restoredProject + restoredInternal,
            handlerCount: Object.keys(adm.assetHandlerManager.name2handler || {}).length,
        };
    },

    async queryHandlerSummary() {
        const admMod = require(`${ASAR}/builtin/asset-db/dist/worker/asset-db-manager.ccc`);
        const adm = admMod.assetDBManager;
        const names = Object.keys((adm && adm.assetHandlerManager && adm.assetHandlerManager.name2handler) || {});
        return {
            handlerCount: names.length,
            hasScene: names.includes('scene'),
            hasDirectory: names.includes('directory'),
            hasImage: names.includes('image'),
            hasTypescript: names.includes('typescript'),
            isCommand: Boolean(typeof window !== 'undefined' && window.Build && window.Build.isCommand),
        };
    },

    async setCommandBuildMode(enabled) {
        if (typeof window !== 'undefined' && window.Build) {
            const prev = Boolean(window.Build.isCommand);
            window.Build.isCommand = Boolean(enabled);
            return { ok: true, prev, current: window.Build.isCommand };
        }
        return { ok: false };
    },
};
