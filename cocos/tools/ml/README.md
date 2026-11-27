# 坦克对战 · 方案 A 机器学习训练管线（模仿学习 + 多核自博弈 RL）

零外部依赖，直接在真实 TypeScript 战斗内核（`assets/scripts/game/TankArenaEngine.ts`）上跑两阶段训练并导出 `< 30 KB` 纯 TS 权重：

1. **阶段 1（模仿学习 / Oracle 蒸馏）**：采集先知教师轨迹样本，用 Mini-Batch AdamW 反向传播预热 `MoveValueNet (22→28→14→1)`、`ShotPolicyNet (14→18→1)`、`FireGateNet (12→16→1)`（共 `1,579` 参数）。
2. **阶段 2（多核 League 自博弈强化学习）**：利用 `worker_threads` 在多核 CPU 上并发执行镜像采样秩归一化 OpenAI-ES + Adam，混合对手池包含 `3×宗师 FSM`、`1v1 宗师 FSM` 与历史最佳自我快照。
3. **阶段 3（严格未见测试集验收）**：在 `100` 张全新随机迷宫上评测 1v3 宗师、1v1 宗师、1v3 新手与帧耗，自动回写 `assets/scripts/game/NeuralAIWeights.ts`。

## 运行方式

```bash
cd cocos
node tools/ml/train_rl.mjs
# 或调大训练代数进一步拉高上限
node tools/ml/train_rl.mjs --gens 60 --pairs 24 --workers 10
```
