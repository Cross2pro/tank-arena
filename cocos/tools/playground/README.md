# 坦克对战 · 无头仿真压测 & 浏览器调试工作台

零外部依赖，直接加载 `assets/scripts/game/*.ts` 真实游戏 TypeScript 源码运行。

## 1. 命令行蒙特卡洛 AI 压测（验证同数值下宗师 AI 统治力）

```bash
cd cocos
npm run test:sim
# 或自定义局数
node tools/playground/sim.mjs --rounds 50 --assert
```

## 2. 浏览器可视化试玩 & AI 弹道透视工作台

```bash
cd cocos
npm run playground
# 打开 http://127.0.0.1:4399，按 V 键实时显示 AI 的多反弹弹道与状态机状态
```
