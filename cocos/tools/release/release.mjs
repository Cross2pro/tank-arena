#!/usr/bin/env node
/**
 * 坦克对战 · 自动化发布流水线（移植自《列车防线》）
 *
 * 一条命令完成：环境自检 → 类型检查 → 自动化测试 → 进程内构建（release-bridge） → 分包对齐 → 产物体检 → 上传体验版。
 *
 * 用法（在 cocos/ 目录下）：
 *   node tools/release/release.mjs                     # 完整发布（构建 + 体检 + 上传体验版）
 *   node tools/release/release.mjs --check             # 本地全检：自检+类型+测试+构建+体检，不上传
 *   node tools/release/release.mjs --bump patch        # 递增版本号（patch|minor|major）
 *   node tools/release/release.mjs --desc "版本说明"   # 自定义上传说明
 *   node tools/release/release.mjs --keep-editor       # 构建后保留编辑器后台常驻（二次构建 ~7s）
 *   node tools/release/release.mjs --no-clean          # 增量构建
 *   node tools/release/release.mjs --skip-tests        # 跳过自动化测试
 *   node tools/release/release.mjs --from audit        # 从指定步骤续跑
 *
 * 步骤名：preflight | type | test | build | finalize | audit | upload
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, ARTIFACT_DIR, section, info, ok, warn, die, readRelease, writeRelease, bumpVersion, lastCommitSubject } from './lib.mjs';
import { runPreflight } from './preflight.mjs';
import { runTypeCheck } from './typecheck.mjs';
import { runBuild } from './build.mjs';
import { runAudit } from './audit.mjs';
import { runUpload } from './upload.mjs';

const STEPS = ['preflight', 'type', 'test', 'build', 'finalize', 'audit', 'upload'];

const args = process.argv.slice(2);
const opts = { bump: null, desc: null, clean: true, dryRun: false, from: null, keepEditor: false, skipTests: false };
for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
        case '--check':
        case '--dry-run':
            opts.dryRun = true;
            break;
        case '--bump':
            opts.bump = args[++i];
            if (!['patch', 'minor', 'major'].includes(opts.bump)) die('--bump 取值须为 patch|minor|major');
            break;
        case '--desc':
            opts.desc = args[++i];
            break;
        case '--no-clean':
            opts.clean = false;
            break;
        case '--keep-editor':
            opts.keepEditor = true;
            break;
        case '--skip-tests':
            opts.skipTests = true;
            break;
        case '--from':
            opts.from = args[++i];
            break;
        case '-h':
        case '--help':
            console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
            process.exit(0);
        default:
            die(`未知参数：${args[i]}`);
    }
}

const startIdx = opts.from ? STEPS.indexOf(opts.from) : 0;
if (startIdx < 0) die(`--from 取值非法，可选：${STEPS.join(' | ')}`);
const should = (step) => STEPS.indexOf(step) >= startIdx;
let pendingTypeCheck = false;

section('坦克对战 · 自动化发布流水线');

if (opts.bump) {
    section('版本号递增');
    const release = readRelease();
    const prev = release.version;
    release.version = bumpVersion(prev, opts.bump);
    release.description = opts.desc || lastCommitSubject();
    writeRelease(release);
    ok(`v${prev} → v${release.version}（已写入 release.json）`);
}
{
    const ver = readRelease().version;
    const gtPath = path.join(ROOT, 'assets', 'scripts', 'GameTypes.ts');
    if (fs.existsSync(gtPath)) {
        const src = fs.readFileSync(gtPath, 'utf8');
        const next = src.replace(/export const APP_VERSION = '[^']*';/, `export const APP_VERSION = '${ver}';`);
        if (next !== src) {
            fs.writeFileSync(gtPath, next, 'utf8');
            ok(`已同步 UI 版本号 APP_VERSION = '${ver}'`);
        }
    }
}

if (should('preflight')) {
    if (!runPreflight({ needUpload: !opts.dryRun })) die('环境自检未通过');
    ok('环境自检通过');
}
if (should('type')) {
    const status = runTypeCheck();
    if (status === 'skipped') pendingTypeCheck = true;
}
if (should('test')) {
    section('自动化测试门禁');
    if (opts.skipTests) {
        warn('--skip-tests：已跳过自动化测试');
    } else {
        execFileSync(process.execPath, [path.join(ROOT, 'tools', 'test', 'run_all.mjs')], {
            stdio: 'inherit',
            cwd: ROOT,
        });
        ok('自动化测试全部通过');
    }
}
if (should('build')) {
    await runBuild({ clean: opts.clean, keepEditor: opts.keepEditor });
    if (pendingTypeCheck) runTypeCheck();
}
if (should('finalize')) {
    section('分包对齐与真机补丁（finalize）');
    execFileSync(
        process.execPath,
        [path.join(ROOT, 'tools', 'finalize_wechat_build.mjs'), 'build_release/wechatgame'],
        { stdio: 'inherit', cwd: ROOT },
    );
    ok('分包对齐完成');
}
if (should('audit')) runAudit();
if (should('upload')) {
    if (opts.dryRun) {
        section('上传体验版');
        warn('--dry-run / --check：跳过上传');
    } else {
        runUpload({ desc: opts.desc || readRelease().description });
    }
}

const release = readRelease();
section('发布完成');
ok(`v${release.version} ${opts.dryRun ? '（校验通过，未上传）' : '已上传为体验版'}`);
info(`产物与报告：cocos/${path.relative(ROOT, ARTIFACT_DIR)}/`);
