/**
 * 发布流水线 · 公共工具（移植自《列车防线》自动化流水线）
 *
 * 环境变量覆盖：
 *   COCOS_CREATOR_BIN   Cocos Creator 可执行文件
 *   WECHAT_DEVTOOLS_CLI 微信开发者工具 cli
 *   TSC_BIN             TypeScript 编译器
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** cocos 工程根目录 */
export const ROOT = path.resolve(__dirname, '..', '..');
/** 仓库根目录 */
export const REPO_ROOT = path.resolve(ROOT, '..');
/** 构建产物目录 */
export const BUILD_DIR = process.env.RELEASE_BUILD_DIR
    ? path.resolve(process.env.RELEASE_BUILD_DIR)
    : path.join(ROOT, 'build_release', 'wechatgame');
/** 归档目录（体积报告、上传回执） */
export const ARTIFACT_DIR = path.join(ROOT, 'build_release', 'artifacts');
/** 生成的构建配置 */
export const BUILD_CONFIG_PATH = path.join(ROOT, 'build_release', 'build-config.json');
/** 编辑器扩展 HTTP 桥接发现文件 */
export const BRIDGE_FILE = path.join(ROOT, 'build_release', 'release-bridge.json');
/** 单一版本号来源 */
export const RELEASE_FILE = path.join(REPO_ROOT, 'release.json');
/** 自定义分包列表（当前 2D 极简版全矢量渲染主包 < 2MB，留空待后续扩展） */
export const SUB_BUNDLES = [];

export const CREATOR_BIN =
    process.env.COCOS_CREATOR_BIN ||
    '/Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/MacOS/CocosCreator';

/** Cocos Creator 内置引擎默认资源目录（db://internal） */
export const ENGINE_INTERNAL_ASSETS = path.resolve(
    path.dirname(CREATOR_BIN),
    '..',
    'Resources',
    'resources',
    '3d',
    'engine',
    'editor',
    'assets',
);

/** 强制绕过系统代理，根治 Cocos 3.8.8 本地资源服务被代理劫持导致 meta 写坏问题 */
export const CREATOR_PROXY_ARGS = ['--proxy-server=direct://', '--proxy-bypass-list=*'];

export function cleanCreatorEnv(extra = {}) {
    const env = { ...process.env, ...extra };
    delete env.ELECTRON_RUN_AS_NODE;
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
        delete env[k];
    }
    env.NO_PROXY = '127.0.0.1,localhost,*';
    env.no_proxy = '127.0.0.1,localhost,*';
    return env;
}

export const WECHAT_CLI =
    process.env.WECHAT_DEVTOOLS_CLI || '/Applications/wechatwebdevtools.app/Contents/MacOS/cli';

export const TSC_BIN =
    process.env.TSC_BIN ||
    path.join(
        path.dirname(CREATOR_BIN),
        '..',
        'Resources',
        'app.asar.unpacked',
        'node_modules',
        'typescript',
        'bin',
        'tsc',
    );

export const MAIN_PACKAGE_LIMIT = 4 * 1024 * 1024;
export const TOTAL_PACKAGE_LIMIT = 30 * 1024 * 1024;

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const c = {
    bold: paint('1'),
    dim: paint('2'),
    green: paint('32'),
    red: paint('31'),
    yellow: paint('33'),
    cyan: paint('36'),
};

export function section(title) {
    console.log(`\n${c.cyan('▶')} ${c.bold(title)}`);
}
export function info(msg) {
    console.log(`  ${msg}`);
}
export function ok(msg) {
    console.log(`  ${c.green('✔')} ${msg}`);
}
export function warn(msg) {
    console.log(`  ${c.yellow('⚠')} ${msg}`);
}
export function fail(msg) {
    console.error(`  ${c.red('✘')} ${msg}`);
}
export function die(msg, code = 1) {
    fail(msg);
    process.exit(code);
}

export function sh(command, args, opts = {}) {
    const res = spawnSync(command, args, {
        stdio: opts.capture ? 'pipe' : 'inherit',
        encoding: 'utf8',
        cwd: opts.cwd || ROOT,
        env: { ...process.env, ...opts.env },
        timeout: opts.timeout,
    });
    if (res.error) die(`${command} 执行失败：${res.error.message}`);
    if (opts.allowFail) return res;
    if (res.status !== 0) {
        if (opts.capture) {
            console.error(res.stdout || '');
            console.error(res.stderr || '');
        }
        die(`${path.basename(command)} 退出码 ${res.status}`);
    }
    return res;
}

export function readRelease() {
    if (!fs.existsSync(RELEASE_FILE)) die(`缺少版本清单 ${RELEASE_FILE}`);
    const raw = JSON.parse(fs.readFileSync(RELEASE_FILE, 'utf8'));
    if (!/^\d+\.\d+\.\d+$/.test(raw.version || '')) die(`release.json 中 version 非法：${raw.version}`);
    if (raw.appid !== 'touristappid' && !/^wx[0-9a-f]{16}$/.test(raw.appid || '')) {
        die(`release.json 中 appid 非法：${raw.appid}（填真实 wx AppID 或本地检查用 touristappid）`);
    }
    return raw;
}

export function writeRelease(data) {
    fs.writeFileSync(RELEASE_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function bumpVersion(version, kind = 'patch') {
    const [maj, min, pat] = version.split('.').map(Number);
    if (kind === 'major') return `${maj + 1}.0.0`;
    if (kind === 'minor') return `${maj}.${min + 1}.0`;
    return `${maj}.${min}.${pat + 1}`;
}

export function dirSize(dir) {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) total += dirSize(full);
        else if (entry.isFile()) total += fs.statSync(full).size;
    }
    return total;
}

export const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
export const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;

const CREATOR_APP_BUNDLE = '/Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/';

export function cocosProcesses() {
    const res = spawnSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' });
    return (res.stdout || '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
            const i = l.indexOf(' ');
            return { pid: Number(l.slice(0, i)), comm: l.slice(i + 1).trim() };
        })
        .filter((p) => p.pid !== process.pid && p.comm.startsWith(CREATOR_APP_BUNDLE));
}

export function anyCocosProcess() {
    return cocosProcesses().length > 0;
}

export function assertCreatorIdle({ waitMs = 30_000 } = {}) {
    const deadline = Date.now() + waitMs;
    let notified = false;
    for (;;) {
        const procs = cocosProcesses();
        if (!procs.length) return;
        if (Date.now() >= deadline) {
            const pids = procs.map((p) => p.pid);
            die(`检测到 Cocos Creator 相关进程仍在运行（pid ${pids.join(', ')}）。请先退出后重试。`, 2);
        }
        if (!notified) {
            notified = true;
            warn(`等待 Cocos 进程退出（pid ${procs.map((p) => p.pid).join(', ')}）…`);
        }
        spawnSync('sleep', ['1']);
    }
}

export function lastCommitSubject() {
    const res = spawnSync('git', ['log', '-1', '--pretty=%s'], { cwd: REPO_ROOT, encoding: 'utf8' });
    return (res.stdout || '').trim() || 'release';
}

export function gitHead() {
    const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
    return (res.stdout || '').trim() || 'unknown';
}
