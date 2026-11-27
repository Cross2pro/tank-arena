/**
 * 坦克对战 · 交互式新手教学导演（4 阶段渐进掌握核心操作与反弹技巧）
 *
 * 阶段流程：
 *  1. MOVE     - 控制坦克转向与前进，驶入绿色目标圈（同时教授键盘与触屏摇杆）
 *  2. SHOOT    - 瞄准走廊尽头靶标，按下开火键将其摧毁
 *  3. RICOCHET - 靶标躲在隔墙后方，利用金色虚线引导斜射墙面反弹击毁（并提醒反弹自伤规则）
 *  4. SPAR     - 1v1 实战热身（对抗 1 辆新手难度 AI），胜利后正式解锁 4 坦克巅峰对决！
 */
import { DEFAULT_SLOTS, TankInput } from '../GameTypes';
import { buildTutorialMaze, cellCenter } from './MazeGenerator';
import { TacticalAIController } from './TacticalAI';
import { TankArenaEngine } from './TankArenaEngine';

export type TutorialStageId = 'move' | 'shoot' | 'ricochet' | 'spar' | 'done';

export interface TutorialPrompt {
    stage: TutorialStageId;
    stepIndex: number;
    totalSteps: number;
    title: string;
    hintDesktop: string;
    hintTouch: string;
    /** 仅在反弹教学阶段绘制金色虚线弹道提示 */
    guideLine?: Array<{ x: number; y: number }>;
    completed: boolean;
}

export class TutorialManager {
    public stage: TutorialStageId = 'move';
    public engine!: TankArenaEngine;
    public stageCompleteDelay = 0;

    private sparAI: TacticalAIController | null = null;
    private stageCompleted = false;

    constructor() {
        this.loadStage('move');
    }

    public loadStage(stage: TutorialStageId): void {
        this.stage = stage;
        this.stageCompleted = false;
        this.stageCompleteDelay = 0;
        this.sparAI = null;

        if (stage === 'done') return;

        const maze = buildTutorialMaze(stage);
        const playerSlot = { ...DEFAULT_SLOTS[0], controller: 'human' as const };
        const slots =
            stage === 'spar'
                ? [playerSlot, { ...DEFAULT_SLOTS[1], name: '训练靶机 AI', controller: 'ai' as const, difficulty: 'easy' as const }]
                : [playerSlot];

        this.engine = new TankArenaEngine({
            seed: 20261127,
            slots,
            customMaze: maze,
            tutorialMode: true,
        });

        if (stage === 'move') {
            const p = cellCenter(maze, 5, 1);
            this.engine.waypoints.push({
                x: p.x,
                y: p.y,
                radius: 34,
                reached: false,
                label: '驶入目标点',
            });
        } else if (stage === 'shoot') {
            const p = cellCenter(maze, 5, 2);
            this.engine.dummies.push({
                id: 1,
                x: p.x,
                y: p.y,
                radius: 20,
                alive: true,
                label: '固定标靶',
                requireBounce: false,
            });
        } else if (stage === 'ricochet') {
            // 玩家在 (1,2)，隔墙在 c=2..3 的 row=1..3，标靶在 (4,2) 墙后；朝顶墙 (3,0) 反弹即可命中！
            const p = cellCenter(maze, 4, 2);
            this.engine.dummies.push({
                id: 2,
                x: p.x,
                y: p.y,
                radius: 22,
                alive: true,
                label: '反弹标靶',
                requireBounce: true,
            });
        } else if (stage === 'spar') {
            this.sparAI = new TacticalAIController(1, 'easy');
        }
    }

