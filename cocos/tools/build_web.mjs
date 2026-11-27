#!/usr/bin/env node
/**
 * 坦克对战 · 零依赖静态 Web 发布构建脚本（供 GitHub Pages / 任意静态托管直接分发试玩）
 *
 * 直接调用 Cocos Creator 内置 TypeScript 5.8 编译器，将真实游戏核心源码
 * （assets/scripts/GameTypes.ts + game/*.ts + core/AudioService.ts）编译为纯净浏览器 ESM，
 * 并生成自适应手机竖/横屏（虚拟摇杆 + 开火键）与桌面键鼠的完整可玩版本输出至 ../docs/。
 *
 * 用法（在 cocos/ 目录下）：
 *   npm run build:web
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { TSC_BIN } from './release/lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COCOS_ROOT = path.resolve(__dirname, '..');
const SCRIPTS_ROOT = path.join(COCOS_ROOT, 'assets', 'scripts');
const OUT_DIR = path.resolve(COCOS_ROOT, '..', 'docs');

const require = createRequire(import.meta.url);
const ts = require(path.resolve(path.dirname(TSC_BIN), '..'));

const SOURCE_FILES = [
    'GameTypes.ts',
    'core/AudioService.ts',
    'game/Prng.ts',
    'game/MazeGenerator.ts',
    'game/Ballistics.ts',
    'game/TankArenaEngine.ts',
    'game/NeuralNet.ts',
    'game/NeuralAIWeights.ts',
    'game/NeuralAI.ts',
    'game/TacticalAI.ts',
    'game/TutorialManager.ts',
    'game/NetTransport.ts',
];

function transpileFile(relTs) {
    const absPath = path.join(SCRIPTS_ROOT, relTs);
    const raw = fs.readFileSync(absPath, 'utf8');
    const out = ts.transpileModule(raw, {
        fileName: absPath,
        compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
            verbatimModuleSyntax: false,
        },
    });
    // 将相对导入改写为静态 .js 文件路径
    return out.outputText.replace(
        /(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g,
        (m, pre, spec, post) => {
            if (spec.endsWith('.js')) return m;
            if (spec.endsWith('.ts')) return `${pre}${spec.slice(0, -3)}.js${post}`;
            return `${pre}${spec}.js${post}`;
        },
    );
}

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<title>TANK ARENA · 坦克对战（2D迷宫弹射AI对决）</title>
<style>
  :root {
    --bg: #f4f6f9;
    --card: #ffffff;
    --ink: #0f172a;
    --sub: #475569;
    --muted: #94a3b8;
    --border: #cbd5e1;
    --red: #dc2626;
    --green: #16a34a;
    --blue: #2563eb;
    --amber: #d97706;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: var(--bg); color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    overflow: hidden; user-select: none; -webkit-user-select: none; touch-action: none;
  }
  .app {
    width: 100%; height: 100%;
    display: flex; flex-direction: column; align-items: center; justify-content: flex-start;
    padding: max(8px, env(safe-area-inset-top)) max(10px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(10px, env(safe-area-inset-left));
    gap: 8px;
  }
  .topbar {
    width: 100%; max-width: 1140px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    flex-shrink: 0;
  }
  .brand { font-weight: 900; font-size: 18px; letter-spacing: 0.4px; white-space: nowrap; }
  .status { font-weight: 700; font-size: 13px; color: var(--sub); text-align: center; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .top-right { display: flex; align-items: center; gap: 8px; }
  .timer { font-weight: 800; font-variant-numeric: tabular-nums; font-size: 16px; min-width: 56px; text-align: right; }
  .icon-btn {
    border: 1.5px solid var(--border); background: var(--card); color: var(--ink);
    border-radius: 8px; padding: 5px 10px; font-size: 12px; font-weight: 700; cursor: pointer;
  }
  .icon-btn.active { background: var(--ink); color: #fff; border-color: var(--ink); }

  .main {
    width: 100%; max-width: 1140px; flex: 1; min-height: 0;
    display: flex; gap: 14px; align-items: center; justify-content: center;
  }
  .stage-wrap {
    position: relative; flex: 1; min-width: 0; height: 100%;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  }
  canvas#cv {
    background: #fff; border: 2px solid #1e293b; border-radius: 6px;
    box-shadow: 0 8px 24px rgba(15,23,42,.08);
    max-width: 100%; max-height: 100%; display: block;
  }
  .side {
    width: 244px; flex-shrink: 0;
    display: flex; flex-direction: column; gap: 10px; max-height: 100%; overflow-y: auto;
  }
  .card {
    background: var(--card); border: 1.5px solid var(--border); border-radius: 10px;
    padding: 11px 13px; box-shadow: 0 3px 10px rgba(15,23,42,.04);
  }
  .card-title {
    font-size: 13px; font-weight: 800; margin: 0 0 8px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .score-row {
    display: flex; align-items: center; justify-content: space-between;
    padding: 5px 0; border-bottom: 1px solid #f1f5f9; font-size: 13px;
  }
  .score-row:last-child { border-bottom: none; }
  .swatch { width: 13px; height: 13px; border-radius: 3px; display: inline-block; margin-right: 7px; vertical-align: -2px; }
  .badge { font-size: 10px; padding: 2px 6px; border-radius: 4px; background: #f1f5f9; color: #334155; font-weight: 800; }
  .badge.you { background: #fee2e2; color: #b91c1c; }
  .badge.ko { background: #f1f5f9; color: #94a3b8; }

  .btn {
    width: 100%; padding: 10px 12px; border-radius: 9px;
    border: 1.5px solid var(--border); background: #fff; color: var(--ink);
    font-weight: 800; font-size: 14px; cursor: pointer; transition: transform .06s;
  }
  .btn:active { transform: scale(0.97); }
  .btn.primary { background: var(--red); color: #fff; border-color: var(--red); }
  .btn.dark { background: var(--ink); color: #fff; border-color: var(--ink); }
  .btn + .btn { margin-top: 7px; }

  /* 教学底部浮条 */
  .tut-banner {
    width: 100%; max-width: 864px;
    background: #fffbeb; border: 1.5px solid var(--amber); border-radius: 10px;
    padding: 8px 12px; display: none; align-items: center; justify-content: space-between; gap: 10px;
    flex-shrink: 0;
  }
  .tut-title { font-weight: 800; color: #b45309; font-size: 14px; }
  .tut-hint { font-size: 12px; color: var(--ink); margin-top: 2px; line-height: 1.35; }

  /* 居中回合横幅 */
  .round-toast {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
    background: rgba(15, 23, 42, 0.92); color: #fff; border: 2px solid #fff;
    padding: 12px 24px; border-radius: 12px; font-weight: 900; font-size: 18px;
    pointer-events: none; display: none; text-align: center; box-shadow: 0 12px 30px rgba(0,0,0,.22);
    z-index: 20;
  }

  /* 全屏大厅/结算弹窗 */
  .overlay {
    position: fixed; inset: 0; background: rgba(244, 246, 249, 0.84);
    backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px);
    display: flex; align-items: center; justify-content: center;
    padding: 16px; z-index: 40;
  }
  .modal {
    width: 100%; max-width: 480px; max-height: 92vh; overflow-y: auto;
    background: #fff; border: 2px solid var(--ink); border-radius: 16px;
    padding: 22px 20px; box-shadow: 0 18px 46px rgba(15, 23, 42, .16);
    text-align: center;
  }
  .modal h1 { margin: 0; font-size: 30px; font-weight: 900; letter-spacing: 0.6px; }
  .modal .tagline { font-size: 13px; color: var(--sub); font-weight: 600; margin: 6px 0 4px; }
  .modal .rule { font-size: 12px; color: var(--muted); margin-bottom: 14px; }
  .diff-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 8px 0 14px; }
  .diff-pill {
    padding: 8px 4px; border-radius: 8px; border: 1.5px solid var(--border);
    background: #f8fafc; color: var(--ink); font-weight: 800; font-size: 12px; cursor: pointer;
  }
  .diff-pill.active { background: var(--ink); color: #fff; border-color: var(--ink); }
  .diff-pill.active.rl { background: var(--red); border-color: var(--red); }
  .btn-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
  .btn-row .btn + .btn { margin-top: 0; }
  .foot-tip { margin-top: 12px; font-size: 11px; color: var(--muted); line-height: 1.5; }

  /* 移动端触屏控制层（支持「虚拟摇杆」与「左手移动+右手旋转射击」双布局） */
  .touch-layer {
    position: fixed; inset: 0; pointer-events: none; z-index: 30; display: none;
  }
  .touch-layer.visible { display: block; }
  .layout-group { position: absolute; inset: 0; pointer-events: none; display: none; }
  .layout-group.active { display: block; }

  /* 布局 1：虚拟摇杆 */
  .joy-zone {
    position: absolute; left: max(14px, env(safe-area-inset-left)); bottom: max(16px, env(safe-area-inset-bottom));
    width: 156px; height: 156px; pointer-events: auto; touch-action: none;
    display: flex; align-items: center; justify-content: center;
  }
  .joy-base {
    width: 122px; height: 122px; border-radius: 50%;
    background: rgba(15, 23, 42, 0.08); border: 2.5px solid rgba(30, 41, 59, 0.32);
    position: relative;
  }
  .joy-knob {
    width: 50px; height: 50px; border-radius: 50%;
    background: rgba(15, 23, 42, 0.72); border: 2.5px solid rgba(255, 255, 255, 0.9);
    position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
    box-shadow: 0 4px 12px rgba(0,0,0,.18);
  }
  .fire-btn {
    position: absolute; right: max(20px, env(safe-area-inset-right)); bottom: max(26px, env(safe-area-inset-bottom));
    width: 96px; height: 96px; border-radius: 50%;
    background: rgba(220, 38, 38, 0.88); border: 3px solid rgba(255,255,255,0.92);
    color: #fff; font-weight: 900; font-size: 20px; letter-spacing: 1px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    box-shadow: 0 8px 20px rgba(220, 38, 38, .35); pointer-events: auto; touch-action: none;
  }
  .fire-btn small { font-size: 10px; opacity: 0.88; letter-spacing: 0.5px; }
  .fire-btn.pressed { transform: scale(0.92); background: rgba(185, 28, 28, 0.96); }

  /* 布局 2：左手移动（前进/倒车）+ 右手旋转（左转/右转）与射击 */
  .split-move-pad {
    position: absolute; left: max(16px, env(safe-area-inset-left)); bottom: max(16px, env(safe-area-inset-bottom));
    width: 92px; height: 176px; pointer-events: auto; touch-action: none;
    display: flex; flex-direction: column; gap: 10px;
  }
  .pad-key {
    flex: 1; border-radius: 16px;
    background: rgba(255, 255, 255, 0.86); border: 2px solid rgba(30, 41, 59, 0.42);
    color: var(--ink); font-weight: 900; font-size: 15px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.12); pointer-events: none;
    transition: background .06s, transform .06s;
  }
  .pad-key small { font-size: 10px; color: var(--sub); font-weight: 700; margin-top: 2px; }
  .pad-key.active-fwd { background: rgba(22, 163, 74, 0.28); border-color: #16a34a; transform: scale(0.96); }
  .pad-key.active-rev { background: rgba(217, 119, 6, 0.28); border-color: #d97706; transform: scale(0.96); }
  .pad-key.active-turn { background: rgba(37, 99, 235, 0.26); border-color: #2563eb; transform: scale(0.96); }

  .split-right-cluster {
    position: absolute; right: max(14px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom));
    display: flex; flex-direction: column; align-items: flex-end; gap: 10px; pointer-events: none;
  }
  .split-fire-btn {
    position: static; width: 88px; height: 88px; font-size: 18px;
  }
  .split-turn-pad {
    width: 188px; height: 80px; pointer-events: auto; touch-action: none;
    display: flex; gap: 10px;
  }

  .ctrl-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 6px 0 14px; }
  .ctrl-pill {
    padding: 8px 6px; border-radius: 8px; border: 1.5px solid var(--border);
    background: #f8fafc; color: var(--ink); font-weight: 800; font-size: 12px; cursor: pointer;
    line-height: 1.35;
  }
  .ctrl-pill small { display: block; font-size: 10px; font-weight: 600; color: var(--muted); }
  .ctrl-pill.active { background: var(--ink); color: #fff; border-color: var(--ink); }
  .ctrl-pill.active small { color: #cbd5e1; }

  /* 手机端窄屏/竖屏自动切为紧凑布局 */
  @media (max-width: 900px) {
    .brand { font-size: 15px; }
    .main { flex-direction: column; gap: 6px; }
    .side { width: 100%; flex-direction: row; flex-wrap: nowrap; gap: 6px; overflow: visible; }
    .side .card { flex: 1; padding: 6px 8px; }
    .side .desktop-only { display: none; }
    .score-grid-mobile { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
    .score-row { flex-direction: column; border-bottom: none; padding: 2px; text-align: center; font-size: 11px; gap: 2px; }
    .stage-wrap { padding-bottom: 120px; }
  }
</style>
</head>
<body>
<div class="app">
  <div class="topbar">
    <div class="brand">TANK ARENA</div>
    <div class="status" id="statusLine">2D 迷宫弹射对决 · 100% 同数值公平竞技</div>
    <div class="top-right">
      <div class="timer" id="timer">0:00.0</div>
      <button class="icon-btn" id="btnSound">音效:开</button>
      <button class="icon-btn" id="btnDebug">透视</button>
      <button class="icon-btn" id="btnTouch">摇杆</button>
      <button class="icon-btn active" id="btnMenu">大厅</button>
    </div>
  </div>

  <div class="main">
    <div class="stage-wrap" id="stageWrap">
      <canvas id="cv" width="864" height="576"></canvas>
      <div class="round-toast" id="roundToast"></div>
      <div class="tut-banner" id="tutBanner">
        <div>
          <div class="tut-title" id="tutTitle"></div>
          <div class="tut-hint" id="tutHint"></div>
        </div>
        <button class="icon-btn active" id="btnSkipTut" style="white-space:nowrap;padding:7px 12px">跳过教学</button>
      </div>
    </div>

    <div class="side">
      <div class="card">
        <div class="card-title"><span>SCORE</span><span style="color:var(--muted);font-size:11px">胜+1 平+0.5</span></div>
        <div id="scoreRows" class="score-grid-mobile"></div>
      </div>
      <div class="card desktop-only">
        <div class="card-title">操作说明</div>
        <div style="font-size:12px;color:var(--sub);line-height:1.65">
          <b>W/S</b> 或 <b>↑/↓</b>：前进 / 倒车<br/>
          <b>A/D</b> 或 <b>←/→</b>：左转 / 右转<br/>
          <b>空格 / J</b>：开火（可墙壁反弹）<br/>
          <b>V</b>：开关 AI 弹道透视<br/>
          <span style="color:var(--red);font-weight:700">小心：自己反弹的子弹也会击毁自己！</span>
        </div>
      </div>
    </div>
  </div>
</div>

<!-- 触屏控制层 -->
<div class="touch-layer" id="touchLayer">
  <!-- 布局 1：单摇杆 + 开火 -->
  <div class="layout-group active" id="joyGroup">
    <div class="joy-zone" id="joyZone">
      <div class="joy-base" id="joyBase"><div class="joy-knob" id="joyKnob"></div></div>
    </div>
    <div class="fire-btn" id="fireBtn">开火<small>FIRE</small></div>
  </div>
  <!-- 布局 2：左手前进/倒车 + 右手左转/右转 & 开火 -->
  <div class="layout-group" id="splitGroup">
    <div class="split-move-pad" id="splitMovePad">
      <div class="pad-key" id="keyFwd">▲ 前进<small>可上下滑动</small></div>
      <div class="pad-key" id="keyRev">▼ 倒车<small>REV</small></div>
    </div>
    <div class="split-right-cluster">
      <div class="fire-btn split-fire-btn" id="splitFireBtn">开火<small>FIRE</small></div>
      <div class="split-turn-pad" id="splitTurnPad">
        <div class="pad-key" id="keyLeft">↺ 左转<small>可左右滑</small></div>
        <div class="pad-key" id="keyRight">右转 ↻<small>精准瞄准</small></div>
      </div>
    </div>
  </div>
</div>

<!-- 大厅弹窗 -->
<div class="overlay" id="lobbyOverlay">
  <div class="modal">
    <h1>TANK ARENA</h1>
    <div class="tagline">2D 极简迷宫坦克大战 · 状态机 & 强化学习 AI 对决</div>
    <div class="rule">4 坦克混战 · 墙壁反弹 · 单发致命 · 玩家与 AI 100% 同数值</div>

    <div style="font-size:12px;font-weight:800;color:var(--sub);text-align:left">选择 AI 强度（仅决策算法分级，物理数值完全一致）</div>
    <div class="diff-grid" id="diffGrid">
      <button class="diff-pill" data-diff="easy">新手 AI</button>
      <button class="diff-pill" data-diff="hard">精英 AI</button>
      <button class="diff-pill" data-diff="master">宗师 FSM</button>
      <button class="diff-pill active rl" data-diff="neural">绝境 RL</button>
    </div>

    <div style="font-size:12px;font-weight:800;color:var(--sub);text-align:left">手机触屏操控布局（局内顶部按钮也可一键切换）</div>
    <div class="ctrl-grid" id="ctrlGrid">
      <button class="ctrl-pill active" data-layout="joystick">单摇杆模式<small>左下摇杆 + 右下开火</small></button>
      <button class="ctrl-pill" data-layout="split">分体双操（精准反弹）<small>左手前进倒车 + 右手旋转射击</small></button>
    </div>

    <button class="btn primary" id="btnStartPrimary">开始新手教学（首次推荐）</button>
    <button class="btn dark" id="btnStartSecondary">直接进入 4 坦克 AI 混战</button>
    <div class="btn-row">
      <button class="btn" id="btnWatchRl">观战：RL vs 3宗师</button>
      <button class="btn" id="btnWatchAll">观战：4 AI 巅峰战</button>
    </div>
    <div class="foot-tip">
      电脑：WASD / 方向键移动，空格开火 · 手机：自动开启左下虚拟摇杆 + 右下开火键<br/>
      绝境 RL 为模仿学习 + 自博弈强化学习实训权重（16.7 KB 零依赖推理）
    </div>
  </div>
</div>

<!-- 整场结算弹窗 -->
<div class="overlay" id="resultOverlay" style="display:none">
  <div class="modal">
    <h1 id="resultTitle" style="font-size:24px">本场结束</h1>
    <div class="tagline" id="resultSub"></div>
    <div id="resultRows" style="margin:14px 0;text-align:left"></div>
    <div class="btn-row">
      <button class="btn primary" id="btnRematch">再来一场</button>
      <button class="btn" id="btnBackLobby">返回大厅</button>
    </div>
  </div>
</div>

<script type="module">
import { ARENA_DEFAULTS, DEFAULT_SLOTS, TANK_STATS } from './js/GameTypes.js';
import { AudioService } from './js/core/AudioService.js';
import { normalizeAngle } from './js/game/Ballistics.js';
import { TankArenaEngine } from './js/game/TankArenaEngine.js';
import { TacticalAIController } from './js/game/TacticalAI.js';
import { TutorialManager } from './js/game/TutorialManager.js';

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const stageWrap = document.getElementById('stageWrap');
const statusLine = document.getElementById('statusLine');
const timerEl = document.getElementById('timer');
const scoreRows = document.getElementById('scoreRows');
const tutBanner = document.getElementById('tutBanner');
const tutTitle = document.getElementById('tutTitle');
const tutHint = document.getElementById('tutHint');
const roundToast = document.getElementById('roundToast');
const lobbyOverlay = document.getElementById('lobbyOverlay');
const resultOverlay = document.getElementById('resultOverlay');
const touchLayer = document.getElementById('touchLayer');
const btnDebug = document.getElementById('btnDebug');
const btnTouch = document.getElementById('btnTouch');
const btnSound = document.getElementById('btnSound');
const btnStartPrimary = document.getElementById('btnStartPrimary');
const btnStartSecondary = document.getElementById('btnStartSecondary');

const DIFF_NAMES = { easy: '新手 AI', hard: '精英 AI', master: '宗师 FSM', neural: '绝境 RL' };
const isTouchCapable = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

let mode = 'lobby';
let difficulty = 'neural';
let showDebug = false;
let showTouch = isTouchCapable;
let touchLayout = localStorage.getItem('tank_arena_touch_layout') === 'split' ? 'split' : 'joystick';
let engine = null;
let tutorial = null;
let ais = new Map();
let pulse = 0;

// 键盘状态
const keys = new Set();
let fireQueued = false;

window.addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Space' || e.code === 'KeyJ' || e.code === 'Enter') fireQueued = true;
  if (e.code === 'KeyV') toggleDebug();
  if (e.code === 'Escape' && mode !== 'lobby') openLobby();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// 虚拟摇杆 + 分体双操触控
const joyGroup = document.getElementById('joyGroup');
const splitGroup = document.getElementById('splitGroup');
const joyZone = document.getElementById('joyZone');
const joyBase = document.getElementById('joyBase');
const joyKnob = document.getElementById('joyKnob');
const fireBtn = document.getElementById('fireBtn');
const splitFireBtn = document.getElementById('splitFireBtn');
const splitMovePad = document.getElementById('splitMovePad');
const splitTurnPad = document.getElementById('splitTurnPad');
const keyFwd = document.getElementById('keyFwd');
const keyRev = document.getElementById('keyRev');
const keyLeft = document.getElementById('keyLeft');
const keyRight = document.getElementById('keyRight');

let joyPointerId = null;
let stickX = 0, stickY = 0;
let movePointerId = null;
let turnPointerId = null;
let splitMoveVal = 0;
let splitTurnVal = 0;
let touchFireHeld = false;
const JOY_MAX = 48;

function updateJoyFromClient(cx, cy) {
  const rect = joyBase.getBoundingClientRect();
  const ox = rect.left + rect.width * 0.5;
  const oy = rect.top + rect.height * 0.5;
  const dx = cx - ox;
  const dy = cy - oy;
  const d = Math.hypot(dx, dy);
  const cl = Math.min(d, JOY_MAX);
  const nx = d > 1e-3 ? dx / d : 0;
  const ny = d > 1e-3 ? dy / d : 0;
  joyKnob.style.transform = \`translate(calc(-50% + \${nx * cl}px), calc(-50% + \${ny * cl}px))\`;
  stickX = (nx * cl) / JOY_MAX;
  stickY = (ny * cl) / JOY_MAX;
}
function resetJoy() {
  joyPointerId = null;
  stickX = 0; stickY = 0;
  joyKnob.style.transform = 'translate(-50%, -50%)';
}
joyZone.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  joyPointerId = e.pointerId;
  joyZone.setPointerCapture(e.pointerId);
  updateJoyFromClient(e.clientX, e.clientY);
});
joyZone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== joyPointerId) return;
  e.preventDefault();
  updateJoyFromClient(e.clientX, e.clientY);
});
joyZone.addEventListener('pointerup', (e) => { if (e.pointerId === joyPointerId) resetJoy(); });
joyZone.addEventListener('pointercancel', (e) => { if (e.pointerId === joyPointerId) resetJoy(); });

// 分体双操：左手前进/倒车（点按或上下滑动无缝过渡）
function updateSplitMove(cy) {
  const rect = splitMovePad.getBoundingClientRect();
  const rel = ((rect.top + rect.height * 0.5) - cy) / (rect.height * 0.42); // 上正下负
  splitMoveVal = Math.abs(rel) < 0.14 ? 0 : Math.max(-1, Math.min(1, rel));
  keyFwd.classList.toggle('active-fwd', splitMoveVal > 0.14);
  keyRev.classList.toggle('active-rev', splitMoveVal < -0.14);
}
function resetSplitMove() {
  movePointerId = null;
  splitMoveVal = 0;
  keyFwd.classList.remove('active-fwd');
  keyRev.classList.remove('active-rev');
}
splitMovePad.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  movePointerId = e.pointerId;
  splitMovePad.setPointerCapture(e.pointerId);
  updateSplitMove(e.clientY);
});
splitMovePad.addEventListener('pointermove', (e) => {
  if (e.pointerId !== movePointerId) return;
  e.preventDefault();
  updateSplitMove(e.clientY);
});
splitMovePad.addEventListener('pointerup', (e) => { if (e.pointerId === movePointerId) resetSplitMove(); });
splitMovePad.addEventListener('pointercancel', (e) => { if (e.pointerId === movePointerId) resetSplitMove(); });

// 分体双操：右手左转/右转（点按或左右滑动精准微调炮口）
function updateSplitTurn(cx) {
  const rect = splitTurnPad.getBoundingClientRect();
  const rel = (cx - (rect.left + rect.width * 0.5)) / (rect.width * 0.42); // 左负右正
  splitTurnVal = Math.abs(rel) < 0.12 ? 0 : Math.max(-1, Math.min(1, rel));
  keyLeft.classList.toggle('active-turn', splitTurnVal < -0.12);
  keyRight.classList.toggle('active-turn', splitTurnVal > 0.12);
}
function resetSplitTurn() {
  turnPointerId = null;
  splitTurnVal = 0;
  keyLeft.classList.remove('active-turn');
  keyRight.classList.remove('active-turn');
}
splitTurnPad.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  turnPointerId = e.pointerId;
  splitTurnPad.setPointerCapture(e.pointerId);
  updateSplitTurn(e.clientX);
});
splitTurnPad.addEventListener('pointermove', (e) => {
  if (e.pointerId !== turnPointerId) return;
  e.preventDefault();
  updateSplitTurn(e.clientX);
});
splitTurnPad.addEventListener('pointerup', (e) => { if (e.pointerId === turnPointerId) resetSplitTurn(); });
splitTurnPad.addEventListener('pointercancel', (e) => { if (e.pointerId === turnPointerId) resetSplitTurn(); });

// 开火按钮（两套布局共用）
function bindFireButton(el) {
  let firePid = null;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    firePid = e.pointerId;
    el.setPointerCapture(e.pointerId);
    touchFireHeld = true;
    fireQueued = true;
    el.classList.add('pressed');
  });
  const endF = (e) => {
    if (firePid !== null && e.pointerId !== firePid) return;
    firePid = null;
    touchFireHeld = false;
    el.classList.remove('pressed');
  };
  el.addEventListener('pointerup', endF);
  el.addEventListener('pointercancel', endF);
}
bindFireButton(fireBtn);
bindFireButton(splitFireBtn);

function syncButtons() {
  btnDebug.classList.toggle('active', showDebug);
  btnTouch.classList.toggle('active', showTouch);
  btnTouch.textContent = !showTouch ? '触屏:关' : (touchLayout === 'split' ? '左移+右转射' : '单摇杆');
  btnSound.textContent = AudioService.inst.muted ? '音效:关' : '音效:开';
  const playable = mode === 'battle' || mode === 'tutorial';
  touchLayer.classList.toggle('visible', playable && showTouch);
  joyGroup.classList.toggle('active', touchLayout === 'joystick');
  splitGroup.classList.toggle('active', touchLayout === 'split');
  document.querySelectorAll('#ctrlGrid .ctrl-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.layout === touchLayout);
  });
  if (!playable || !showTouch) { resetJoy(); resetSplitMove(); resetSplitTurn(); }
}
function toggleDebug() { showDebug = !showDebug; syncButtons(); }
btnDebug.onclick = toggleDebug;
btnTouch.onclick = () => {
  // 三态快捷切换：关闭 -> 单摇杆 -> 左移+右转射 -> 关闭
  if (!showTouch) { showTouch = true; touchLayout = 'joystick'; }
  else if (touchLayout === 'joystick') { touchLayout = 'split'; }
  else { showTouch = false; }
  localStorage.setItem('tank_arena_touch_layout', touchLayout);
  syncButtons();
};
document.querySelectorAll('#ctrlGrid .ctrl-pill').forEach((btn) => {
  btn.onclick = () => {
    touchLayout = btn.dataset.layout;
    showTouch = true;
    localStorage.setItem('tank_arena_touch_layout', touchLayout);
    syncButtons();
  };
});
btnSound.onclick = () => { AudioService.inst.muted = !AudioService.inst.muted; syncButtons(); };
document.getElementById('btnMenu').onclick = openLobby;
document.getElementById('btnSkipTut').onclick = () => {
  localStorage.setItem('tank_arena_tut_done', '1');
  startMatch('battle');
};

// 难度切换
document.querySelectorAll('#diffGrid .diff-pill').forEach((btn) => {
  btn.onclick = () => {
    difficulty = btn.dataset.diff;
    document.querySelectorAll('#diffGrid .diff-pill').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  };
});

function startDemoBg() {
  const slots = DEFAULT_SLOTS.map((s) => ({
    ...s,
    name: s.id === 0 ? '绝境 RL' : '宗师 FSM-' + s.id,
    controller: 'ai',
    difficulty: s.id === 0 ? 'neural' : 'master',
  }));
  initMatch(slots, 99);
}

function initMatch(slots, targetScore = 5) {
  engine = new TankArenaEngine({ seed: (Date.now() ^ 0x5a5a1357) >>> 0, slots, targetScore });
  ais.clear();
  for (const s of slots) {
    if (s.controller === 'ai') ais.set(s.id, new TacticalAIController(s.id, s.difficulty));
  }
}

function openLobby() {
  mode = 'lobby';
  tutorial = null;
  tutBanner.style.display = 'none';
  roundToast.style.display = 'none';
  resultOverlay.style.display = 'none';
  lobbyOverlay.style.display = 'flex';
  const tutDone = localStorage.getItem('tank_arena_tut_done') === '1';
  if (tutDone) {
    btnStartPrimary.textContent = '开始 4 坦克 AI 混战';
    btnStartSecondary.textContent = '重温新手操作与反弹教学';
    btnStartPrimary.onclick = () => startMatch('battle');
    btnStartSecondary.onclick = startTutorial;
  } else {
    btnStartPrimary.textContent = '开始新手教学（首次推荐）';
    btnStartSecondary.textContent = '直接进入 4 坦克 AI 混战';
    btnStartPrimary.onclick = startTutorial;
    btnStartSecondary.onclick = () => startMatch('battle');
  }
  startDemoBg();
  syncButtons();
}

function startTutorial() {
  mode = 'tutorial';
  tutorial = new TutorialManager();
  engine = tutorial.engine;
  ais.clear();
  lobbyOverlay.style.display = 'none';
  resultOverlay.style.display = 'none';
  tutBanner.style.display = 'flex';
  syncButtons();
}

function startMatch(m, customSlots = null) {
  mode = m;
  tutorial = null;
  lobbyOverlay.style.display = 'none';
  resultOverlay.style.display = 'none';
  tutBanner.style.display = 'none';
  const slots = customSlots || DEFAULT_SLOTS.map((s) => ({
    ...s,
    name: m === 'spectate' && s.id === 0 ? DIFF_NAMES[difficulty] + '-1' : (s.id === 0 ? '你 (红鹰)' : DIFF_NAMES[difficulty] + '-' + s.id),
    controller: m === 'battle' && s.id === 0 ? 'human' : 'ai',
    difficulty,
  }));
  initMatch(slots, 5);
  syncButtons();
}

document.getElementById('btnWatchRl').onclick = () => {
  const slots = DEFAULT_SLOTS.map((s) => ({
    ...s,
    name: s.id === 0 ? '绝境 RL' : '宗师 FSM-' + s.id,
    controller: 'ai',
    difficulty: s.id === 0 ? 'neural' : 'master',
  }));
  startMatch('spectate', slots);
};
document.getElementById('btnWatchAll').onclick = () => startMatch('spectate');
document.getElementById('btnRematch').onclick = () => startMatch(mode === 'spectate' ? 'spectate' : 'battle');
document.getElementById('btnBackLobby').onclick = openLobby;

function readPlayerInput(tankAngle) {
  let move = 0, turn = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) move += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) move -= 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) turn -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) turn += 1;
  let fire = fireQueued || touchFireHeld || keys.has('Space') || keys.has('KeyJ');
  fireQueued = false;

  if (move === 0 && turn === 0 && showTouch) {
    if (touchLayout === 'split') {
      move = splitMoveVal;
      turn = splitTurnVal;
    } else {
      const mag = Math.hypot(stickX, stickY);
      if (mag >= 0.16) {
        const targetAng = Math.atan2(stickY, stickX);
        const diff = normalizeAngle(targetAng - tankAngle);
        turn = Math.abs(diff) < 0.08 ? 0 : Math.max(-1, Math.min(1, diff * 2.4));
        if (Math.abs(diff) < 1.1) move = Math.min(1, mag * 1.15) * Math.max(0.25, Math.cos(diff));
        else if (Math.abs(diff) > 2.35 && mag < 0.72) move = -0.7;
      }
    }
  }
  return { move, turn, fire };
}

function showResultModal(eng) {
  resultOverlay.style.display = 'flex';
  touchLayer.classList.remove('visible');
  const winners = eng.matchWinnerIds.map((id) => eng.tanks.find((t) => t.id === id)?.name || ('P' + (id + 1))).join(' & ');
  const playerWon = mode === 'battle' && eng.matchWinnerIds.includes(0);
  const titleEl = document.getElementById('resultTitle');
  titleEl.textContent = playerWon ? '荣耀登顶 · 你战胜了强敌！' : ('本场冠军：' + winners);
  titleEl.style.color = playerWon ? 'var(--green)' : 'var(--red)';
  document.getElementById('resultSub').textContent = \`共进行 \${eng.roundIndex} 局 · 100% 同数值公平对决\`;
  const sorted = [...eng.tanks].sort((a, b) => (eng.scores[b.id] || 0) - (eng.scores[a.id] || 0));
  document.getElementById('resultRows').innerHTML = sorted.map((t, idx) => {
    const sc = eng.scores[t.id] || 0;
    return \`<div class="score-row"><div><b>#\${idx + 1}</b> <span class="swatch" style="background:\${t.hex};margin-left:6px"></span><b>\${t.name}</b></div><div><b>\${sc} 分</b> <span style="color:var(--muted);font-size:12px">(击毁 \${t.kills} / 阵亡 \${t.deaths})</span></div></div>\`;
  }).join('');
}

function fitCanvas(m) {
  if (cv.width !== m.width || cv.height !== m.height) {
    cv.width = m.width;
    cv.height = m.height;
  }
  const rect = stageWrap.getBoundingClientRect();
  const reserveH = (mode === 'tutorial' ? 78 : 0) + (window.innerWidth <= 900 ? 124 : 8);
  const availW = Math.max(240, rect.width - 4);
  const availH = Math.max(180, rect.height - reserveH);
  const scale = Math.min(availW / m.width, availH / m.height);
  cv.style.width = Math.floor(m.width * scale) + 'px';
  cv.style.height = Math.floor(m.height * scale) + 'px';
}

function draw(eng, prompt) {
  const m = eng.maze;
  fitCanvas(m);
  ctx.clearRect(0, 0, m.width, m.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, m.width, m.height);

  // 淡网格
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = 1; c < m.cols; c++) { ctx.moveTo(c * m.cellSize, 0); ctx.lineTo(c * m.cellSize, m.height); }
  for (let r = 1; r < m.rows; r++) { ctx.moveTo(0, r * m.cellSize); ctx.lineTo(m.width, r * m.cellSize); }
  ctx.stroke();

  // 焦痕
  for (const sc of eng.scorches) {
    ctx.fillStyle = \`rgba(30,41,59,\${sc.alpha})\`;
    ctx.beginPath(); ctx.arc(sc.x, sc.y, sc.radius, 0, Math.PI * 2); ctx.fill();
  }

  // 教学引导线与目标圈
  if (prompt?.guideLine) {
    ctx.save(); ctx.setLineDash([9, 6]); ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(prompt.guideLine[0].x, prompt.guideLine[0].y);
    for (let i = 1; i < prompt.guideLine.length; i++) ctx.lineTo(prompt.guideLine[i].x, prompt.guideLine[i].y);
    ctx.stroke(); ctx.restore();
  }
  for (const wp of eng.waypoints) {
    const r = wp.radius + Math.sin(pulse * 5) * 3;
    ctx.fillStyle = wp.reached ? 'rgba(16,185,129,.25)' : 'rgba(16,185,129,.12)';
    ctx.strokeStyle = '#059669'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(wp.x, wp.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  for (const dm of eng.dummies) {
    if (!dm.alive) continue;
    ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.arc(dm.x, dm.y, dm.radius, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(dm.x, dm.y, dm.radius * 0.62, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(dm.x, dm.y, dm.radius * 0.28, 0, Math.PI * 2); ctx.fill();
  }

  // AI 弹道透视
  if (showDebug) {
    for (const t of eng.tanks) {
      if (!t.alive || !t.aiAimPath || t.aiAimPath.length < 2) continue;
      ctx.save(); ctx.setLineDash([6, 5]); ctx.strokeStyle = t.hex; ctx.globalAlpha = 0.55; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(t.aiAimPath[0].x, t.aiAimPath[0].y);
      for (let i = 1; i < t.aiAimPath.length; i++) ctx.lineTo(t.aiAimPath[i].x, t.aiAimPath[i].y);
      ctx.stroke(); ctx.restore();
    }
  }

  // 锐利黑墙
  ctx.strokeStyle = '#1e293b'; ctx.lineWidth = m.wallHalfThick * 2; ctx.lineCap = 'round';
  ctx.beginPath();
  for (const w of m.walls) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
  ctx.stroke();

  // 子弹与尾迹
  for (const b of eng.bullets) {
    if (!b.alive) continue;
    if (b.trail.length >= 2) {
      ctx.strokeStyle = 'rgba(100,116,139,.42)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(b.trail[0].x, b.trail[0].y);
      for (let i = 1; i < b.trail.length; i++) ctx.lineTo(b.trail[i].x, b.trail[i].y);
      ctx.stroke();
    }
    ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.arc(b.x, b.y, TANK_STATS.bulletRadius, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.beginPath(); ctx.arc(b.x - 1, b.y - 1, 1.2, 0, Math.PI * 2); ctx.fill();
  }

  // 坦克
  for (const t of eng.tanks) {
    if (!t.alive) continue;
    if (t.controller === 'human') {
      ctx.strokeStyle = 'rgba(220,38,38,.42)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(t.x, t.y, TANK_STATS.radius + 6.5 + Math.sin(pulse * 5.5) * 1.5, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.save(); ctx.translate(t.x, t.y); ctx.rotate(t.angle);
    ctx.fillStyle = 'rgba(15,23,42,.14)'; ctx.beginPath(); ctx.arc(2, 2.5, TANK_STATS.radius + 1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-14, -12, 28, 4.5); ctx.fillRect(-14, 7.5, 28, 4.5);
    ctx.fillStyle = t.hex; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.4;
    ctx.fillRect(-12, -9, 24, 18); ctx.strokeRect(-12, -9, 24, 18);
    ctx.fillStyle = '#1e293b';
    const r = t.recoil * 3.5;
    ctx.fillRect(4 - r, -2.7, TANK_STATS.barrelLength - 4, 5.4);
    ctx.fillStyle = t.hex; ctx.beginPath(); ctx.arc(0, 0, 6.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // 粒子
  for (const p of eng.particles) {
    const f = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = \`rgba(\${p.color[0]},\${p.color[1]},\${p.color[2]},\${f})\`;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.kind === 'ring' ? p.size : p.size * f, 0, Math.PI * 2);
    if (p.kind === 'ring') { ctx.lineWidth = 2.6 * f; ctx.stroke(); } else ctx.fill();
  }
}

function handleEvents(eng) {
  const evs = eng.drainEvents();
  if (mode === 'lobby') return;
  for (const ev of evs) {
    if (ev.type === 'fire') AudioService.inst.playFire();
    else if (ev.type === 'bounce') AudioService.inst.playBounce();
    else if (ev.type === 'kill' || ev.type === 'dummy_hit') AudioService.inst.playExplosion();
    else if (ev.type === 'waypoint' || ev.type === 'round_end' || ev.type === 'match_end') AudioService.inst.playChime();
  }
}

let lastT = performance.now();
let acc = 0;
function loop(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  pulse += dt;
  acc += dt;

  let steps = 0;
  while (acc >= ARENA_DEFAULTS.fixedDt && steps < 4) {
    acc -= ARENA_DEFAULTS.fixedDt;
    steps++;
    if (mode === 'tutorial' && tutorial) {
      const p0 = tutorial.engine.tanks[0];
      const res = tutorial.step(ARENA_DEFAULTS.fixedDt, p0 ? readPlayerInput(p0.angle) : { move: 0, turn: 0, fire: false });
      engine = tutorial.engine;
      handleEvents(engine);
      if (res.finishedAll) {
        localStorage.setItem('tank_arena_tut_done', '1');
        AudioService.inst.playChime();
        startMatch('battle');
      }
    } else if (engine) {
      const wasOver = engine.roundPhase === 'match_over';
      const inputs = {};
      for (const t of engine.tanks) {
        if (!t.alive) continue;
        inputs[t.id] = t.controller === 'human'
          ? readPlayerInput(t.angle)
          : (ais.get(t.id)?.computeInput(engine) || { move: 0, turn: 0, fire: false });
      }
      engine.step(ARENA_DEFAULTS.fixedDt, inputs);
      handleEvents(engine);
      if (!wasOver && engine.roundPhase === 'match_over' && mode !== 'lobby') {
        showResultModal(engine);
      }
    }
  }

  const active = mode === 'tutorial' ? tutorial?.engine : engine;
  if (active) {
    const prompt = mode === 'tutorial' ? tutorial?.getPrompt() : null;
    draw(active, prompt);
    const s = active.roundTime;
    timerEl.textContent = \`\${Math.floor(s / 60)}:\${(s % 60).toFixed(1).padStart(4, '0')}\`;

    if (prompt) {
      tutTitle.textContent = prompt.completed ? prompt.title + ' ✔ 完成！' : prompt.title;
      const splitHints = {
        move: '左手按住/上下滑动【前进/倒车】，右手按【左转/右转】微调方向，开进绿色光圈！',
        shoot: '右手【左转/右转】精准对准右侧标靶，点击右上【开火】摧毁它！',
        ricochet: '右手微调角度沿金色虚线朝上墙斜射，用墙壁反弹击毁墙后标靶（小心自己子弹反弹也会伤自己！）',
        spar: '左手控制进退躲弹，右手旋转精准锁敌并开火，击败训练 AI 即可开战！',
      };
      tutHint.textContent = showTouch ? (touchLayout === 'split' ? (splitHints[prompt.stage] || prompt.hintTouch) : prompt.hintTouch) : prompt.hintDesktop;
      statusLine.textContent = \`新手训练营 · 步骤 \${prompt.stepIndex}/\${prompt.totalSteps}\`;
      roundToast.style.display = 'none';
    } else {
      statusLine.textContent = mode === 'spectate'
        ? \`巅峰观战 · 第 \${active.roundIndex} 局 · 目标 \${active.targetScore} 分\`
        : \`第 \${active.roundIndex} 局 · 目标 \${active.targetScore} 分 · 100% 同数值\`;
      if (active.roundPhase === 'round_over' && mode !== 'lobby') {
        roundToast.style.display = 'block';
        if (active.lastRoundDraw) {
          roundToast.textContent = '同归于尽 · 平局各 +0.5 分';
        } else {
          const wt = active.tanks.find((t) => t.id === active.lastRoundWinnerIds[0]);
          roundToast.textContent = \`\${wt ? wt.name : '胜者'} 拿下本局！(+1 分)\`;
        }
      } else {
        roundToast.style.display = 'none';
      }
    }

    scoreRows.innerHTML = active.tanks.map((t) => {
      const sc = active.scores[t.id] || 0;
      const st = !t.alive ? 'KO' : (showDebug && t.aiState ? t.aiState.slice(0, 5) : (t.controller === 'human' ? 'YOU' : 'AI'));
      const cls = !t.alive ? 'ko' : (t.controller === 'human' ? 'you' : '');
      return \`<div class="score-row"><div><span class="swatch" style="background:\${t.hex};opacity:\${t.alive ? 1 : 0.28}"></span><b>\${t.name}</b></div><div><span class="badge \${cls}">\${st}</span> <b style="margin-left:4px">\${sc}</b></div></div>\`;
    }).join('');
  }
  requestAnimationFrame(loop);
}

openLobby();
requestAnimationFrame(loop);
</script>
</body>
</html>
`;

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT_DIR, 'js'), { recursive: true });

let totalBytes = 0;
for (const rel of SOURCE_FILES) {
    const js = transpileFile(rel);
    const dst = path.join(OUT_DIR, 'js', rel.replace(/\.ts$/, '.js'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, js, 'utf8');
    totalBytes += Buffer.byteLength(js, 'utf8');
}

fs.writeFileSync(path.join(OUT_DIR, 'index.html'), INDEX_HTML, 'utf8');
fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '', 'utf8');
totalBytes += Buffer.byteLength(INDEX_HTML, 'utf8');

console.log(`✔ 静态 Web 试玩版编译完成 → ${OUT_DIR}`);
console.log(`  文件数：${SOURCE_FILES.length + 1} | 总大小：${(totalBytes / 1024).toFixed(1)} KB（纯静态零依赖，支持电脑键鼠与手机触屏）`);
