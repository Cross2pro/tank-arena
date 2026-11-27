/**
 * 流水线第 1 步：TypeScript 类型检查
 *
 * 注意：工程本身没有 node_modules，所以要用 Cocos Creator 自带的 tsc。
 * 而 temp/tsconfig.cocos.json 里的 paths/types 都是相对路径，直接 extends 会在
 * tsc 相对该文件解析时失败；这里在 build_release/（已 gitignore）下生成一份把
 * 相对路径改写为绝对路径的临时 tsconfig 作为入口。
 *
 * temp/ 由 Cocos 生成：全新 clone 第一次运行时它还不存在，此时返回 'skipped'，
 * 由流水线在构建完成后再补跑一次。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, TSC_BIN, section, ok, warn, die } from './lib.mjs';

export function runTypeCheck() {
    section('类型检查（tsc）');
    const basePath = path.join(ROOT, 'temp', 'tsconfig.cocos.json');
    if (!fs.existsSync(basePath)) {
        warn('temp/tsconfig.cocos.json 不存在（Cocos 尚未初始化该工程），类型检查推迟到构建之后');
        return 'skipped';
    }

    const declDir = path.join(ROOT, 'temp', 'declarations');
    const genTsconfig = path.join(ROOT, 'build_release', 'tsconfig.check.json');
    fs.mkdirSync(path.dirname(genTsconfig), { recursive: true });

    const gen = {
        extends: basePath,
        compilerOptions: {
            strict: false,
            skipLibCheck: true,
            noEmit: true,
            lib: ['ES2020', 'DOM'],
            types: [path.join(declDir, 'jsb'), path.join(declDir, 'cc.custom-macro'), path.join(declDir, 'cc'), path.join(declDir, 'cc.env')],
        },
        include: [path.join(ROOT, 'assets', '**', '*.ts')],
        exclude: [path.join(ROOT, 'library', '**'), path.join(ROOT, 'temp', '**'), path.join(ROOT, 'build_release', '**')],
    };
    fs.writeFileSync(genTsconfig, JSON.stringify(gen, null, 2));

    let status = 0;
    try {
        execFileSync(process.execPath, [TSC_BIN, '-p', genTsconfig], { stdio: 'inherit', cwd: ROOT });
    } catch (e) {
        status = typeof e.status === 'number' ? e.status : 1;
    } finally {
        fs.rmSync(genTsconfig, { force: true });
    }

    if (status !== 0) {
        if (process.env.RELEASE_TYPECHECK_NONBLOCKING === '1') {
            warn('类型检查有报错，但 RELEASE_TYPECHECK_NONBLOCKING=1，继续发布');
            return 'warned';
        }
        die('类型检查失败，已阻断构建（修复上面的 TS 报错后重试）');
    }
    ok('类型检查通过');
    return 'ok';
}