    public step(dt: number, playerInput: TankInput): { finishedAll: boolean; stageAdvanced: boolean } {
        if (this.stage === 'done') return { finishedAll: true, stageAdvanced: false };

        const inputs: Record<number, TankInput> = { 0: playerInput };
        if (this.stage === 'spar' && this.sparAI) {
            inputs[1] = this.sparAI.computeInput(this.engine);
        }

        this.engine.step(dt, inputs);

        // 教学期间若玩家不小心被反弹子弹或热身 AI 击毁，1.1 秒后自动复活本关继续练
        const player = this.engine.tanks[0];
        if (player && !player.alive && !this.stageCompleted) {
            this.stageCompleteDelay += dt;
            if (this.stageCompleteDelay >= 1.1) {
                this.loadStage(this.stage);
            }
            return { finishedAll: false, stageAdvanced: false };
        }

        if (!this.stageCompleted) {
            if (this.stage === 'move' && this.engine.waypoints.every((w) => w.reached)) {
                this.stageCompleted = true;
                this.stageCompleteDelay = 0.9;
            } else if ((this.stage === 'shoot' || this.stage === 'ricochet') && this.engine.dummies.every((d) => !d.alive)) {
                this.stageCompleted = true;
                this.stageCompleteDelay = 1.0;
            } else if (this.stage === 'spar') {
                const enemy = this.engine.tanks[1];
                if (enemy && !enemy.alive) {
                    this.stageCompleted = true;
                    this.stageCompleteDelay = 1.2;
                }
            }
        } else {
            this.stageCompleteDelay -= dt;
            if (this.stageCompleteDelay <= 0) {
                const order: TutorialStageId[] = ['move', 'shoot', 'ricochet', 'spar', 'done'];
                const next = order[order.indexOf(this.stage) + 1];
                this.loadStage(next);
                return { finishedAll: next === 'done', stageAdvanced: true };
            }
        }

        return { finishedAll: false, stageAdvanced: false };
    }

    public getPrompt(): TutorialPrompt {
        const maze = this.engine?.maze;
        switch (this.stage) {
            case 'move':
                return {
                    stage: 'move',
                    stepIndex: 1,
                    totalSteps: 4,
                    title: '教学 1/4 · 驾驶与转向',
                    hintDesktop: '使用 W/S 前进倒车，A/D（或方向键）左右转向，开进绿色光圈！',
                    hintTouch: '拖动左下角虚拟摇杆转向并行驶，进入绿色光圈！',
                    completed: this.stageCompleted,
                };
            case 'shoot':
                return {
                    stage: 'shoot',
                    stepIndex: 2,
                    totalSteps: 4,
                    title: '教学 2/4 · 瞄准与开火',
                    hintDesktop: '将炮口对准右侧橙色标靶，按 空格键 / J 发射炮弹摧毁它！',
                    hintTouch: '用左摇杆对准右侧标靶，点击右下角【开火】按钮！',
                    completed: this.stageCompleted,
                };
            case 'ricochet': {
                const p0 = maze ? cellCenter(maze, 1, 2) : { x: 144, y: 240 };
                const wallBounce = maze ? { x: 3 * maze.cellSize, y: maze.wallHalfThick + 4 } : { x: 288, y: 8 };
                const pTarget = maze ? cellCenter(maze, 4, 2) : { x: 432, y: 240 };
                return {
                    stage: 'ricochet',
                    stepIndex: 3,
                    totalSteps: 4,
                    title: '教学 3/4 · 墙壁反弹绝技',
                    hintDesktop: '标靶躲在墙后！沿金色虚线朝上方墙壁斜射，利用反弹击毁目标（小心自己子弹反弹也会伤到自己！）',
                    hintTouch: '沿金色虚线朝上墙斜射，用墙壁反弹击毁墙后标靶（注意躲避自己的反弹子弹！）',
                    guideLine: [p0, wallBounce, pTarget],
                    completed: this.stageCompleted,
                };
            }
            case 'spar':
                return {
                    stage: 'spar',
                    stepIndex: 4,
                    totalSteps: 4,
                    title: '教学 4/4 · 实战热身 1v1',
                    hintDesktop: '击败迷宫里的训练 AI，完成后即可挑战 3 辆高强度宗师级状态机 AI！',
                    hintTouch: '利用掩体与反弹击败训练 AI，完成后即可开启 4 坦克巅峰对决！',
                    completed: this.stageCompleted,
                };
            default:
                return {
                    stage: 'done',
                    stepIndex: 4,
                    totalSteps: 4,
                    title: '训练完成',
                    hintDesktop: '你已掌握全部技巧，准备进入 4 坦克竞技场！',
                    hintTouch: '你已掌握全部技巧，准备进入 4 坦克竞技场！',
                    completed: true,
                };
        }
    }
}
