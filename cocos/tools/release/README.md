# 坦克对战 · Cocos 微信小游戏自动化发布流水线

完整移植自《列车防线》的 7 步非交互发布流水线：
**环境自检 → TypeScript 类型检查 → 零依赖无头自动化测试 → Cocos 进程内稳定构建 (`release-bridge`) → 真机补丁与包体对齐 → 体积红线产物体检 → 自动上传微信体验版**。

## 常用命令（在 `cocos/` 目录下）

```bash
# 1. 运行全套无头单元测试 + AI 强度与公平性回归
npm test

# 2. 运行 AI 对战压测（4 坦克公平性 + 宗师 AI 胜率验证）
npm run test:sim

# 3. 启动浏览器可视化对战与 AI 弹道调试工作台（默认 http://127.0.0.1:4399）
npm run playground

# 4. 本地完整构建与产物体检（不上传）
npm run release:check

# 5. 填入真实 AppID 到 ../release.json 后一键发体验版
npm run release:patch
```
