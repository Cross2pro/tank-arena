#!/usr/bin/env node
/**
 * 坦克对战 · 浏览器可视化试玩与 AI 弹道调试工作台（零外部依赖）
 *
 * 直接用 Cocos 自带 TypeScript 5.8 实时编译 assets/scripts/game/* 为浏览器原生 ESM，
 * 让你无需打开 Cocos Creator 也能在浏览器里直接：
 *  - 体验 4 阶段新手引导（移动 / 瞄准 / 反弹 / 1v1热身）
 *  - 与 3 辆宗师级传统状态机 AI 真刀真枪 4 人混战
 *  - 一键开启「AI 弹道与状态机透视」实时查看 AI 的多反弹解算轨迹与 FSM 状态切换
 *  - 观战 4 辆宗师 AI 实时厮杀
 *
 * 用法（在 cocos/ 目录下）：
 *   npm run playground
 *   node tools/playground/web_lab.mjs --port 4399 --no-open
 *   node tools/playground/web_lab.mjs --self-test
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TSC_BIN } from '../release/lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_ROOT = path.resolve(__dirname, '../../assets/scripts');

const require = createRequire(import.meta.url);
const ts = require(path.resolve(path.dirname(TSC_BIN), '..'));

const args = process.argv.slice(2);
let port = 4399;
let autoOpen = true;
let selfTest = false;
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) port = Number(args[++i]) || 4399;
    else if (args[i] === '--no-open') autoOpen = false;
    else if (args[i] === '--self-test') {
        selfTest = true;
        autoOpen = false;
    }
}

function transpileTsForBrowser(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
            verbatimModuleSyntax: false,
        },
    });
    // 给相对路径补全 .ts 以便浏览器 ESM 直接加载
    return out.outputText.replace(
        /(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g,
        (m, pre, spec, post) => (spec.endsWith('.ts') || spec.endsWith('.js') ? m : `${pre}${spec}.ts${post}`),
    );
}

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>TANK ARENA · 坦克对战（2D 极简 AI 调试工作台）</title>
<style>
  :root { --bg:#f4f6f9; --card:#fff; --ink:#0f172a; --sub:#475569; --border:#cbd5e1; --red:#dc2626; }
  * { box-sizing: border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--ink); display:flex; flex-direction:column; align-items:center; padding:16px; }
  .top { width:1140px; max-width:100%; display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; }
  .title { font-weight:800; font-size:20px; letter-spacing:0.5px; }
  .sub { font-weight:600; color:var(--sub); font-size:14px; }
  .wrap { width:1140px; max-width:100%; display:flex; gap:16px; align-items:flex-start; }
  canvas { background:#fff; border:2px solid #1e293b; border-radius:4px; box-shadow:0 6px 20px rgba(15,23,42,.08); display:block; }
  .side { width:260px; flex-shrink:0; display:flex; flex-direction:column; gap:10px; }
  .card { background:var(--card); border:1.5px solid var(--border); border-radius:10px; padding:12px 14px; box-shadow:0 3px 10px rgba(15,23,42,.04); }
  .card h3 { margin:0 0 8px; font-size:14px; display:flex; justify-content:space-between; }
  .row { display:flex; align-items:center; justify-content:space-between; padding:6px 0; border-bottom:1px solid #f1f5f9; font-size:14px; }
  .row:last-child { border-bottom:none; }
  .swatch { width:14px; height:14px; border-radius:3px; display:inline-block; margin-right:8px; }
  .badge { font-size:11px; padding:2px 6px; border-radius:4px; background:#f1f5f9; color:#334155; font-weight:700; }
  .btn { width:100%; padding:9px 12px; border-radius:8px; border:1.5px solid var(--border); background:#fff; color:var(--ink); font-weight:700; cursor:pointer; font-size:13px; margin-bottom:6px; }
  .btn.primary { background:var(--red); color:#fff; border-color:var(--red); }
  .btn.dark { background:#0f172a; color:#fff; border-color:#0f172a; }
  .banner { width:864px; margin-top:10px; background:#fffbeb; border:1.5px solid #d97706; border-radius:10px; padding:10px 14px; display:none; justify-content:space-between; align-items:center; }
  select { width:100%; padding:7px; border-radius:6px; border:1.5px solid var(--border); margin-bottom:8px; font-weight:600; }
</style>
</head>
<body>
  <div class="top">
    <div class="title">TANK ARENA · 坦克对战</div>
    <div class="sub" id="statusLine">准备就绪 · 100% 同数值公平对决</div>
    <div class="title" id="timer">0:00.0</div>
  </div>
  <div class="wrap">
    <div>
      <canvas id="cv" width="864" height="576"></canvas>
      <div class="banner" id="tutBanner">
        <div>
          <div style="font-weight:800;color:#b45309" id="tutTitle"></div>
          <div style="font-size:13px;margin-top:2px" id="tutHint"></div>
        </div>
        <button class="btn" style="width:auto;margin:0" id="btnSkipTut">跳过教学</button>
      </div>
    </div>
    <div class="side">
      <div class="card">
        <h3><span>SCORE</span><span style="color:#94a3b8;font-size:11px">胜 1 / 平 0.5</span></h3>
        <div id="scoreRows"></div>
      </div>
      <div class="card">
        <h3>模式与 AI 强度</h3>
        <select id="selDiff">
          <option value="neural" selected>绝境 AI（方案A 模仿学习+强化学习）</option>
          <option value="master">宗师 AI（传统状态机+多反弹）</option>
          <option value="hard">精英 AI（单反弹+躲弹）</option>
          <option value="easy">新手 AI（直射入门）</option>
        </select>
        <button class="btn primary" id="btnTut">开始新手教学 (4步)</button>
        <button class="btn dark" id="btnBattle">4 坦克单机对决 (你 vs 3 AI)</button>
        <button class="btn" id="btnRlVsMaster">观战：1 绝境RL vs 3 宗师FSM</button>
        <button class="btn" id="btnSpectate">观战：4 同级 AI 巅峰混战</button>
        <button class="btn" id="btnDebug">AI 弹道透视: 关 (按 V)</button>
      </div>
      <div class="card" style="font-size:12px;color:#475569;line-height:1.6">
        <b>操作说明</b><br/>
        W / S 或 ↑ / ↓：前进 / 倒车<br/>
        A / D 或 ← / →：左转 / 右转<br/>
        空格 / J：开火（子弹可墙壁反弹，小心反弹自伤！）
      </div>
    </div>
  </div>
<script type="module">
import { ARENA_DEFAULTS, DEFAULT_SLOTS, TANK_STATS } from '/src/GameTypes.ts';
import { TankArenaEngine } from '/src/game/TankArenaEngine.ts';
import { TacticalAIController } from '/src/game/TacticalAI.ts';
import { TutorialManager } from '/src/game/TutorialManager.ts';

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const statusLine = document.getElementById('statusLine');
const timerEl = document.getElementById('timer');
const scoreRows = document.getElementById('scoreRows');
const tutBanner = document.getElementById('tutBanner');
const tutTitle = document.getElementById('tutTitle');
const tutHint = document.getElementById('tutHint');
const selDiff = document.getElementById('selDiff');
const btnDebug = document.getElementById('btnDebug');

let mode = 'battle';
let showDebug = false;
let engine = null;
let tutorial = null;
let ais = new Map();
const keys = new Set();
let fireQueued = false;

window.addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.code === 'Space' || e.code === 'KeyJ') fireQueued = true;
  if (e.code === 'KeyV') toggleDebug();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

function toggleDebug() {
  showDebug = !showDebug;
  btnDebug.textContent = showDebug ? 'AI 弹道透视: 开 (按 V)' : 'AI 弹道透视: 关 (按 V)';
}
btnDebug.onclick = toggleDebug;

function startTutorial() {
  mode = 'tutorial';
  tutorial = new TutorialManager();
  engine = tutorial.engine;
  ais.clear();
  tutBanner.style.display = 'flex';
}
function startMatch(m) {
  mode = m;
  tutorial = null;
  tutBanner.style.display = 'none';
  const diff = selDiff.value;
  const slots = DEFAULT_SLOTS.map((s) => ({
    ...s,
    name: m === 'spectate' && s.id === 0 ? '红鹰 AI' : s.name,
    controller: m === 'battle' && s.id === 0 ? 'human' : 'ai',
    difficulty: diff,
  }));
  engine = new TankArenaEngine({ seed: (Date.now() ^ 0x13579) >>> 0, slots, targetScore: 5 });
  ais.clear();
  for (const s of slots) if (s.controller === 'ai') ais.set(s.id, new TacticalAIController(s.id, s.difficulty));
}

document.getElementById('btnTut').onclick = startTutorial;
document.getElementById('btnSkipTut').onclick = () => startMatch('battle');
document.getElementById('btnBattle').onclick = () => startMatch('battle');
document.getElementById('btnSpectate').onclick = () => startMatch('spectate');
document.getElementById('btnRlVsMaster').onclick = () => {
  mode = 'spectate';
  tutorial = null;
  tutBanner.style.display = 'none';
  const slots = DEFAULT_SLOTS.map((s) => ({
    ...s,
    name: s.id === 0 ? '绝境 RL' : '宗师 FSM-' + s.id,
    controller: 'ai',
    difficulty: s.id === 0 ? 'neural' : 'master',
  }));
  engine = new TankArenaEngine({ seed: (Date.now() ^ 0x2468a) >>> 0, slots, targetScore: 5 });
  ais.clear();
  for (const s of slots) ais.set(s.id, new TacticalAIController(s.id, s.difficulty));
};

function readPlayerInput() {
  let move = 0, turn = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) move += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) move -= 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) turn -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) turn += 1;
  const fire = fireQueued || keys.has('Space') || keys.has('KeyJ');
  fireQueued = false;
  return { move, turn, fire };
}

function draw(eng, prompt) {
  const m = eng.maze;
  if (cv.width !== m.width || cv.height !== m.height) { cv.width = m.width; cv.height = m.height; }
  ctx.clearRect(0, 0, m.width, m.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, m.width, m.height);

  // 网格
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

  // 教学虚线与路点
  if (prompt?.guideLine) {
    ctx.save(); ctx.setLineDash([8, 6]); ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(prompt.guideLine[0].x, prompt.guideLine[0].y);
    for (let i = 1; i < prompt.guideLine.length; i++) ctx.lineTo(prompt.guideLine[i].x, prompt.guideLine[i].y);
    ctx.stroke(); ctx.restore();
  }
  for (const wp of eng.waypoints) {
    ctx.fillStyle = wp.reached ? 'rgba(16,185,129,.25)' : 'rgba(16,185,129,.12)';
    ctx.strokeStyle = '#059669'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(wp.x, wp.y, wp.radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  for (const dm of eng.dummies) {
    if (!dm.alive) continue;
    ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.arc(dm.x, dm.y, dm.radius, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(dm.x, dm.y, dm.radius * .6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(dm.x, dm.y, dm.radius * .28, 0, Math.PI * 2); ctx.fill();
  }

  // AI 弹道调试线
  if (showDebug) {
    for (const t of eng.tanks) {
      if (!t.alive || !t.aiAimPath || t.aiAimPath.length < 2) continue;
      ctx.save(); ctx.setLineDash([6, 5]); ctx.strokeStyle = t.hex; ctx.globalAlpha = 0.55; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(t.aiAimPath[0].x, t.aiAimPath[0].y);
      for (let i = 1; i < t.aiAimPath.length; i++) ctx.lineTo(t.aiAimPath[i].x, t.aiAimPath[i].y);
      ctx.stroke(); ctx.restore();
    }
  }

  // 迷宫墙体
  ctx.strokeStyle = '#1e293b'; ctx.lineWidth = m.wallHalfThick * 2; ctx.lineCap = 'round';
  ctx.beginPath();
  for (const w of m.walls) { ctx.moveTo(w.x1, w.y1); ctx.lineTo(w.x2, w.y2); }
  ctx.stroke();

  // 子弹
  for (const b of eng.bullets) {
    if (!b.alive) continue;
    if (b.trail.length >= 2) {
      ctx.strokeStyle = 'rgba(100,116,139,.4)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(b.trail[0].x, b.trail[0].y);
      for (let i = 1; i < b.trail.length; i++) ctx.lineTo(b.trail[i].x, b.trail[i].y);
      ctx.stroke();
    }
    ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.arc(b.x, b.y, TANK_STATS.bulletRadius, 0, Math.PI * 2); ctx.fill();
  }

  // 坦克
  for (const t of eng.tanks) {
    if (!t.alive) continue;
    ctx.save(); ctx.translate(t.x, t.y); ctx.rotate(t.angle);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(-14, -12, 28, 4.5); ctx.fillRect(-14, 7.5, 28, 4.5);
    ctx.fillStyle = t.hex;
    ctx.fillRect(-12, -9, 24, 18);
    ctx.fillStyle = '#0f172a';
    const r = t.recoil * 3.5;
    ctx.fillRect(4 - r, -2.6, TANK_STATS.barrelLength - 4, 5.2);
    ctx.fillStyle = t.hex; ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(0, 0, 6.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // 粒子
  for (const p of eng.particles) {
    const f = Math.max(0, p.life / p.maxLife);
    ctx.fillStyle = \`rgba(\${p.color[0]},\${p.color[1]},\${p.color[2]},\${f})\`;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.kind === 'ring' ? p.size : p.size * f, 0, Math.PI * 2);
    if (p.kind === 'ring') { ctx.lineWidth = 2.5 * f; ctx.stroke(); } else ctx.fill();
  }
}

let lastT = performance.now();
let acc = 0;
function loop(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now; acc += dt;
  while (acc >= ARENA_DEFAULTS.fixedDt) {
    acc -= ARENA_DEFAULTS.fixedDt;
    if (mode === 'tutorial' && tutorial) {
      const res = tutorial.step(ARENA_DEFAULTS.fixedDt, readPlayerInput());
      engine = tutorial.engine;
      if (res.finishedAll) startMatch('battle');
    } else if (engine) {
      const inputs = {};
      for (const t of engine.tanks) {
        if (!t.alive) continue;
        inputs[t.id] = t.controller === 'human' ? readPlayerInput() : (ais.get(t.id)?.computeInput(engine) || { move:0, turn:0, fire:false });
      }
      engine.step(ARENA_DEFAULTS.fixedDt, inputs);
      if (engine.roundPhase === 'match_over') {
        statusLine.textContent = '整场结束！点击右侧「4 坦克单机对决」再来一场';
      }
    }
  }
  const active = mode === 'tutorial' ? tutorial?.engine : engine;
  if (active) {
    const prompt = mode === 'tutorial' ? tutorial?.getPrompt() : null;
    draw(active, prompt);
    const s = active.roundTime;
    timerEl.textContent = \`\${Math.floor(s/60)}:\${(s%60).toFixed(1).padStart(4,'0')}\`;
    if (prompt) {
      tutTitle.textContent = prompt.completed ? prompt.title + ' ✔ 完成' : prompt.title;
      tutHint.textContent = prompt.hintDesktop;
      statusLine.textContent = \`新手引导 · 步骤 \${prompt.stepIndex}/\${prompt.totalSteps}\`;
    } else if (active.roundPhase !== 'match_over') {
      statusLine.textContent = \`第 \${active.roundIndex} 局 · 目标 \${active.targetScore} 分 · 100% 同数值公平对决\`;
    }
    scoreRows.innerHTML = active.tanks.map((t) => {
      const sc = active.scores[t.id] || 0;
      const st = !t.alive ? 'KO' : (showDebug && t.aiState ? t.aiState : (t.controller === 'human' ? 'YOU' : 'AI'));
      return \`<div class="row"><div><span class="swatch" style="background:\${t.hex};opacity:\${t.alive?1:.3}"></span><b>\${t.name}</b></div><div><span class="badge">\${st}</span> <b style="margin-left:8px">\${sc}</b></div></div>\`;
    }).join('');
  }
  requestAnimationFrame(loop);
}

startTutorial();
requestAnimationFrame(loop);
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(INDEX_HTML);
        return;
    }
    if (url.pathname.startsWith('/src/') && url.pathname.endsWith('.ts')) {
        const rel = url.pathname.slice('/src/'.length);
        const target = path.resolve(SCRIPTS_ROOT, rel);
        if (!target.startsWith(SCRIPTS_ROOT) || !fs.existsSync(target)) {
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        try {
            const js = transpileTsForBrowser(target);
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
            res.end(js);
        } catch (err) {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end(String(err));
        }
        return;
    }
    res.writeHead(404);
    res.end('Not found');
});

server.listen(selfTest ? 0 : port, '127.0.0.1', async () => {
    const actualPort = server.address().port;
    const base = `http://127.0.0.1:${actualPort}`;
    if (selfTest) {
        try {
            const r1 = await fetch(`${base}/`);
            const r2 = await fetch(`${base}/src/game/TankArenaEngine.ts`);
            const r3 = await fetch(`${base}/src/game/TacticalAI.ts`);
            if (r1.status !== 200 || r2.status !== 200 || r3.status !== 200) {
                throw new Error(`HTTP check failed: ${r1.status}, ${r2.status}, ${r3.status}`);
            }
            console.log(`✔ web_lab 自检通过（HTML + TS 实时转译服务正常）`);
            server.close();
            process.exit(0);
        } catch (err) {
            console.error(`✖ web_lab 自检失败：${err.message}`);
            server.close();
            process.exit(1);
        }
    } else {
        console.log(`▶ 坦克对战 · 浏览器可视化调试工作台已启动：${base}`);
        console.log(`  按 Ctrl+C 退出`);
        if (autoOpen && process.platform === 'darwin') {
            execFile('open', [base], () => {});
        }
    }
});
