#!/usr/bin/env node
/**
 * 坦克对战 · 零依赖静态 Web 发布构建脚本（供 GitHub Pages / 任意静态托管直接分发试玩）
 *
 * 直接调用 Cocos Creator 内置 TypeScript 5.8 编译器，将真实游戏核心源码
 * （assets/scripts/GameTypes.ts + game/*.ts + core/AudioService.ts）编译为纯净浏览器 ESM，
 * 并生成强制横屏自适应、支持可拖拽自定义按键布局编辑器与玩家属性强化设置的完整可玩版本输出至 ../docs/。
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
<meta name="screen-orientation" content="landscape" />
<meta name="x5-orientation" content="landscape" />
<title>TANK ARENA · 坦克对战（横屏迷宫弹射对决）</title>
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
    --cyan: #0284c7;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: var(--bg); color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
    overflow: hidden; user-select: none; -webkit-user-select: none; touch-action: none;
  }

  /* 强制横屏容器：竖屏时自动顺时针旋转 90° 并映射坐标，保证随时随地横屏操作 */
  #viewportRoot {
    position: fixed; left: 0; top: 0;
    transform-origin: top left;
    overflow: hidden;
    background: var(--bg);
  }

  .app {
    width: 100%; height: 100%;
    display: flex; flex-direction: column; align-items: stretch; justify-content: flex-start;
    padding: 6px 10px 6px 10px;
    gap: 6px;
  }
  .topbar {
    width: 100%;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    flex-shrink: 0; min-height: 32px;
  }
  .brand { font-weight: 900; font-size: 16px; letter-spacing: 0.4px; white-space: nowrap; }
  .status {
    font-weight: 700; font-size: 12px; color: var(--sub); text-align: center;
    flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .top-right { display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; }
  .timer { font-weight: 800; font-variant-numeric: tabular-nums; font-size: 14px; min-width: 48px; text-align: right; }
  .icon-btn {
    border: 1.5px solid var(--border); background: var(--card); color: var(--ink);
    border-radius: 7px; padding: 4px 8px; font-size: 11px; font-weight: 800; cursor: pointer;
    white-space: nowrap;
  }
  .icon-btn.active { background: var(--ink); color: #fff; border-color: var(--ink); }
  .icon-btn.buff-on { background: #fffbeb; color: #b45309; border-color: #f59e0b; }

  .main {
    width: 100%; flex: 1; min-height: 0;
    display: flex; flex-direction: row; gap: 10px; align-items: stretch; justify-content: center;
  }
  .stage-wrap {
    position: relative; flex: 1; min-width: 0; height: 100%;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
  }
  canvas#cv {
    background: #fff; border: 2px solid #1e293b; border-radius: 6px;
    box-shadow: 0 6px 20px rgba(15,23,42,.08);
    display: block;
  }
  .side {
    width: 186px; flex-shrink: 0;
    display: flex; flex-direction: column; gap: 8px; max-height: 100%; overflow-y: auto;
  }
  .card {
    background: var(--card); border: 1.5px solid var(--border); border-radius: 10px;
    padding: 8px 10px; box-shadow: 0 2px 8px rgba(15,23,42,.04);
  }
  .card-title {
    font-size: 12px; font-weight: 800; margin: 0 0 6px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .score-row {
    display: flex; align-items: center; justify-content: space-between; gap: 4px;
    padding: 4px 0; border-bottom: 1px solid #f1f5f9; font-size: 12px;
  }
  .score-row:last-child { border-bottom: none; }
  .score-name { display: flex; align-items: center; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .swatch { width: 11px; height: 11px; border-radius: 3px; display: inline-block; margin-right: 5px; flex-shrink: 0; }
  .badge { font-size: 9px; padding: 1.5px 5px; border-radius: 4px; background: #f1f5f9; color: #334155; font-weight: 800; }
  .badge.you { background: #fee2e2; color: #b91c1c; }
  .badge.ko { background: #f1f5f9; color: #94a3b8; }
  .badge.hp { background: #e0f2fe; color: #0369a1; margin-right: 2px; }

  /* 矮横屏手机（如 iPhone 横屏 375~430px 高）进一步收紧侧栏，给战局画布最大面积 */
  #viewportRoot.compact-h .app { padding: 4px 8px; gap: 4px; }
  #viewportRoot.compact-h .topbar { min-height: 28px; }
  #viewportRoot.compact-h .brand { font-size: 14px; }
  #viewportRoot.compact-h .status { font-size: 11px; }
  #viewportRoot.compact-h .icon-btn { padding: 3px 6px; font-size: 10.5px; }
  #viewportRoot.compact-h .side { width: 142px; }
  #viewportRoot.compact-h .side .desktop-only { display: none; }
  #viewportRoot.compact-h .card { padding: 6px 7px; }
  #viewportRoot.compact-h .score-row { font-size: 11px; padding: 3px 0; }

  .btn {
    width: 100%; padding: 8px 10px; border-radius: 9px;
    border: 1.5px solid var(--border); background: #fff; color: var(--ink);
    font-weight: 800; font-size: 13px; cursor: pointer; transition: transform .06s;
  }
  .btn:active { transform: scale(0.97); }
  .btn.primary { background: var(--red); color: #fff; border-color: var(--red); }
  .btn.dark { background: var(--ink); color: #fff; border-color: var(--ink); }
  .btn.accent { background: #fffbeb; color: #b45309; border-color: #f59e0b; }
  .btn.blue { background: #eff6ff; color: #1d4ed8; border-color: #60a5fa; }
  .btn + .btn { margin-top: 6px; }

  /* 教学底部浮条 */
  .tut-banner {
    width: 100%; max-width: 820px;
    background: #fffbeb; border: 1.5px solid var(--amber); border-radius: 9px;
    padding: 5px 10px; display: none; align-items: center; justify-content: space-between; gap: 8px;
    flex-shrink: 0;
  }
  .tut-title { font-weight: 800; color: #b45309; font-size: 12.5px; }
  .tut-hint { font-size: 11px; color: var(--ink); margin-top: 1px; line-height: 1.3; }

  /* 居中回合横幅 */
  .round-toast {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
    background: rgba(15, 23, 42, 0.92); color: #fff; border: 2px solid #fff;
    padding: 10px 22px; border-radius: 12px; font-weight: 900; font-size: 16px;
    pointer-events: none; display: none; text-align: center; box-shadow: 0 12px 30px rgba(0,0,0,.22);
    z-index: 20;
  }

  /* 全屏大厅 / 强化 / 结算弹窗（适配横屏双列排版，不需长滚动） */
  .overlay {
    position: absolute; inset: 0; background: rgba(244, 246, 249, 0.86);
    backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px);
    display: flex; align-items: center; justify-content: center;
    padding: 10px; z-index: 40;
  }
  .modal {
    width: 100%; max-width: 680px; max-height: 96%; overflow-y: auto;
    background: #fff; border: 2px solid var(--ink); border-radius: 14px;
    padding: 14px 16px; box-shadow: 0 18px 46px rgba(15, 23, 42, .16);
    text-align: center;
  }
  .modal.narrow { max-width: 500px; }
  .modal h1 { margin: 0; font-size: 22px; font-weight: 900; letter-spacing: 0.5px; }
  .modal .tagline { font-size: 12px; color: var(--sub); font-weight: 600; margin: 3px 0 8px; }
  .lobby-grid {
    display: grid; grid-template-columns: 1.12fr 0.88fr; gap: 12px; align-items: start;
    text-align: left;
  }
  .sec-label { font-size: 11px; font-weight: 800; color: var(--sub); margin: 0 0 5px; }
  .diff-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; margin-bottom: 10px; }
  .diff-pill {
    padding: 7px 3px; border-radius: 8px; border: 1.5px solid var(--border);
    background: #f8fafc; color: var(--ink); font-weight: 800; font-size: 11px; cursor: pointer;
  }
  .diff-pill.active { background: var(--ink); color: #fff; border-color: var(--ink); }
  .diff-pill.active.rl { background: var(--red); border-color: var(--red); }

  .ctrl-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 10px; }
  .ctrl-pill {
    padding: 7px 6px; border-radius: 8px; border: 1.5px solid var(--border);
    background: #f8fafc; color: var(--ink); font-weight: 800; font-size: 11.5px; cursor: pointer;
    line-height: 1.3; text-align: center;
  }
  .ctrl-pill small { display: block; font-size: 9.5px; font-weight: 600; color: var(--muted); }
  .ctrl-pill.active { background: var(--ink); color: #fff; border-color: var(--ink); }
  .ctrl-pill.active small { color: #cbd5e1; }

  .btn-row { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px; }
  .btn-row .btn + .btn { margin-top: 0; }
  .foot-tip { margin-top: 8px; font-size: 10.5px; color: var(--muted); line-height: 1.4; text-align: center; }

  /* 玩家属性强化弹窗 */
  .preset-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 10px; }
  .preset-btn {
    padding: 7px 4px; border-radius: 8px; border: 1.5px solid var(--border);
    background: #f8fafc; color: var(--ink); font-weight: 800; font-size: 11.5px; cursor: pointer;
  }
  .preset-btn small { display: block; font-size: 9.5px; color: var(--sub); font-weight: 600; }
  .preset-btn.active { background: #fffbeb; border-color: #f59e0b; color: #b45309; }
  .buff-grid {
    display: grid; grid-template-columns: 1fr 1fr; gap: 8px 14px; text-align: left;
    margin-bottom: 10px;
  }
  .buff-item {
    background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 9px; padding: 7px 10px;
  }
  .buff-head { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 800; margin-bottom: 4px; }
  .buff-val { color: var(--red); font-variant-numeric: tabular-nums; }
  .buff-item input[type=range] { width: 100%; accent-color: var(--red); margin: 0; cursor: pointer; }

  /* 移动端触屏控制层（支持自由拖拽定位 + 缩放 + 透明度 + 镜像） */
  .touch-layer {
    position: absolute; inset: 0; pointer-events: none; z-index: 30; display: none;
  }
  .touch-layer.visible { display: block; }
  .layout-group { position: absolute; inset: 0; pointer-events: none; display: none; }
  .layout-group.active { display: block; }

  /* 所有可自定义定位的控件均以中心点 (left%, top%) 定位 */
  .ctrl-item {
    position: absolute;
    transform-origin: center center;
    pointer-events: auto;
    touch-action: none;
  }
  .touch-layer.editing .ctrl-item {
    outline: 2.5px dashed var(--blue);
    outline-offset: 4px;
    border-radius: 18px;
    background: rgba(37, 99, 235, 0.08);
    cursor: grab;
  }
  .touch-layer.editing .ctrl-item::after {
    content: "按住拖动";
    position: absolute; top: -20px; left: 50%; transform: translateX(-50%);
    background: var(--blue); color: #fff; font-size: 10px; font-weight: 800;
    padding: 1px 6px; border-radius: 5px; white-space: nowrap; pointer-events: none;
  }
  .touch-layer.editing .ctrl-item.dragging {
    outline-color: var(--red);
    background: rgba(220, 38, 38, 0.14);
    cursor: grabbing;
  }

  /* 布局 1：虚拟摇杆 */
  .joy-zone {
    width: 144px; height: 144px;
    display: flex; align-items: center; justify-content: center;
  }
  .joy-base {
    width: 118px; height: 118px; border-radius: 50%;
    background: rgba(15, 23, 42, 0.09); border: 2.5px solid rgba(30, 41, 59, 0.36);
    position: relative;
  }
  .joy-knob {
    width: 48px; height: 48px; border-radius: 50%;
    background: rgba(15, 23, 42, 0.74); border: 2.5px solid rgba(255, 255, 255, 0.92);
    position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
    box-shadow: 0 4px 12px rgba(0,0,0,.18);
  }
  .fire-btn {
    width: 88px; height: 88px; border-radius: 50%;
    background: rgba(220, 38, 38, 0.9); border: 3px solid rgba(255,255,255,0.94);
    color: #fff; font-weight: 900; font-size: 18px; letter-spacing: 1px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    box-shadow: 0 6px 18px rgba(220, 38, 38, .35);
  }
  .fire-btn small { font-size: 9.5px; opacity: 0.9; letter-spacing: 0.5px; }
  .fire-btn.pressed { filter: brightness(0.86); }

  /* 布局 2：左手前进/倒车 + 右手独立旋转 + 独立开火键 */
  .split-move-pad {
    width: 86px; height: 162px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .split-turn-pad {
    width: 174px; height: 74px;
    display: flex; gap: 8px;
  }
  .split-fire-btn {
    width: 82px; height: 82px; font-size: 17px;
  }
  .pad-key {
    flex: 1; border-radius: 14px;
    background: rgba(255, 255, 255, 0.88); border: 2px solid rgba(30, 41, 59, 0.44);
    color: var(--ink); font-weight: 900; font-size: 13.5px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    box-shadow: 0 4px 10px rgba(15, 23, 42, 0.12); pointer-events: none;
    transition: background .06s, transform .06s;
  }
  .pad-key small { font-size: 9.5px; color: var(--sub); font-weight: 700; margin-top: 1px; }
  .pad-key.active-fwd { background: rgba(22, 163, 74, 0.28); border-color: #16a34a; transform: scale(0.96); }
  .pad-key.active-rev { background: rgba(217, 119, 6, 0.28); border-color: #d97706; transform: scale(0.96); }
  .pad-key.active-turn { background: rgba(37, 99, 235, 0.26); border-color: #2563eb; transform: scale(0.96); }

  /* 实时拖拽布局编辑器顶部浮条 */
  .layout-editor-bar {
    position: absolute; top: 8px; left: 50%; transform: translateX(-50%);
    background: rgba(15, 23, 42, 0.94); color: #fff;
    border: 2px solid #60a5fa; border-radius: 12px;
    padding: 8px 12px; z-index: 50; display: none;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    width: min(94%, 640px);
  }
  .layout-editor-bar.open { display: block; }
  .ed-row {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  }
  .ed-row + .ed-row { margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.14); }
  .ed-title { font-weight: 900; font-size: 12.5px; color: #93c5fd; }
  .ed-slider { display: flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; }
  .ed-slider input[type=range] { width: 88px; accent-color: #60a5fa; }
  .ed-btn {
    border: 1.5px solid rgba(255,255,255,0.28); background: rgba(255,255,255,0.1);
    color: #fff; border-radius: 7px; padding: 4px 9px; font-size: 11px; font-weight: 800; cursor: pointer;
  }
  .ed-btn.active { background: #2563eb; border-color: #60a5fa; }
  .ed-btn.save { background: #16a34a; border-color: #4ade80; }
</style>
</head>
<body>
<div id="viewportRoot">
  <div class="app">
    <div class="topbar">
      <div class="brand">TANK ARENA</div>
      <div class="status" id="statusLine">横屏迷宫弹射对决 · 100% 同数值公平竞技</div>
      <div class="top-right">
        <div class="timer" id="timer">0:00.0</div>
        <button class="icon-btn" id="btnBuff">强化</button>
        <button class="icon-btn" id="btnLayout">布局</button>
        <button class="icon-btn" id="btnTouch">触控</button>
        <button class="icon-btn" id="btnDebug">透视</button>
        <button class="icon-btn" id="btnSound">音:开</button>
        <button class="icon-btn" id="btnFull">全屏</button>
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
          <button class="icon-btn active" id="btnSkipTut" style="white-space:nowrap;padding:6px 10px">跳过教学</button>
        </div>
      </div>

      <div class="side">
        <div class="card">
          <div class="card-title"><span>SCORE</span><span style="color:var(--muted);font-size:10px">胜+1 平+0.5</span></div>
          <div id="scoreRows"></div>
        </div>
        <div class="card desktop-only">
          <div class="card-title">操作说明</div>
          <div style="font-size:11px;color:var(--sub);line-height:1.55">
            <b>W/S</b> 或 <b>↑/↓</b>：前进 / 倒车<br/>
            <b>A/D</b> 或 <b>←/→</b>：左转 / 右转<br/>
            <b>空格 / J</b>：开火（可反弹）<br/>
            <b>V</b>：开关 AI 弹道透视<br/>
            <span style="color:var(--red);font-weight:700">自己反弹的子弹也会伤自己！</span>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- 触屏控制层（支持拖拽自定义布局） -->
  <div class="touch-layer" id="touchLayer">
    <!-- 布局 1：单摇杆 + 开火 -->
    <div class="layout-group active" id="joyGroup">
      <div class="ctrl-item joy-zone" id="joyZone" data-key="joyZone">
        <div class="joy-base" id="joyBase"><div class="joy-knob" id="joyKnob"></div></div>
      </div>
      <div class="ctrl-item fire-btn" id="fireBtn" data-key="fireBtn">开火<small>FIRE</small></div>
    </div>
    <!-- 布局 2：左手前进/倒车 + 右手独立左转/右转 + 独立开火键 -->
    <div class="layout-group" id="splitGroup">
      <div class="ctrl-item split-move-pad" id="splitMovePad" data-key="splitMovePad">
        <div class="pad-key" id="keyFwd">▲ 前进<small>上下滑</small></div>
        <div class="pad-key" id="keyRev">▼ 倒车<small>REV</small></div>
      </div>
      <div class="ctrl-item fire-btn split-fire-btn" id="splitFireBtn" data-key="splitFireBtn">开火<small>FIRE</small></div>
      <div class="ctrl-item split-turn-pad" id="splitTurnPad" data-key="splitTurnPad">
        <div class="pad-key" id="keyLeft">↺ 左转<small>左右滑</small></div>
        <div class="pad-key" id="keyRight">右转 ↻<small>瞄准</small></div>
      </div>
    </div>
  </div>

  <!-- 可视化按键布局编辑器工具条 -->
  <div class="layout-editor-bar" id="layoutEditorBar">
    <div class="ed-row">
      <span class="ed-title">自定义横屏按键布局 · 直接按住下方任意按键拖动到趁手位置</span>
      <div style="display:flex;gap:5px">
        <button class="ed-btn" id="edModeJoy">单摇杆</button>
        <button class="ed-btn" id="edModeSplit">左移+右转射</button>
      </div>
    </div>
    <div class="ed-row">
      <label class="ed-slider">大小 <input type="range" id="edScale" min="75" max="140" step="5" value="100" /><span id="edScaleVal">100%</span></label>
      <label class="ed-slider">透明 <input type="range" id="edOpacity" min="40" max="100" step="5" value="90" /><span id="edOpacityVal">90%</span></label>
      <div style="display:flex;gap:5px">
        <button class="ed-btn" id="edMirror">左右镜像</button>
        <button class="ed-btn" id="edReset">恢复默认</button>
        <button class="ed-btn save" id="edSave">保存完成</button>
      </div>
    </div>
  </div>

  <!-- 大厅弹窗 -->
  <div class="overlay" id="lobbyOverlay">
    <div class="modal">
      <h1>TANK ARENA · 横屏坦克对战</h1>
      <div class="tagline">2D 极简迷宫弹射对决 · 支持自定义按键布局与玩家属性强化</div>

      <div class="lobby-grid">
        <div>
          <div class="sec-label">选择 AI 强度（AI 始终使用标准 1 血 1.0x 物理数值）</div>
          <div class="diff-grid" id="diffGrid">
            <button class="diff-pill" data-diff="easy">新手 AI</button>
            <button class="diff-pill" data-diff="hard">精英 AI</button>
            <button class="diff-pill" data-diff="master">宗师 FSM</button>
            <button class="diff-pill active rl" data-diff="neural">绝境 RL</button>
          </div>

          <div class="sec-label">手机触屏操控模式</div>
          <div class="ctrl-grid" id="ctrlGrid">
            <button class="ctrl-pill active" data-layout="joystick">单摇杆模式<small>左摇杆 + 右开火</small></button>
            <button class="ctrl-pill" data-layout="split">分体双操<small>左移 + 右转射</small></button>
          </div>

          <div class="btn-row">
            <button class="btn blue" id="btnLobbyLayout">自定义按键位置</button>
            <button class="btn accent" id="btnLobbyBuff">强化属性：<span id="lobbyBuffSummary">公平标准</span></button>
          </div>
        </div>

        <div>
          <button class="btn primary" id="btnStartPrimary">开始新手教学（首次推荐）</button>
          <button class="btn dark" id="btnStartSecondary">直接进入 4 坦克 AI 混战</button>
          <div class="btn-row">
            <button class="btn" id="btnWatchRl">观战 RL vs 宗师</button>
            <button class="btn" id="btnWatchAll">观战 4 AI 混战</button>
          </div>
        </div>
      </div>

      <div class="foot-tip">
        竖握手机时自动横屏显示；点击「自定义按键位置」可在实战画面上直接拖动按键大小与位置 · 绝境 RL 为 16.7 KB 实训神经网络权重
      </div>
    </div>
  </div>

  <!-- 玩家属性强化弹窗 -->
  <div class="overlay" id="buffOverlay" style="display:none">
    <div class="modal">
      <h1>玩家属性强化设置</h1>
      <div class="tagline">仅强化你自己的坦克（护甲生命、移速、转速、射速等）；AI 保持原版 1 血 1.0x 数值</div>

      <div class="preset-row" id="presetRow">
        <button class="preset-btn" data-preset="fair">公平标准<small>1血 · 1.0x全原版</small></button>
        <button class="preset-btn" data-preset="light">轻度强化<small>2血 · 1.2x移/转</small></button>
        <button class="preset-btn" data-preset="god">战神模式<small>3血 · 1.4x速 · 8发</small></button>
        <button class="preset-btn" data-preset="overlord">无双霸主<small>5血 · 1.7x速 · 10发</small></button>
      </div>

      <div class="buff-grid">
        <div class="buff-item">
          <div class="buff-head"><span>护甲生命（命中几次才死）</span><span class="buff-val" id="valMaxHp">1 血</span></div>
          <input type="range" id="rngMaxHp" min="1" max="5" step="1" value="1" />
        </div>
        <div class="buff-item">
          <div class="buff-head"><span>移动速度</span><span class="buff-val" id="valSpeed">1.0x</span></div>
          <input type="range" id="rngSpeed" min="1.0" max="1.8" step="0.1" value="1.0" />
        </div>
        <div class="buff-item">
          <div class="buff-head"><span>旋转速度（炮口转向）</span><span class="buff-val" id="valTurn">1.0x</span></div>
          <input type="range" id="rngTurn" min="1.0" max="2.0" step="0.1" value="1.0" />
        </div>
        <div class="buff-item">
          <div class="buff-head"><span>开火射速（冷却缩减）</span><span class="buff-val" id="valFireRate">1.0x</span></div>
          <input type="range" id="rngFireRate" min="1.0" max="2.0" step="0.1" value="1.0" />
        </div>
        <div class="buff-item">
          <div class="buff-head"><span>子弹飞行速度</span><span class="buff-val" id="valBulletSpd">1.0x</span></div>
          <input type="range" id="rngBulletSpd" min="1.0" max="1.6" step="0.1" value="1.0" />
        </div>
        <div class="buff-item">
          <div class="buff-head"><span>同屏最大弹容</span><span class="buff-val" id="valMaxBullets">5 发</span></div>
          <input type="range" id="rngMaxBullets" min="5" max="10" step="1" value="5" />
        </div>
      </div>

      <div class="btn-row">
        <button class="btn" id="btnBuffReset">恢复 100% 公平默认</button>
        <button class="btn primary" id="btnBuffDone">保存并应用</button>
      </div>
    </div>
  </div>

  <!-- 整场结算弹窗 -->
  <div class="overlay" id="resultOverlay" style="display:none">
    <div class="modal narrow">
      <h1 id="resultTitle" style="font-size:22px">本场结束</h1>
      <div class="tagline" id="resultSub"></div>
      <div id="resultRows" style="margin:10px 0;text-align:left"></div>
      <div class="btn-row">
        <button class="btn primary" id="btnRematch">再来一场</button>
        <button class="btn" id="btnBackLobby">返回大厅</button>
      </div>
    </div>
  </div>
</div>

<script type="module">
import { ARENA_DEFAULTS, DEFAULT_SLOTS, DEFAULT_TANK_BUFF, TANK_STATS } from './js/GameTypes.js';
import { AudioService } from './js/core/AudioService.js';
import { normalizeAngle } from './js/game/Ballistics.js';
import { TankArenaEngine } from './js/game/TankArenaEngine.js';
import { TacticalAIController } from './js/game/TacticalAI.js';
import { TutorialManager } from './js/game/TutorialManager.js';

const viewportRoot = document.getElementById('viewportRoot');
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
const buffOverlay = document.getElementById('buffOverlay');
const resultOverlay = document.getElementById('resultOverlay');
const touchLayer = document.getElementById('touchLayer');
const layoutEditorBar = document.getElementById('layoutEditorBar');
const btnDebug = document.getElementById('btnDebug');
const btnTouch = document.getElementById('btnTouch');
const btnSound = document.getElementById('btnSound');
const btnBuff = document.getElementById('btnBuff');
const btnLayout = document.getElementById('btnLayout');
const btnFull = document.getElementById('btnFull');
const btnStartPrimary = document.getElementById('btnStartPrimary');
const btnStartSecondary = document.getElementById('btnStartSecondary');
const lobbyBuffSummary = document.getElementById('lobbyBuffSummary');

const DIFF_NAMES = { easy: '新手 AI', hard: '精英 AI', master: '宗师 FSM', neural: '绝境 RL' };
const isTouchCapable = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

// ==================== 1. 强制横屏容器与坐标变换 ====================
let isPortraitRotated = false;
let viewW = window.innerWidth;
let viewH = window.innerHeight;

function getRawViewportSize() {
  const vv = window.visualViewport;
  return {
    w: Math.max(240, Math.round(vv ? vv.width : window.innerWidth)),
    h: Math.max(240, Math.round(vv ? vv.height : window.innerHeight)),
  };
}

function toVisualXY(clientX, clientY) {
  if (!isPortraitRotated) return { x: clientX, y: clientY };
  const { w } = getRawViewportSize();
  return { x: clientY, y: w - clientX };
}

function getVisualElementMetrics(el) {
  const rect = el.getBoundingClientRect();
  const center = toVisualXY(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
  const vw = isPortraitRotated ? rect.height : rect.width;
  const vh = isPortraitRotated ? rect.width : rect.height;
  return { cx: center.x, cy: center.y, vw, vh };
}

function updateViewportLayout() {
  const { w, h } = getRawViewportSize();
  isPortraitRotated = h > w;
  if (isPortraitRotated) {
    viewW = h;
    viewH = w;
    viewportRoot.style.width = viewW + 'px';
    viewportRoot.style.height = viewH + 'px';
    viewportRoot.style.transform = 'rotate(90deg)';
    viewportRoot.style.left = w + 'px';
    viewportRoot.style.top = '0px';
  } else {
    viewW = w;
    viewH = h;
    viewportRoot.style.width = viewW + 'px';
    viewportRoot.style.height = viewH + 'px';
    viewportRoot.style.transform = 'none';
    viewportRoot.style.left = '0px';
    viewportRoot.style.top = '0px';
  }
  viewportRoot.classList.toggle('compact-h', viewH <= 500 || isTouchCapable);
  applyTouchLayoutStyles();
}
window.addEventListener('resize', updateViewportLayout);
window.addEventListener('orientationchange', () => setTimeout(updateViewportLayout, 80));
if (window.visualViewport) window.visualViewport.addEventListener('resize', updateViewportLayout);

btnFull.onclick = async () => {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen?.();
      await screen.orientation?.lock?.('landscape')?.catch?.(() => {});
    } else {
      await document.exitFullscreen?.();
    }
  } catch { /* iOS Safari / 微信内置浏览器不支持时自动依赖 CSS 强制横屏 */ }
  setTimeout(updateViewportLayout, 100);
};

// ==================== 2. 自定义触屏布局配置与拖拽编辑器 ====================
const LAYOUT_STORAGE_KEY = 'tank_arena_touch_layout_v2';
function cloneDefaultTouchCfg() {
  const legacy = localStorage.getItem('tank_arena_touch_layout');
  return {
    mode: legacy === 'split' ? 'split' : 'joystick',
    scale: 1.0,
    opacity: 0.9,
    pos: {
      joyZone:      { x: 0.13, y: 0.72 },
      fireBtn:      { x: 0.87, y: 0.72 },
      splitMovePad: { x: 0.10, y: 0.68 },
      splitTurnPad: { x: 0.82, y: 0.78 },
      splitFireBtn: { x: 0.88, y: 0.43 },
    },
  };
}
function loadTouchCfg() {
  const def = cloneDefaultTouchCfg();
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    return {
      mode: parsed.mode === 'split' ? 'split' : 'joystick',
      scale: Math.max(0.75, Math.min(1.4, Number(parsed.scale) || 1.0)),
      opacity: Math.max(0.4, Math.min(1.0, Number(parsed.opacity) || 0.9)),
      pos: {
        joyZone: parsed.pos?.joyZone || def.pos.joyZone,
        fireBtn: parsed.pos?.fireBtn || def.pos.fireBtn,
        splitMovePad: parsed.pos?.splitMovePad || def.pos.splitMovePad,
        splitTurnPad: parsed.pos?.splitTurnPad || def.pos.splitTurnPad,
        splitFireBtn: parsed.pos?.splitFireBtn || def.pos.splitFireBtn,
      },
    };
  } catch { return def; }
}
let touchCfg = loadTouchCfg();
function saveTouchCfg() {
  localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(touchCfg));
  localStorage.setItem('tank_arena_touch_layout', touchCfg.mode);
}

// ==================== 3. 玩家属性强化配置 ====================
const BUFF_STORAGE_KEY = 'tank_arena_player_buff_v1';
const BUFF_PRESETS = {
  fair:     { maxHp: 1, speedMul: 1.0, turnMul: 1.0, fireRateMul: 1.0, bulletSpeedMul: 1.0, maxBullets: 5 },
  light:    { maxHp: 2, speedMul: 1.2, turnMul: 1.2, fireRateMul: 1.2, bulletSpeedMul: 1.1, maxBullets: 6 },
  god:      { maxHp: 3, speedMul: 1.4, turnMul: 1.5, fireRateMul: 1.5, bulletSpeedMul: 1.3, maxBullets: 8 },
  overlord: { maxHp: 5, speedMul: 1.7, turnMul: 1.8, fireRateMul: 1.8, bulletSpeedMul: 1.5, maxBullets: 10 },
};
function loadPlayerBuff() {
  try {
    const raw = localStorage.getItem(BUFF_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TANK_BUFF };
    const p = JSON.parse(raw);
    return {
      maxHp: Math.max(1, Math.min(5, Math.round(Number(p.maxHp) || 1))),
      speedMul: Math.max(1.0, Math.min(1.8, Math.round((Number(p.speedMul) || 1) * 10) / 10)),
      turnMul: Math.max(1.0, Math.min(2.0, Math.round((Number(p.turnMul) || 1) * 10) / 10)),
      fireRateMul: Math.max(1.0, Math.min(2.0, Math.round((Number(p.fireRateMul) || 1) * 10) / 10)),
      bulletSpeedMul: Math.max(1.0, Math.min(1.6, Math.round((Number(p.bulletSpeedMul) || 1) * 10) / 10)),
      maxBullets: Math.max(5, Math.min(10, Math.round(Number(p.maxBullets) || 5))),
    };
  } catch { return { ...DEFAULT_TANK_BUFF }; }
}
let playerBuff = loadPlayerBuff();
function isBuffActive(b = playerBuff) {
  return b.maxHp > 1 || b.speedMul > 1.001 || b.turnMul > 1.001 || b.fireRateMul > 1.001 || b.bulletSpeedMul > 1.001 || b.maxBullets > 5;
}
function formatBuffSummary(b = playerBuff) {
  if (!isBuffActive(b)) return '公平标准';
  const parts = [];
  if (b.maxHp > 1) parts.push(b.maxHp + '血');
  if (b.speedMul > 1.001) parts.push(b.speedMul.toFixed(1) + 'x速');
  if (b.turnMul > 1.001) parts.push(b.turnMul.toFixed(1) + 'x转');
  if (b.fireRateMul > 1.001) parts.push(b.fireRateMul.toFixed(1) + 'x射');
  if (b.maxBullets > 5 && parts.length < 3) parts.push(b.maxBullets + '弹');
  return parts.slice(0, 3).join(' · ');
}
function savePlayerBuff() {
  localStorage.setItem(BUFF_STORAGE_KEY, JSON.stringify(playerBuff));
  if (engine && mode === 'battle') {
    engine.updateTankBuff(0, playerBuff);
  }
  syncBuffUI();
}

// ==================== 4. 游戏状态 ====================
let mode = 'lobby';
let difficulty = 'neural';
let showDebug = false;
let showTouch = isTouchCapable;
let layoutEditMode = false;
let buffModalOpen = false;
let layoutReturnToLobby = false;
let buffReturnToLobby = false;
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
  if (e.code === 'Escape') {
    if (layoutEditMode) closeLayoutEditor();
    else if (buffModalOpen) closeBuffModal();
    else if (mode !== 'lobby') openLobby();
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// ==================== 5. 触控组件绑定（横屏坐标精确换算 + 拖拽编辑） ====================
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
const draggableControls = [joyZone, fireBtn, splitMovePad, splitTurnPad, splitFireBtn];

let joyPointerId = null;
let stickX = 0, stickY = 0;
let movePointerId = null;
let turnPointerId = null;
let splitMoveVal = 0;
let splitTurnVal = 0;
let touchFireHeld = false;
const JOY_MAX = 46;

function applyTouchLayoutStyles() {
  for (const el of draggableControls) {
    const key = el.dataset.key;
    const p = touchCfg.pos[key];
    if (!p) continue;
    const px = Math.max(0.05, Math.min(0.95, p.x)) * viewW;
    const py = Math.max(0.14, Math.min(0.92, p.y)) * viewH;
    el.style.left = px + 'px';
    el.style.top = py + 'px';
    el.style.transform = \`translate(-50%, -50%) scale(\${touchCfg.scale})\`;
    el.style.opacity = String(touchCfg.opacity);
  }
}

// 拖拽编辑绑定（在 layoutEditMode=true 时接管所有控件拖动）
draggableControls.forEach((el) => {
  let dragPid = null;
  let offsetX = 0, offsetY = 0;
  el.addEventListener('pointerdown', (e) => {
    if (!layoutEditMode) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    dragPid = e.pointerId;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const pt = toVisualXY(e.clientX, e.clientY);
    const key = el.dataset.key;
    const curX = touchCfg.pos[key].x * viewW;
    const curY = touchCfg.pos[key].y * viewH;
    offsetX = curX - pt.x;
    offsetY = curY - pt.y;
  }, true);
  el.addEventListener('pointermove', (e) => {
    if (!layoutEditMode || e.pointerId !== dragPid) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const pt = toVisualXY(e.clientX, e.clientY);
    const key = el.dataset.key;
    touchCfg.pos[key] = {
      x: Math.max(0.06, Math.min(0.94, (pt.x + offsetX) / viewW)),
      y: Math.max(0.18, Math.min(0.90, (pt.y + offsetY) / viewH)),
    };
    applyTouchLayoutStyles();
  }, true);
  const stopDrag = (e) => {
    if (dragPid === null || e.pointerId !== dragPid) return;
    dragPid = null;
    el.classList.remove('dragging');
    saveTouchCfg();
  };
  el.addEventListener('pointerup', stopDrag, true);
  el.addEventListener('pointercancel', stopDrag, true);
});

// 单摇杆输入（横屏旋转与缩放精确补偿）
function updateJoyFromClient(cx, cy) {
  const m = getVisualElementMetrics(joyBase);
  const p = toVisualXY(cx, cy);
  const dx = (p.x - m.cx) / touchCfg.scale;
  const dy = (p.y - m.cy) / touchCfg.scale;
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
  if (layoutEditMode) return;
  e.preventDefault();
  joyPointerId = e.pointerId;
  joyZone.setPointerCapture(e.pointerId);
  updateJoyFromClient(e.clientX, e.clientY);
});
joyZone.addEventListener('pointermove', (e) => {
  if (layoutEditMode || e.pointerId !== joyPointerId) return;
  e.preventDefault();
  updateJoyFromClient(e.clientX, e.clientY);
});
joyZone.addEventListener('pointerup', (e) => { if (e.pointerId === joyPointerId) resetJoy(); });
joyZone.addEventListener('pointercancel', (e) => { if (e.pointerId === joyPointerId) resetJoy(); });

// 分体双操：左手前进/倒车
function updateSplitMove(cx, cy) {
  const m = getVisualElementMetrics(splitMovePad);
  const p = toVisualXY(cx, cy);
  const rel = (m.cy - p.y) / Math.max(20, m.vh * 0.42);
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
  if (layoutEditMode) return;
  e.preventDefault();
  movePointerId = e.pointerId;
  splitMovePad.setPointerCapture(e.pointerId);
  updateSplitMove(e.clientX, e.clientY);
});
splitMovePad.addEventListener('pointermove', (e) => {
  if (layoutEditMode || e.pointerId !== movePointerId) return;
  e.preventDefault();
  updateSplitMove(e.clientX, e.clientY);
});
splitMovePad.addEventListener('pointerup', (e) => { if (e.pointerId === movePointerId) resetSplitMove(); });
splitMovePad.addEventListener('pointercancel', (e) => { if (e.pointerId === movePointerId) resetSplitMove(); });

// 分体双操：右手左转/右转
function updateSplitTurn(cx, cy) {
  const m = getVisualElementMetrics(splitTurnPad);
  const p = toVisualXY(cx, cy);
  const rel = (p.x - m.cx) / Math.max(20, m.vw * 0.42);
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
  if (layoutEditMode) return;
  e.preventDefault();
  turnPointerId = e.pointerId;
  splitTurnPad.setPointerCapture(e.pointerId);
  updateSplitTurn(e.clientX, e.clientY);
});
splitTurnPad.addEventListener('pointermove', (e) => {
  if (layoutEditMode || e.pointerId !== turnPointerId) return;
  e.preventDefault();
  updateSplitTurn(e.clientX, e.clientY);
});
splitTurnPad.addEventListener('pointerup', (e) => { if (e.pointerId === turnPointerId) resetSplitTurn(); });
splitTurnPad.addEventListener('pointercancel', (e) => { if (e.pointerId === turnPointerId) resetSplitTurn(); });

// 开火按钮
function bindFireButton(el) {
  let firePid = null;
  el.addEventListener('pointerdown', (e) => {
    if (layoutEditMode) return;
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

// ==================== 6. 布局编辑器 & 强化属性弹窗逻辑 ====================
const edModeJoy = document.getElementById('edModeJoy');
const edModeSplit = document.getElementById('edModeSplit');
const edScale = document.getElementById('edScale');
const edScaleVal = document.getElementById('edScaleVal');
const edOpacity = document.getElementById('edOpacity');
const edOpacityVal = document.getElementById('edOpacityVal');

function syncEditorToolbar() {
  edModeJoy.classList.toggle('active', touchCfg.mode === 'joystick');
  edModeSplit.classList.toggle('active', touchCfg.mode === 'split');
  const scPct = Math.round(touchCfg.scale * 100);
  const opPct = Math.round(touchCfg.opacity * 100);
  edScale.value = String(scPct);
  edScaleVal.textContent = scPct + '%';
  edOpacity.value = String(opPct);
  edOpacityVal.textContent = opPct + '%';
}

function openLayoutEditor(fromLobby = false) {
  layoutReturnToLobby = fromLobby;
  layoutEditMode = true;
  showTouch = true;
  lobbyOverlay.style.display = 'none';
  buffOverlay.style.display = 'none';
  buffModalOpen = false;
  layoutEditorBar.classList.add('open');
  touchLayer.classList.add('editing');
  resetJoy(); resetSplitMove(); resetSplitTurn();
  syncEditorToolbar();
  applyTouchLayoutStyles();
  syncButtons();
}

function closeLayoutEditor() {
  layoutEditMode = false;
  layoutEditorBar.classList.remove('open');
  touchLayer.classList.remove('editing');
  saveTouchCfg();
  if (layoutReturnToLobby) {
    lobbyOverlay.style.display = 'flex';
  }
  syncButtons();
}

edModeJoy.onclick = () => { touchCfg.mode = 'joystick'; saveTouchCfg(); syncEditorToolbar(); syncButtons(); };
edModeSplit.onclick = () => { touchCfg.mode = 'split'; saveTouchCfg(); syncEditorToolbar(); syncButtons(); };
edScale.oninput = () => {
  touchCfg.scale = Number(edScale.value) / 100;
  edScaleVal.textContent = edScale.value + '%';
  applyTouchLayoutStyles();
  saveTouchCfg();
};
edOpacity.oninput = () => {
  touchCfg.opacity = Number(edOpacity.value) / 100;
  edOpacityVal.textContent = edOpacity.value + '%';
  applyTouchLayoutStyles();
  saveTouchCfg();
};
document.getElementById('edMirror').onclick = () => {
  const keysToFlip = touchCfg.mode === 'split'
    ? ['splitMovePad', 'splitTurnPad', 'splitFireBtn']
    : ['joyZone', 'fireBtn'];
  for (const k of keysToFlip) {
    touchCfg.pos[k].x = Math.max(0.06, Math.min(0.94, 1 - touchCfg.pos[k].x));
  }
  applyTouchLayoutStyles();
  saveTouchCfg();
};
document.getElementById('edReset').onclick = () => {
  const curMode = touchCfg.mode;
  touchCfg = cloneDefaultTouchCfg();
  touchCfg.mode = curMode;
  applyTouchLayoutStyles();
  syncEditorToolbar();
  saveTouchCfg();
};
document.getElementById('edSave').onclick = closeLayoutEditor;

// 强化属性弹窗
const rngMaxHp = document.getElementById('rngMaxHp');
const rngSpeed = document.getElementById('rngSpeed');
const rngTurn = document.getElementById('rngTurn');
const rngFireRate = document.getElementById('rngFireRate');
const rngBulletSpd = document.getElementById('rngBulletSpd');
const rngMaxBullets = document.getElementById('rngMaxBullets');

function syncBuffUI() {
  rngMaxHp.value = String(playerBuff.maxHp);
  rngSpeed.value = playerBuff.speedMul.toFixed(1);
  rngTurn.value = playerBuff.turnMul.toFixed(1);
  rngFireRate.value = playerBuff.fireRateMul.toFixed(1);
  rngBulletSpd.value = playerBuff.bulletSpeedMul.toFixed(1);
  rngMaxBullets.value = String(playerBuff.maxBullets);

  document.getElementById('valMaxHp').textContent = playerBuff.maxHp + ' 血';
  document.getElementById('valSpeed').textContent = playerBuff.speedMul.toFixed(1) + 'x';
  document.getElementById('valTurn').textContent = playerBuff.turnMul.toFixed(1) + 'x';
  document.getElementById('valFireRate').textContent = playerBuff.fireRateMul.toFixed(1) + 'x';
  document.getElementById('valBulletSpd').textContent = playerBuff.bulletSpeedMul.toFixed(1) + 'x';
  document.getElementById('valMaxBullets').textContent = playerBuff.maxBullets + ' 发';

  lobbyBuffSummary.textContent = formatBuffSummary(playerBuff);
  const active = isBuffActive(playerBuff);
  btnBuff.classList.toggle('buff-on', active);
  btnBuff.textContent = active ? ('强化:' + playerBuff.maxHp + '血') : '强化';

  document.querySelectorAll('#presetRow .preset-btn').forEach((btn) => {
    const pr = BUFF_PRESETS[btn.dataset.preset];
    const same = pr && pr.maxHp === playerBuff.maxHp
      && Math.abs(pr.speedMul - playerBuff.speedMul) < 0.01
      && Math.abs(pr.turnMul - playerBuff.turnMul) < 0.01
      && Math.abs(pr.fireRateMul - playerBuff.fireRateMul) < 0.01
      && Math.abs(pr.bulletSpeedMul - playerBuff.bulletSpeedMul) < 0.01
      && pr.maxBullets === playerBuff.maxBullets;
    btn.classList.toggle('active', Boolean(same));
  });
}

function openBuffModal(fromLobby = false) {
  buffReturnToLobby = fromLobby;
  buffModalOpen = true;
  if (layoutEditMode) closeLayoutEditor();
  lobbyOverlay.style.display = 'none';
  buffOverlay.style.display = 'flex';
  syncBuffUI();
  syncButtons();
}
function closeBuffModal() {
  buffModalOpen = false;
  buffOverlay.style.display = 'none';
  savePlayerBuff();
  if (buffReturnToLobby) {
    lobbyOverlay.style.display = 'flex';
  }
  syncButtons();
}

document.querySelectorAll('#presetRow .preset-btn').forEach((btn) => {
  btn.onclick = () => {
    const pr = BUFF_PRESETS[btn.dataset.preset];
    if (!pr) return;
    playerBuff = { ...pr };
    savePlayerBuff();
  };
});
function bindBuffSlider(el, key, isInt = false) {
  el.oninput = () => {
    playerBuff[key] = isInt ? Math.round(Number(el.value)) : Math.round(Number(el.value) * 10) / 10;
    savePlayerBuff();
  };
}
bindBuffSlider(rngMaxHp, 'maxHp', true);
bindBuffSlider(rngSpeed, 'speedMul', false);
bindBuffSlider(rngTurn, 'turnMul', false);
bindBuffSlider(rngFireRate, 'fireRateMul', false);
bindBuffSlider(rngBulletSpd, 'bulletSpeedMul', false);
bindBuffSlider(rngMaxBullets, 'maxBullets', true);

document.getElementById('btnBuffReset').onclick = () => {
  playerBuff = { ...DEFAULT_TANK_BUFF };
  savePlayerBuff();
};
document.getElementById('btnBuffDone').onclick = closeBuffModal;

// ==================== 7. 顶栏与大厅按钮联动 ====================
function syncButtons() {
  btnDebug.classList.toggle('active', showDebug);
  btnTouch.classList.toggle('active', showTouch);
  btnTouch.textContent = !showTouch ? '触控:关' : (touchCfg.mode === 'split' ? '左移+右转射' : '单摇杆');
  btnSound.textContent = AudioService.inst.muted ? '音:关' : '音:开';
  btnLayout.classList.toggle('active', layoutEditMode);

  const playable = mode === 'battle' || mode === 'tutorial';
  const showLayer = layoutEditMode || (playable && showTouch && !buffModalOpen);
  touchLayer.classList.toggle('visible', showLayer);
  joyGroup.classList.toggle('active', touchCfg.mode === 'joystick');
  splitGroup.classList.toggle('active', touchCfg.mode === 'split');
  document.querySelectorAll('#ctrlGrid .ctrl-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.layout === touchCfg.mode);
  });
  if (!showLayer || layoutEditMode) { resetJoy(); resetSplitMove(); resetSplitTurn(); }
}
function toggleDebug() { showDebug = !showDebug; syncButtons(); }
btnDebug.onclick = toggleDebug;
btnTouch.onclick = () => {
  if (!showTouch) { showTouch = true; touchCfg.mode = 'joystick'; }
  else if (touchCfg.mode === 'joystick') { touchCfg.mode = 'split'; }
  else { showTouch = false; }
  saveTouchCfg();
  syncButtons();
};
btnLayout.onclick = () => {
  if (layoutEditMode) closeLayoutEditor();
  else openLayoutEditor(mode === 'lobby');
};
btnBuff.onclick = () => {
  if (buffModalOpen) closeBuffModal();
  else openBuffModal(mode === 'lobby');
};
document.getElementById('btnLobbyLayout').onclick = () => openLayoutEditor(true);
document.getElementById('btnLobbyBuff').onclick = () => openBuffModal(true);

document.querySelectorAll('#ctrlGrid .ctrl-pill').forEach((btn) => {
  btn.onclick = () => {
    touchCfg.mode = btn.dataset.layout === 'split' ? 'split' : 'joystick';
    showTouch = true;
    saveTouchCfg();
    syncButtons();
  };
});
btnSound.onclick = () => { AudioService.inst.muted = !AudioService.inst.muted; syncButtons(); };
document.getElementById('btnMenu').onclick = openLobby;
document.getElementById('btnSkipTut').onclick = () => {
  localStorage.setItem('tank_arena_tut_done', '1');
  startMatch('battle');
};

document.querySelectorAll('#diffGrid .diff-pill').forEach((btn) => {
  btn.onclick = () => {
    difficulty = btn.dataset.diff;
    document.querySelectorAll('#diffGrid .diff-pill').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  };
});

// ==================== 8. 对局初始化与控制 ====================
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
  layoutEditMode = false;
  buffModalOpen = false;
  layoutEditorBar.classList.remove('open');
  touchLayer.classList.remove('editing');
  buffOverlay.style.display = 'none';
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
  syncBuffUI();
  syncButtons();
}

function startTutorial() {
  mode = 'tutorial';
  tutorial = new TutorialManager();
  engine = tutorial.engine;
  ais.clear();
  lobbyOverlay.style.display = 'none';
  buffOverlay.style.display = 'none';
  resultOverlay.style.display = 'none';
  tutBanner.style.display = 'flex';
  syncButtons();
}

function startMatch(m, customSlots = null) {
  mode = m;
  tutorial = null;
  lobbyOverlay.style.display = 'none';
  buffOverlay.style.display = 'none';
  resultOverlay.style.display = 'none';
  tutBanner.style.display = 'none';
  const slots = customSlots || DEFAULT_SLOTS.map((s) => ({
    ...s,
    name: m === 'spectate' && s.id === 0 ? DIFF_NAMES[difficulty] + '-1' : (s.id === 0 ? '你 (红鹰)' : DIFF_NAMES[difficulty] + '-' + s.id),
    controller: m === 'battle' && s.id === 0 ? 'human' : 'ai',
    difficulty,
    buff: m === 'battle' && s.id === 0 ? { ...playerBuff } : undefined,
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

  if (move === 0 && turn === 0 && showTouch && !layoutEditMode) {
    if (touchCfg.mode === 'split') {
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
  const buffDesc = mode === 'battle' && isBuffActive(playerBuff)
    ? \`玩家强化：\${formatBuffSummary(playerBuff)}\`
    : '100% 同数值公平对决';
  document.getElementById('resultSub').textContent = \`共进行 \${eng.roundIndex} 局 · \${buffDesc}\`;
  const sorted = [...eng.tanks].sort((a, b) => (eng.scores[b.id] || 0) - (eng.scores[a.id] || 0));
  document.getElementById('resultRows').innerHTML = sorted.map((t, idx) => {
    const sc = eng.scores[t.id] || 0;
    return \`<div class="score-row"><div><b>#\${idx + 1}</b> <span class="swatch" style="background:\${t.hex};margin-left:6px"></span><b>\${t.name}</b></div><div><b>\${sc} 分</b> <span style="color:var(--muted);font-size:11px">(击毁 \${t.kills} / 阵亡 \${t.deaths})</span></div></div>\`;
  }).join('');
}

// ==================== 9. 渲染与主循环 ====================
function fitCanvas(m) {
  if (cv.width !== m.width || cv.height !== m.height) {
    cv.width = m.width;
    cv.height = m.height;
  }
  // 使用 clientWidth / clientHeight 读取横屏容器内未旋转的真实宽高
  const reserveH = mode === 'tutorial' ? 56 : 4;
  const availW = Math.max(220, stageWrap.clientWidth - 4);
  const availH = Math.max(160, stageWrap.clientHeight - reserveH);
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

  // 坦克（含多血量护甲光环与血格显示）
  for (const t of eng.tanks) {
    if (!t.alive) continue;
    if (t.controller === 'human') {
      ctx.strokeStyle = 'rgba(220,38,38,.42)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(t.x, t.y, TANK_STATS.radius + 6.5 + Math.sin(pulse * 5.5) * 1.5, 0, Math.PI * 2); ctx.stroke();
    }
    if (t.maxHp > 1 && t.hp > 1) {
      ctx.strokeStyle = t.hitInvuln > 0 ? 'rgba(56,189,248,0.95)' : 'rgba(14,165,233,0.68)';
      ctx.lineWidth = t.hitInvuln > 0 ? 3.2 : 2.2;
      ctx.beginPath(); ctx.arc(t.x, t.y, TANK_STATS.radius + 4, 0, Math.PI * 2); ctx.stroke();
    } else if (t.hitInvuln > 0) {
      ctx.strokeStyle = 'rgba(248,113,113,0.9)'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(t.x, t.y, TANK_STATS.radius + 4, 0, Math.PI * 2); ctx.stroke();
    }

    ctx.save(); ctx.translate(t.x, t.y); ctx.rotate(t.angle);
    ctx.fillStyle = 'rgba(15,23,42,.14)'; ctx.beginPath(); ctx.arc(2, 2.5, TANK_STATS.radius + 1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-14, -12, 28, 4.5); ctx.fillRect(-14, 7.5, 28, 4.5);
    ctx.fillStyle = (t.hitInvuln > 0 && Math.floor(pulse * 22) % 2 === 0) ? '#38bdf8' : t.hex;
    ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.4;
    ctx.fillRect(-12, -9, 24, 18); ctx.strokeRect(-12, -9, 24, 18);
    ctx.fillStyle = '#1e293b';
    const r = t.recoil * 3.5;
    ctx.fillRect(4 - r, -2.7, TANK_STATS.barrelLength - 4, 5.4);
    ctx.fillStyle = t.hex; ctx.beginPath(); ctx.arc(0, 0, 6.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();

    // 头顶血格条（仅当 maxHp > 1 时显示）
    if (t.maxHp > 1) {
      const pipW = 8, pipH = 4.5, gap = 2;
      const totalW = t.maxHp * pipW + (t.maxHp - 1) * gap;
      const startX = t.x - totalW * 0.5;
      const barY = t.y - TANK_STATS.radius - 13;
      for (let i = 0; i < t.maxHp; i++) {
        const px = startX + i * (pipW + gap);
        ctx.fillStyle = i < t.hp ? '#16a34a' : '#e2e8f0';
        ctx.fillRect(px, barY, pipW, pipH);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(px, barY, pipW, pipH);
      }
    }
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
    else if (ev.type === 'armor_hit') AudioService.inst.playArmorHit();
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

  // 拖拽布局编辑或调整强化弹窗时暂停对战推演（大厅背景演示仍继续）
  const paused = (layoutEditMode || buffModalOpen) && mode !== 'lobby';
  if (!paused) {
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
        move: '左手按住/上下滑【前进/倒车】，右手按【左转/右转】微调方向，开进绿色光圈！',
        shoot: '右手【左转/右转】精准对准右侧标靶，点击【开火】摧毁它！',
        ricochet: '右手微调角度沿金色虚线朝上墙斜射，用墙壁反弹击毁墙后标靶（小心自己子弹反弹也会伤自己！）',
        spar: '左手控制进退躲弹，右手旋转精准锁敌并开火，击败训练 AI 即可开战！',
      };
      tutHint.textContent = showTouch ? (touchCfg.mode === 'split' ? (splitHints[prompt.stage] || prompt.hintTouch) : prompt.hintTouch) : prompt.hintDesktop;
      statusLine.textContent = \`新手训练营 · 步骤 \${prompt.stepIndex}/\${prompt.totalSteps}\`;
      roundToast.style.display = 'none';
    } else {
      const buffNote = mode === 'battle' && isBuffActive(playerBuff)
        ? \`强化:\${formatBuffSummary(playerBuff)}\`
        : '100% 同数值';
      statusLine.textContent = mode === 'spectate'
        ? \`巅峰观战 · 第 \${active.roundIndex} 局 · 目标 \${active.targetScore} 分\`
        : \`第 \${active.roundIndex} 局 · 目标 \${active.targetScore} 分 · \${buffNote}\`;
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
      const hpTag = t.alive && t.maxHp > 1 ? \`<span class="badge hp">\${t.hp}/\${t.maxHp}血</span>\` : '';
      const st = !t.alive ? 'KO' : (showDebug && t.aiState ? t.aiState.slice(0, 5) : (t.controller === 'human' ? 'YOU' : 'AI'));
      const cls = !t.alive ? 'ko' : (t.controller === 'human' ? 'you' : '');
      return \`<div class="score-row"><div class="score-name"><span class="swatch" style="background:\${t.hex};opacity:\${t.alive ? 1 : 0.28}"></span><b>\${t.name}</b></div><div style="white-space:nowrap">\${hpTag}<span class="badge \${cls}">\${st}</span> <b style="margin-left:3px">\${sc}</b></div></div>\`;
    }).join('');
  }
  requestAnimationFrame(loop);
}

updateViewportLayout();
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
console.log(`  文件数：${SOURCE_FILES.length + 1} | 总大小：${(totalBytes / 1024).toFixed(1)} KB（强制横屏 · 自定义按键布局 · 玩家属性强化）`);
