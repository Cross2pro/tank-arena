/**
 * 流水线第 4 步：上传到微信小游戏（体验版）
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
    WECHAT_CLI,
    BUILD_DIR,
    ARTIFACT_DIR,
    section,
    info,
    ok,
    die,
    readRelease,
    lastCommitSubject,
    gitHead,
} from './lib.mjs';

export function runUpload({ desc } = {}) {
    section('上传体验版');
    const release = readRelease();
    if (release.appid === 'touristappid') {
        die('当前 release.json 的 appid 仍为占位值 touristappid，请先填入真实微信小游戏 AppID 再上传');
    }
    const version = release.version;
    const description = (desc || lastCommitSubject()).slice(0, 60);

    info(`AppID:     ${release.appid}`);
    info(`版本号:    ${version}`);
    info(`版本说明:  ${description}`);
    info(`构建目录:  ${path.relative(process.cwd(), BUILD_DIR) || BUILD_DIR}`);
    info(`Commit:    ${gitHead()}`);

    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    const infoPath = path.join(ARTIFACT_DIR, `upload-info-v${version}.json`);
    if (fs.existsSync(infoPath)) fs.unlinkSync(infoPath);

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;

    let res = null;
    let out = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
        res = spawnSync(
            WECHAT_CLI,
            ['upload', '--project', BUILD_DIR, '--version', version, '--desc', description, '--info-output', infoPath],
            { encoding: 'utf8', timeout: 3 * 60 * 1000, env },
        );
        out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
        if (!res.error && res.status === 0 && fs.existsSync(infoPath)) break;
        if (attempt === 1 && /game\.json|ETIMEDOUT/i.test(out || res.error?.message || '')) {
            info('检测到开发者工具缓存了旧构建目录，正在重启微信开发者工具后自动重试上传...');
            spawnSync(WECHAT_CLI, ['quit'], { encoding: 'utf8', timeout: 15_000, env });
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2200);
            continue;
        }
        break;
    }
    if (out) console.log(out.split('\n').map((l) => `  ${l}`).join('\n'));
    if (res.error) die(`调用开发者工具失败：${res.error.message}`);
    if (res.status !== 0 || /\[error\]|✖\s*(compile|upload)/i.test(out) || !fs.existsSync(infoPath)) {
        die(`上传失败（退出码 ${res.status}，未生成回执 ${path.basename(infoPath)}）`);
    }

    const result = fs.existsSync(infoPath) ? JSON.parse(fs.readFileSync(infoPath, 'utf8')) : {};
    if (result.size) info(`上传体积 ${(result.size.total / 1024 / 1024).toFixed(2)} MB`);
    if (result.qrcode) {
        const base64 = String(result.qrcode).replace(/^data:image\/\w+;base64,/, '');
        fs.writeFileSync(path.join(ARTIFACT_DIR, `experience-qr-v${version}.png`), Buffer.from(base64, 'base64'));
        ok(`体验版二维码已保存：${path.relative(process.cwd(), path.join(ARTIFACT_DIR, `experience-qr-v${version}.png`))}`);
    }
    ok(`已上传 v${version}（体验版）`);
    return { version, description, info: result };
}
