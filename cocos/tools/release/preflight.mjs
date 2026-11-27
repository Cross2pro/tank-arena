/**
 * 流水线第 0 步：环境自检
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    CREATOR_BIN,
    ENGINE_INTERNAL_ASSETS,
    WECHAT_CLI,
    TSC_BIN,
    ROOT,
    cleanCreatorEnv,
    section,
    info,
    ok,
    warn,
    fail,
} from './lib.mjs';

function existsFile(p) {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}

function run(cmd, args) {
    const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, env: cleanCreatorEnv() });
    return { status: res.status, out: `${res.stdout || ''}${res.stderr || ''}`.trim() };
}

export function runPreflight(opts = {}) {
    section('环境自检');
    let allOk = true;
    const bad = (msg) => {
        fail(msg);
        allOk = false;
    };

    if (!existsFile(CREATOR_BIN)) bad(`找不到 Cocos Creator：${CREATOR_BIN}`);
    else ok(`Cocos Creator ${CREATOR_BIN.split('/Creator/')[1]?.split('/')[0] ?? ''}`);

    if (!existsFile(TSC_BIN)) bad(`找不到 tsc：${TSC_BIN}`);
    else {
        const v = run(process.execPath, [TSC_BIN, '-v']);
        ok(`TypeScript ${v.out.replace(/^Version\s*/, '')}`);
    }

    if (!existsFile(WECHAT_CLI)) {
        if (opts.needUpload) bad(`找不到微信开发者工具 CLI：${WECHAT_CLI}`);
        else warn(`未检测到微信开发者工具 CLI（仅 --check 模式不阻断）`);
    } else {
        const plist = WECHAT_CLI.replace(/\/Contents\/MacOS\/[^/]+$/, '/Contents/Info.plist');
        const v = run('defaults', ['read', plist, 'CFBundleShortVersionString']);
        ok(`微信开发者工具 CLI${v.status === 0 && v.out ? `（${v.out}）` : ''}`);
    }

    const git = run('git', ['-C', ROOT, 'status', '--porcelain']);
    if (git.status === 0) {
        if (git.out) warn(`工作区有未提交改动（${git.out.split('\n').length} 个文件），构建仍会继续`);
        else ok('Git 工作区干净');
    }

    if (opts.needUpload) {
        const login = run(WECHAT_CLI, ['islogin']);
        if (/"login"\s*:\s*true/.test(login.out)) ok('微信开发者工具已登录');
        else bad(`微信开发者工具未登录，请先打开开发者工具扫码登录（${login.out.split('\n').pop()}）`);
    }

    for (const f of [
        'assets/main.scene',
        'assets/scripts/GameApp.ts',
        'extensions/release-bridge/package.json',
        'extensions/release-bridge/main.js',
        'extensions/release-bridge/asset-db-worker.js',
        'tools/finalize_wechat_build.mjs',
        'tools/wechat_build_config.json',
        'tools/test/run_all.mjs',
    ]) {
        if (!fs.existsSync(`${ROOT}/${f}`)) bad(`缺少 ${f}`);
    }

    const broken = [];
    const walkMeta = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'library' || entry.name === 'temp' || entry.name === 'build_release') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walkMeta(full);
            else if (entry.name.endsWith('.meta')) {
                try {
                    if (JSON.parse(fs.readFileSync(full, 'utf8')).importer === '*') broken.push(full);
                } catch {
                    broken.push(full);
                }
            }
        }
    };
    walkMeta(path.join(ROOT, 'assets'));
    if (broken.length) {
        bad(`发现 ${broken.length} 个损坏的 .meta（importer:"*"）：${path.relative(ROOT, broken[0])}`);
    } else {
        ok('资源 meta 完整');
    }

    if (fs.existsSync(ENGINE_INTERNAL_ASSETS)) {
        const brokenInternal = [];
        const walkInternal = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walkInternal(full);
                else if (entry.name.endsWith('.meta')) {
                    try {
                        const m = JSON.parse(fs.readFileSync(full, 'utf8'));
                        if (m.importer === '*' && m.ver === '0.0.1') brokenInternal.push(full);
                    } catch {
                        brokenInternal.push(full);
                    }
                }
            }
        };
        walkInternal(ENGINE_INTERNAL_ASSETS);
        if (brokenInternal.length) {
            bad(`发现 Cocos 内置引擎 db://internal 下有 ${brokenInternal.length} 个损坏的 .meta`);
        } else {
            ok('Cocos 内置引擎 meta 完整');
        }
    }

    if (allOk) info('');
    return allOk;
}
