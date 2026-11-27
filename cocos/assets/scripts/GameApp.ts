/**
 * 坦克对战 · Cocos Creator 主入口组件（GameApp）
 *
 * 完整场景流转：
 *  - lobby      : 简洁战术大厅（新手教学推荐 / 4坦克单机AI对决 / 难度选择 / 4-AI观战 / 联机预览）
 *  - tutorial   : 4阶段交互新手引导（驾驶 -> 射击 -> 反弹教学 -> 1v1热身）
 *  - battle     : 4坦克2D迷宫混战（玩家 + 3辆高强度状态机AI，完全同数值公平竞技）
 *  - spectate   : 4辆宗师状态机AI全自动混战观战模式
 */
import {
    BlockInputEvents,
    Component,
    EventKeyboard,
    Graphics,
    Input,
    KeyCode,
    Label,
    Node,
    UITransform,
    _decorator,
    input,
    view,
} from 'cc';
import {
    AIDifficulty,
    APP_VERSION,
    ARENA_DEFAULTS,
    DEFAULT_SLOTS,
    DEFAULT_TANK_BUFF,
    EMPTY_INPUT,
    TankBuffConfig,
    TankInput,
    TankSlotConfig,
} from './GameTypes';
import { AudioService } from './core/AudioService';
import { SafeAreaService, ScreenMetrics } from './core/SafeAreaService';
import { StorageService } from './core/StorageService';
import { LocalMatchTransport } from './game/NetTransport';
import { TacticalAIController } from './game/TacticalAI';
import { TankArenaEngine } from './game/TankArenaEngine';
import { TutorialManager } from './game/TutorialManager';
import { ArenaRenderer } from './render/ArenaRenderer';
import { DEFAULT_TOUCH_LAYOUT, TouchControls, TouchLayoutConfig, TouchLayoutMode } from './ui/TouchControls';
import { SimpleButton, UI_PAL, c3, drawCard, mkButton, mkLabel, mkNode } from './ui/UiKit';

const { ccclass } = _decorator;

type AppMode = 'lobby' | 'tutorial' | 'battle' | 'spectate';

const DIFF_LABELS: Record<AIDifficulty, string> = {
    easy: '新手 AI',
    hard: '精英 AI',
    master: '宗师 FSM',
    neural: '绝境 RL',
};

@ccclass('GameApp')
export class GameApp extends Component {
    private arenaGfx!: Graphics;
    private renderer = new ArenaRenderer();
    private metrics!: ScreenMetrics;

    private mode: AppMode = 'lobby';
    private difficulty: AIDifficulty = 'neural';
    private showAIDebug = false;
    private showTouchPad = false;
    private touchLayout: TouchLayoutMode = 'joystick';
    private touchCfg: TouchLayoutConfig = { ...DEFAULT_TOUCH_LAYOUT };
    private playerBuff: TankBuffConfig = { ...DEFAULT_TANK_BUFF };

    // 仿真与控制器
    private engine: TankArenaEngine | null = null;
    private tutorial: TutorialManager | null = null;
    private aiControllers = new Map<number, TacticalAIController>();
    private transport = new LocalMatchTransport();
    private accumulator = 0;
    private pulseTime = 0;

    // 键盘状态
    private keys = new Set<KeyCode>();
    private keyFireQueued = false;

    // UI 层级节点
    private hudRoot!: Node;
    private overlayRoot!: Node;
    private touchControls!: TouchControls;

    // HUD 文本引用
    private headerTitleLb!: Label;
    private headerSubLb!: Label;
    private headerTimerLb!: Label;
    private scoreCardNode!: Node;
    private scoreRowNames: Label[] = [];
    private scoreRowStates: Label[] = [];
    private scoreRowVals: Label[] = [];
    private scoreSwatchGfx!: Graphics;
    private tutorialBannerNode!: Node;
    private tutorialTitleLb!: Label;
    private tutorialHintLb!: Label;
    private roundBannerNode!: Node;
    private roundBannerLb!: Label;
    private debugBtn!: SimpleButton;
    private touchBtn!: SimpleButton;

    protected onLoad(): void {
        this.arenaGfx = this.node.getComponent(Graphics) || this.node.addComponent(Graphics);
        this.metrics = SafeAreaService.inst.measure();
        this.showTouchPad = this.metrics.isTouchDevice;
        const savedLayout = StorageService.inst.getString('touch_layout', 'joystick');
        this.touchLayout = savedLayout === 'split' ? 'split' : 'joystick';
        this.loadSavedSettings();

        this.hudRoot = mkNode('HudRoot', this.node, this.metrics.W, this.metrics.H, 0, 0);
        this.touchControls = new TouchControls(this.node, this.metrics.W, this.metrics.H, this.touchLayout);
        this.touchControls.applyConfig(this.touchCfg);
        this.overlayRoot = mkNode('OverlayRoot', this.node, this.metrics.W, this.metrics.H, 0, 0);

        this.buildHud();
        this.bindKeyboard();
        view.on('canvas-resize', this.onResize, this);

        // 在大厅背景运行 4 辆宗师 AI 的实时演示对战，打开游戏即刻感受激烈弹射氛围！
        this.startBackgroundDemo();
        this.openLobby();
    }

    protected onDestroy(): void {
        input.off(Input.EventType.KEY_DOWN, this.onKeyDown, this);
        input.off(Input.EventType.KEY_UP, this.onKeyUp, this);
        view.off('canvas-resize', this.onResize, this);
    }

    private onResize(): void {
        this.metrics = SafeAreaService.inst.measure();
        this.touchControls.layout(this.metrics.W, this.metrics.H);
        this.layoutHud();
    }

    private bindKeyboard(): void {
        input.on(Input.EventType.KEY_DOWN, this.onKeyDown, this);
        input.on(Input.EventType.KEY_UP, this.onKeyUp, this);
    }

    private onKeyDown(e: EventKeyboard): void {
        this.keys.add(e.keyCode);
        if (e.keyCode === KeyCode.SPACE || e.keyCode === KeyCode.KEY_J || e.keyCode === KeyCode.ENTER) {
            this.keyFireQueued = true;
        }
        if (e.keyCode === KeyCode.KEY_V) {
            this.toggleAIDebug();
        }
        if (e.keyCode === KeyCode.ESCAPE && this.mode !== 'lobby') {
            this.openLobby();
        }
    }

    private onKeyUp(e: EventKeyboard): void {
        this.keys.delete(e.keyCode);
    }

    private buildHud(): void {
        const W = this.metrics.W;
        const H = this.metrics.H;

        this.headerTitleLb = mkLabel(this.hudRoot, 'TANK ARENA · 坦克对战', 22, UI_PAL.dark, -W * 0.5 + 150, H * 0.5 - 32, {
            bold: true,
            align: 'left',
        });
        this.headerSubLb = mkLabel(this.hudRoot, 'FREE-FOR-ALL · 目标 5 分', 17, UI_PAL.sub, -80, H * 0.5 - 32, {
            bold: true,
        });
        this.headerTimerLb = mkLabel(this.hudRoot, '0:00.0', 18, UI_PAL.dark, W * 0.5 - 305, H * 0.5 - 32, {
            bold: true,
            align: 'right',
        });

        // 右侧计分板卡片（致敬参考图右侧 SCORE 面板）
        this.scoreCardNode = mkNode('ScoreCard', this.hudRoot, 232, 238, W * 0.5 - 134, H * 0.5 - 196);
        const cardGfx = this.scoreCardNode.addComponent(Graphics);
        drawCard(cardGfx, 232, 238, UI_PAL.card, UI_PAL.border, 10);

        mkLabel(this.scoreCardNode, 'SCORE', 16, UI_PAL.dark, -70, 96, { bold: true, align: 'left' });
        mkLabel(this.scoreCardNode, '胜+1  平+0.5', 12, UI_PAL.muted, 48, 96, { align: 'right' });

        this.scoreSwatchGfx = mkNode('Swatches', this.scoreCardNode, 232, 200, 0, 0).addComponent(Graphics);
        this.scoreRowNames = [];
        this.scoreRowStates = [];
        this.scoreRowVals = [];

        for (let i = 0; i < 4; i++) {
            const ry = 54 - i * 44;
            const nameLb = mkLabel(this.scoreCardNode, DEFAULT_SLOTS[i].name, 16, UI_PAL.dark, -24, ry, {
                bold: true,
                align: 'left',
                maxW: 112,
            });
            const stateLb = mkLabel(this.scoreCardNode, 'LIVE', 12, UI_PAL.sub, 38, ry, { bold: true });
            const valLb = mkLabel(this.scoreCardNode, '0', 20, UI_PAL.dark, 88, ry, { bold: true, align: 'right', maxW: 54 });
            this.scoreRowNames.push(nameLb);
            this.scoreRowStates.push(stateLb);
            this.scoreRowVals.push(valLb);
        }

        // 右侧底部快捷功能按钮
        const rightX = W * 0.5 - 134;
        this.debugBtn = mkButton(
            this.hudRoot,
            'AI 弹道透视: 关',
            224,
            38,
            rightX,
            H * 0.5 - 348,
            () => this.toggleAIDebug(),
            { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 15 },
        );
        this.touchBtn = mkButton(
            this.hudRoot,
            this.getTouchBtnLabel(),
            224,
            38,
            rightX,
            H * 0.5 - 396,
            () => {
                // 三态循环：关闭 -> 摇杆模式 -> 分体双操(左移+右转射) -> 关闭
                if (!this.showTouchPad) {
                    this.showTouchPad = true;
                    this.touchLayout = 'joystick';
                } else if (this.touchLayout === 'joystick') {
                    this.touchLayout = 'split';
                } else {
                    this.showTouchPad = false;
                }
                this.touchControls.setMode(this.touchLayout);
                StorageService.inst.setString('touch_layout', this.touchLayout);
                this.touchBtn.label.string = this.getTouchBtnLabel();
                this.syncTouchVisibility();
            },
            { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 14 },
        );
        mkButton(
            this.hudRoot,
            '返回大厅 (ESC)',
            224,
            40,
            rightX,
            H * 0.5 - 448,
            () => this.openLobby(),
            { fill: UI_PAL.dark, textColor: [255, 255, 255], fontSize: 16 },
        );

        // 顶部教学提示浮条
        this.tutorialBannerNode = mkNode('TutorialBanner', this.hudRoot, 760, 82, -110, -H * 0.5 + 56);
        const tbGfx = this.tutorialBannerNode.addComponent(Graphics);
        drawCard(tbGfx, 760, 82, [255, 251, 235], UI_PAL.amber, 12);
        this.tutorialTitleLb = mkLabel(this.tutorialBannerNode, '教学 1/4', 19, UI_PAL.amber, -260, 18, {
            bold: true,
            align: 'left',
            maxW: 320,
        });
        this.tutorialHintLb = mkLabel(this.tutorialBannerNode, '', 15, UI_PAL.dark, -30, -14, {
            align: 'left',
            maxW: 540,
        });
        mkButton(
            this.tutorialBannerNode,
            '跳过教学',
            112,
            38,
            306,
            0,
            () => {
                StorageService.inst.setBool('tutorial_done', true);
                this.startArenaMatch('battle');
            },
            { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 15 },
        );
        this.tutorialBannerNode.active = false;

        // 回合结算横幅
        this.roundBannerNode = mkNode('RoundBanner', this.hudRoot, 420, 74, -120, 0);
        const rbGfx = this.roundBannerNode.addComponent(Graphics);
        drawCard(rbGfx, 420, 74, UI_PAL.dark, [255, 255, 255], 14);
        this.roundBannerLb = mkLabel(this.roundBannerNode, '', 24, [255, 255, 255], 0, 0, { bold: true });
        this.roundBannerNode.active = false;

        this.layoutHud();
    }

    private layoutHud(): void {
        const W = this.metrics.W;
        const H = this.metrics.H;
        const ut = this.hudRoot.getComponent(UITransform);
        if (ut) ut.setContentSize(W, H);
        this.headerTitleLb.node.setPosition(-W * 0.5 + 152, H * 0.5 - 32, 0);
        this.headerSubLb.node.setPosition(-90, H * 0.5 - 32, 0);
        this.headerTimerLb.node.setPosition(W * 0.5 - 305, H * 0.5 - 32, 0);
        this.scoreCardNode.setPosition(W * 0.5 - 134, H * 0.5 - 196, 0);
    }

    private getTouchBtnLabel(): string {
        if (!this.showTouchPad) return '触屏操控: 关';
        return this.touchLayout === 'split' ? '触屏: 双摇杆(左移右瞄)' : '触屏: 单摇杆';
    }

    private toggleAIDebug(): void {
        this.showAIDebug = !this.showAIDebug;
        this.debugBtn.label.string = this.showAIDebug ? 'AI 弹道透视: 开' : 'AI 弹道透视: 关';
    }

    private syncTouchVisibility(): void {
        const playable = this.mode === 'battle' || this.mode === 'tutorial';
        this.touchControls.setVisible(playable && this.showTouchPad);
    }

    private clearOverlay(): void {
        this.overlayRoot.removeAllChildren();
    }

    private startBackgroundDemo(): void {
        const slots: TankSlotConfig[] = DEFAULT_SLOTS.map((s) => ({
            ...s,
            name: s.id === 0 ? '红鹰 AI' : s.name,
            controller: 'ai',
            difficulty: 'master',
        }));
        this.initMatch(slots, 99);
    }

    private initMatch(slots: TankSlotConfig[], targetScore: number = ARENA_DEFAULTS.targetScore): void {
        const seed = (Date.now() ^ 0x5a5a1234) >>> 0;
        this.engine = new TankArenaEngine({ seed, slots, targetScore });
        this.aiControllers.clear();
        for (const s of slots) {
            if (s.controller === 'ai') {
                this.aiControllers.set(s.id, new TacticalAIController(s.id, s.difficulty));
            }
        }
        this.transport.reset();
        this.accumulator = 0;
    }

    private startTutorial(): void {
        this.clearOverlay();
        this.mode = 'tutorial';
        this.tutorial = new TutorialManager();
        this.engine = this.tutorial.engine;
        this.hudRoot.active = true;
        this.scoreCardNode.active = false;
        this.tutorialBannerNode.active = true;
        this.roundBannerNode.active = false;
        this.syncTouchVisibility();
    }

    private loadSavedSettings(): void {
        try {
            const rawBuff = StorageService.inst.getString('player_buff', '');
            if (rawBuff) this.playerBuff = { ...DEFAULT_TANK_BUFF, ...JSON.parse(rawBuff) };
        } catch {
            this.playerBuff = { ...DEFAULT_TANK_BUFF };
        }
        try {
            const rawTouch = StorageService.inst.getString('touch_cfg', '');
            if (rawTouch) {
                this.touchCfg = { ...DEFAULT_TOUCH_LAYOUT, ...JSON.parse(rawTouch) };
                this.touchLayout = this.touchCfg.mode;
            } else {
                this.touchCfg = { ...DEFAULT_TOUCH_LAYOUT, mode: this.touchLayout };
            }
        } catch {
            this.touchCfg = { ...DEFAULT_TOUCH_LAYOUT, mode: this.touchLayout };
        }
    }

    private saveSettings(): void {
        StorageService.inst.setString('player_buff', JSON.stringify(this.playerBuff));
        StorageService.inst.setString('touch_cfg', JSON.stringify(this.touchCfg));
        StorageService.inst.setString('touch_layout', this.touchCfg.mode);
    }

    private startArenaMatch(mode: 'battle' | 'spectate'): void {
        this.clearOverlay();
        this.mode = mode;
        this.tutorial = null;
        const slots: TankSlotConfig[] = DEFAULT_SLOTS.map((s) => ({
            ...s,
            name: mode === 'spectate' && s.id === 0 ? '红鹰 AI' : s.name,
            controller: mode === 'battle' && s.id === 0 ? 'human' : 'ai',
            difficulty: this.difficulty,
            buff: mode === 'battle' && s.id === 0 ? { ...this.playerBuff } : undefined,
        }));
        this.initMatch(slots, ARENA_DEFAULTS.targetScore);
        this.hudRoot.active = true;
        this.scoreCardNode.active = true;
        this.tutorialBannerNode.active = false;
        this.roundBannerNode.active = false;
        this.syncTouchVisibility();
    }

    private openLobby(): void {
        this.mode = 'lobby';
        this.tutorial = null;
        this.hudRoot.active = false;
        this.touchControls.setVisible(false);
        this.clearOverlay();
        this.startBackgroundDemo();

        const W = this.metrics.W;
        const H = this.metrics.H;

        // 半透明柔和遮罩，能看到背景 4 辆宗师 AI 实时弹射激战
        const mask = mkNode('Mask', this.overlayRoot, W, H, 0, 0);
        mask.addComponent(BlockInputEvents);
        const mg = mask.addComponent(Graphics);
        mg.fillColor = c3([244, 246, 249], 195);
        mg.rect(-W * 0.5, -H * 0.5, W, H);
        mg.fill();

        // 主卡片
        const panel = mkNode('LobbyCard', this.overlayRoot, 560, 520, 0, 0);
        const pg = panel.addComponent(Graphics);
        drawCard(pg, 560, 520, UI_PAL.card, UI_PAL.dark, 18);

        mkLabel(panel, 'TANK ARENA', 42, UI_PAL.dark, 0, 206, { bold: true });
        mkLabel(panel, '2D 极简迷宫坦克大战 · 纯状态机宗师 AI 对决', 17, UI_PAL.sub, 0, 162, { bold: true });
        mkLabel(panel, '规则：4 坦克混战 · 墙壁反弹 · 单发致命 · 玩家与 AI 100% 同数值', 14, UI_PAL.muted, 0, 134);

        // 难度选择器（4 档：新手 / 精英 / 宗师FSM / 绝境RL）
        mkLabel(panel, 'AI 对手强度（数值 100% 相同，仅决策算法分级）', 14, UI_PAL.sub, 0, 92, { bold: true });
        const diffKeys: AIDifficulty[] = ['easy', 'hard', 'master', 'neural'];
        const diffBtns: SimpleButton[] = [];
        const refreshDiffStyles = () => {
            diffKeys.forEach((k, idx) => {
                const active = this.difficulty === k;
                diffBtns[idx].setStyle(
                    active ? (k === 'neural' ? UI_PAL.red : UI_PAL.dark) : UI_PAL.slateBtn,
                    active ? [255, 255, 255] : UI_PAL.dark,
                    active ? (k === 'neural' ? UI_PAL.red : UI_PAL.dark) : UI_PAL.border,
                );
            });
        };
        diffKeys.forEach((k, idx) => {
            const bx = -183 + idx * 122;
            const btn = mkButton(
                panel,
                DIFF_LABELS[k],
                114,
                40,
                bx,
                50,
                () => {
                    this.difficulty = k;
                    refreshDiffStyles();
                },
                { fontSize: 14 },
            );
            diffBtns.push(btn);
        });
        refreshDiffStyles();

        const tutDone = StorageService.inst.getBool('tutorial_done', false);

        if (!tutDone) {
            mkButton(
                panel,
                '开始新手教学（推荐首次体验）',
                420,
                54,
                0,
                -22,
                () => this.startTutorial(),
                { fill: UI_PAL.red, textColor: [255, 255, 255], fontSize: 21 },
            );
            mkButton(
                panel,
                '直接挑战 4 坦克 AI 混战',
                420,
                48,
                0,
                -88,
                () => this.startArenaMatch('battle'),
                { fill: UI_PAL.dark, textColor: [255, 255, 255], fontSize: 19 },
            );
        } else {
            mkButton(
                panel,
                '开始 4 坦克 AI 混战',
                420,
                54,
                0,
                -22,
                () => this.startArenaMatch('battle'),
                { fill: UI_PAL.red, textColor: [255, 255, 255], fontSize: 21 },
            );
            mkButton(
                panel,
                '重温新手操作与反弹教学',
                420,
                48,
                0,
                -88,
                () => this.startTutorial(),
                { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 18 },
            );
        }

        mkButton(
            panel,
            '观战 4 宗师 AI 混战',
            202,
            44,
            -109,
            -152,
            () => this.startArenaMatch('spectate'),
            { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 16 },
        );
        mkButton(
            panel,
            '属性强化 & 按键设置',
            202,
            44,
            109,
            -152,
            () => this.openCustomizeModal(),
            { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.amber, fontSize: 15 },
        );

        mkLabel(
            panel,
            `键鼠：WASD / 方向键移动转向，空格开火  ·  手机：左下摇杆 + 右下开火  ·  v${APP_VERSION}`,
            12,
            UI_PAL.muted,
            0,
            -218,
            { maxW: 510 },
        );
    }

    private openCustomizeModal(): void {
        this.clearOverlay();
        const W = this.metrics.W;
        const H = this.metrics.H;
        const mask = mkNode('CustomMask', this.overlayRoot, W, H, 0, 0);
        mask.addComponent(BlockInputEvents);
        const mg = mask.addComponent(Graphics);
        mg.fillColor = c3([15, 23, 42], 125);
        mg.rect(-W * 0.5, -H * 0.5, W, H);
        mg.fill();

        const card = mkNode('CustomCard', this.overlayRoot, 560, 480, 0, 0);
        drawCard(card.addComponent(Graphics), 560, 480, UI_PAL.card, UI_PAL.dark, 16);

        mkLabel(card, '玩家属性强化 & 触屏布局设置', 23, UI_PAL.dark, 0, 198, { bold: true });

        const addStepper = (labelText: string, y: number, getVal: () => string, onDec: () => void, onInc: () => void) => {
            mkLabel(card, labelText, 16, UI_PAL.dark, -155, y, { bold: true, align: 'left', maxW: 200 });
            const valLb = mkLabel(card, getVal(), 17, UI_PAL.red, 92, y, { bold: true, maxW: 90 });
            mkButton(card, '−', 44, 34, 22, y, () => {
                onDec();
                valLb.string = getVal();
                this.saveSettings();
            }, { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 20 });
            mkButton(card, '+', 44, 34, 162, y, () => {
                onInc();
                valLb.string = getVal();
                this.saveSettings();
            }, { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 20 });
        };

        addStepper(
            '额外生命（命中几次死）',
            132,
            () => `${this.playerBuff.maxHp} 血`,
            () => { this.playerBuff.maxHp = Math.max(1, this.playerBuff.maxHp - 1); },
            () => { this.playerBuff.maxHp = Math.min(5, this.playerBuff.maxHp + 1); },
        );
        addStepper(
            '移动速度倍率',
            84,
            () => `${this.playerBuff.speedMul.toFixed(1)}x`,
            () => { this.playerBuff.speedMul = Math.max(1.0, Number((this.playerBuff.speedMul - 0.1).toFixed(1))); },
            () => { this.playerBuff.speedMul = Math.min(1.8, Number((this.playerBuff.speedMul + 0.1).toFixed(1))); },
        );
        addStepper(
            '旋转速度倍率',
            36,
            () => `${this.playerBuff.turnMul.toFixed(1)}x`,
            () => { this.playerBuff.turnMul = Math.max(1.0, Number((this.playerBuff.turnMul - 0.1).toFixed(1))); },
            () => { this.playerBuff.turnMul = Math.min(2.0, Number((this.playerBuff.turnMul + 0.1).toFixed(1))); },
        );
        addStepper(
            '射速 / 装弹倍率',
            -12,
            () => `${this.playerBuff.fireRateMul.toFixed(1)}x`,
            () => { this.playerBuff.fireRateMul = Math.max(1.0, Number((this.playerBuff.fireRateMul - 0.2).toFixed(1))); },
            () => { this.playerBuff.fireRateMul = Math.min(2.0, Number((this.playerBuff.fireRateMul + 0.2).toFixed(1))); },
        );
        addStepper(
            '触屏按钮缩放',
            -68,
            () => `${Math.round(this.touchCfg.scale * 100)}%`,
            () => {
                this.touchCfg.scale = Math.max(0.75, Number((this.touchCfg.scale - 0.1).toFixed(2)));
                this.touchControls.applyConfig(this.touchCfg);
            },
            () => {
                this.touchCfg.scale = Math.min(1.35, Number((this.touchCfg.scale + 0.1).toFixed(2)));
                this.touchControls.applyConfig(this.touchCfg);
            },
        );
        addStepper(
            '按钮操控模式',
            -118,
            () => (this.touchCfg.mode === 'split' ? '双摇杆(左移右瞄)' : '单摇杆'),
            () => {
                this.touchCfg.mode = this.touchCfg.mode === 'split' ? 'joystick' : 'split';
                this.touchLayout = this.touchCfg.mode;
                this.touchControls.applyConfig(this.touchCfg);
            },
            () => {
                this.touchCfg.mode = this.touchCfg.mode === 'split' ? 'joystick' : 'split';
                this.touchLayout = this.touchCfg.mode;
                this.touchControls.applyConfig(this.touchCfg);
            },
        );

        mkButton(card, '恢复公平默认', 168, 42, -104, -188, () => {
            this.playerBuff = { ...DEFAULT_TANK_BUFF };
            this.touchCfg = { ...DEFAULT_TOUCH_LAYOUT };
            this.touchLayout = this.touchCfg.mode;
            this.touchControls.applyConfig(this.touchCfg);
            this.saveSettings();
            this.openCustomizeModal();
        }, { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 16 });

        mkButton(card, '保存并返回', 168, 42, 104, -188, () => {
            this.saveSettings();
            this.openLobby();
        }, { fill: UI_PAL.dark, textColor: [255, 255, 255], fontSize: 16 });
    }

    private openOnlinePreviewModal(): void {
        this.clearOverlay();
        const W = this.metrics.W;
        const H = this.metrics.H;
        const mask = mkNode('OnlineMask', this.overlayRoot, W, H, 0, 0);
        mask.addComponent(BlockInputEvents);
        const mg = mask.addComponent(Graphics);
        mg.fillColor = c3([15, 23, 42], 120);
        mg.rect(-W * 0.5, -H * 0.5, W, H);
        mg.fill();

        const card = mkNode('OnlineCard', this.overlayRoot, 480, 320, 0, 0);
        drawCard(card.addComponent(Graphics), 480, 320, UI_PAL.card, UI_PAL.dark, 16);

        mkLabel(card, '4 人联机房间架构（开发中）', 24, UI_PAL.dark, 0, 108, { bold: true });
        mkLabel(
            card,
            '当前版本为纯单机 AI 体验版。核心引擎已采用 60Hz 确定性锁步帧同步协议（NetTransport.ts），4 个席位可自由混合「真人玩家 / 远程联机 / 本地 AI」。\n\n后续接入联机房间服后，无需改动任何物理与弹道代码即可开放微信好友开黑！',
            15,
            UI_PAL.sub,
            0,
            12,
            { maxW: 410 },
        );
        mkButton(
            card,
            '先打单机 AI 对决',
            220,
            46,
            0,
            -102,
            () => this.openLobby(),
            { fill: UI_PAL.dark, textColor: [255, 255, 255], fontSize: 18 },
        );
    }

    private openMatchResultModal(): void {
        if (!this.engine) return;
        this.clearOverlay();
        this.touchControls.setVisible(false);

        const W = this.metrics.W;
        const H = this.metrics.H;
        const mask = mkNode('ResultMask', this.overlayRoot, W, H, 0, 0);
        mask.addComponent(BlockInputEvents);
        const mg = mask.addComponent(Graphics);
        mg.fillColor = c3([15, 23, 42], 125);
        mg.rect(-W * 0.5, -H * 0.5, W, H);
        mg.fill();

        const card = mkNode('ResultCard', this.overlayRoot, 460, 360, 0, 0);
        drawCard(card.addComponent(Graphics), 460, 360, UI_PAL.card, UI_PAL.dark, 16);

        const winners = this.engine.matchWinnerIds
            .map((id) => this.engine!.tanks.find((t) => t.id === id)?.name || `P${id + 1}`)
            .join(' & ');
        const playerWon = this.mode === 'battle' && this.engine.matchWinnerIds.includes(0);

        mkLabel(card, playerWon ? '荣耀登顶 · 你战胜了宗师 AI！' : `本场冠军：${winners}`, 24, playerWon ? UI_PAL.green : UI_PAL.red, 0, 128, {
            bold: true,
        });

        const sorted = [...this.engine.tanks].sort((a, b) => (this.engine!.scores[b.id] || 0) - (this.engine!.scores[a.id] || 0));
        sorted.forEach((t, idx) => {
            const sc = this.engine!.scores[t.id] || 0;
            mkLabel(
                card,
                `#${idx + 1}  ${t.name}   —   ${sc} 分  (击毁 ${t.kills} / 阵亡 ${t.deaths})`,
                16,
                t.id === 0 ? UI_PAL.red : UI_PAL.dark,
                0,
                58 - idx * 36,
                { bold: idx === 0 },
            );
        });

        mkButton(
            card,
            '再来一场',
            180,
            46,
            -98,
            -118,
            () => this.startArenaMatch(this.mode === 'spectate' ? 'spectate' : 'battle'),
            { fill: UI_PAL.red, textColor: [255, 255, 255], fontSize: 18 },
        );
        mkButton(
            card,
            '返回大厅',
            180,
            46,
            98,
            -118,
            () => this.openLobby(),
            { fill: UI_PAL.slateBtn, textColor: UI_PAL.dark, border: UI_PAL.border, fontSize: 18 },
        );
    }

    private readLocalPlayerInput(tankAngle: number): TankInput {
        let move = 0;
        let turn = 0;
        if (this.keys.has(KeyCode.KEY_W) || this.keys.has(KeyCode.ARROW_UP)) move += 1;
        if (this.keys.has(KeyCode.KEY_S) || this.keys.has(KeyCode.ARROW_DOWN)) move -= 1;
        if (this.keys.has(KeyCode.KEY_A) || this.keys.has(KeyCode.ARROW_LEFT)) turn -= 1;
        if (this.keys.has(KeyCode.KEY_D) || this.keys.has(KeyCode.ARROW_RIGHT)) turn += 1;

        let fire =
            this.keyFireQueued ||
            this.keys.has(KeyCode.SPACE) ||
            this.keys.has(KeyCode.KEY_J) ||
            this.keys.has(KeyCode.ENTER);
        this.keyFireQueued = false;

        let aimAngle: number | undefined;
        let moveX: number | undefined;
        let moveY: number | undefined;
        if (this.showTouchPad && move === 0 && turn === 0) {
            const touchIn = this.touchControls.sampleInput(tankAngle);
            move = touchIn.move;
            turn = touchIn.turn;
            fire = fire || touchIn.fire;
            aimAngle = touchIn.aimAngle;
            moveX = touchIn.moveX;
            moveY = touchIn.moveY;
        }
        return { move, turn, fire, aimAngle, moveX, moveY };
    }

    protected update(dt: number): void {
        const clampedDt = Math.min(0.05, Math.max(0, dt));
        this.pulseTime += clampedDt;
        this.accumulator += clampedDt;

        const fixedDt = ARENA_DEFAULTS.fixedDt;
        let steps = 0;
        while (this.accumulator >= fixedDt && steps < 4) {
            this.accumulator -= fixedDt;
            steps++;
            this.stepSimulation(fixedDt);
        }

        const activeEngine = this.mode === 'tutorial' ? this.tutorial?.engine : this.engine;
        if (activeEngine) {
            this.renderer.render(this.arenaGfx, activeEngine, this.metrics.W, this.metrics.H, {
                showAIDebug: this.showAIDebug,
                tutorialPrompt: this.mode === 'tutorial' ? this.tutorial?.getPrompt() : null,
                pulseTime: this.pulseTime,
            });
            this.updateHud(activeEngine);
        }
    }

    private stepSimulation(dt: number): void {
        if (this.mode === 'tutorial' && this.tutorial) {
            const p0 = this.tutorial.engine.tanks[0];
            const inp = p0 ? this.readLocalPlayerInput(p0.angle) : EMPTY_INPUT;
            const res = this.tutorial.step(dt, inp);
            this.handleEvents(this.tutorial.engine);
            if (res.finishedAll) {
                StorageService.inst.setBool('tutorial_done', true);
                AudioService.inst.playChime();
                this.startArenaMatch('battle');
            }
            return;
        }

        if (!this.engine) return;
        const wasMatchOver = this.engine.roundPhase === 'match_over';
        const tick = this.engine.tickCount;

        for (const t of this.engine.tanks) {
            if (!t.alive) {
                this.transport.submitLocalInput(tick, t.id, EMPTY_INPUT);
                continue;
            }
            if (t.controller === 'human') {
                this.transport.submitLocalInput(tick, t.id, this.readLocalPlayerInput(t.angle));
            } else if (t.controller === 'ai') {
                const ai = this.aiControllers.get(t.id);
                this.transport.submitLocalInput(tick, t.id, ai ? ai.computeInput(this.engine) : EMPTY_INPUT);
            }
        }

        const frame = this.transport.pollFrame(tick) || {};
        this.engine.step(dt, frame);

        // 只在非大厅背景演示时播放音效
        if (this.mode !== 'lobby') {
            this.handleEvents(this.engine);
        } else {
            this.engine.drainEvents();
        }

        if (!wasMatchOver && this.engine.roundPhase === 'match_over' && this.mode !== 'lobby') {
            this.openMatchResultModal();
        }
    }

    private handleEvents(engine: TankArenaEngine): void {
        const events = engine.drainEvents();
        for (const ev of events) {
            if (ev.type === 'fire') AudioService.inst.playFire();
            else if (ev.type === 'bounce') AudioService.inst.playBounce();
            else if (ev.type === 'armor_hit') AudioService.inst.playArmorHit();
            else if (ev.type === 'kill' || ev.type === 'dummy_hit') AudioService.inst.playExplosion();
            else if (ev.type === 'waypoint' || ev.type === 'round_end' || ev.type === 'match_end') AudioService.inst.playChime();
        }
    }

    private updateHud(engine: TankArenaEngine): void {
        if (!this.hudRoot.active) return;

        // 计时器（如 0:12.4）
        const totalSec = engine.roundTime;
        const mins = Math.floor(totalSec / 60);
        const secs = (totalSec % 60).toFixed(1).padStart(4, '0');
        this.headerTimerLb.string = `${mins}:${secs}`;

        if (this.mode === 'tutorial' && this.tutorial) {
            const p = this.tutorial.getPrompt();
            this.headerSubLb.string = `新手训练营 · 步骤 ${p.stepIndex}/${p.totalSteps}`;
            this.tutorialTitleLb.string = p.completed ? `${p.title} ✔ 完成！` : p.title;
            const splitHints: Record<string, string> = {
                move: '左手按住/上下滑控制前进倒车，右手控制左右旋转，开进绿色光圈！',
                shoot: '右手旋转精准对准右侧标靶，点击右上【开火】摧毁它！',
                ricochet: '右手微调角度沿金色虚线朝上墙斜射，用墙壁反弹击毁墙后标靶（小心自伤！）',
                spar: '左手控制进退躲弹，右手旋转锁敌并开火，击败训练 AI 即可开战！',
            };
            this.tutorialHintLb.string = this.showTouchPad
                ? this.touchLayout === 'split'
                    ? splitHints[p.stage] || p.hintTouch
                    : p.hintTouch
                : p.hintDesktop;
            return;
        }

        this.headerSubLb.string =
            this.mode === 'spectate'
                ? `AI 巅峰观战 · 第 ${engine.roundIndex} 局 · 目标 ${engine.targetScore} 分`
                : `4 人混战 (${DIFF_LABELS[this.difficulty]}) · 第 ${engine.roundIndex} 局 · 目标 ${engine.targetScore} 分`;

        // 更新右侧计分板与色块
        this.scoreSwatchGfx.clear();
        for (let i = 0; i < 4; i++) {
            const t = engine.tanks[i];
            if (!t) continue;
            const ry = 54 - i * 44;
            this.scoreSwatchGfx.fillColor = c3(t.color, t.alive ? 255 : 90);
            this.scoreSwatchGfx.roundRect(-102, ry - 9, 18, 18, 4);
            this.scoreSwatchGfx.fill();

            this.scoreRowNames[i].string = t.name;
            this.scoreRowNames[i].color = c3(t.alive ? UI_PAL.dark : UI_PAL.muted);
            if (!t.alive) {
                this.scoreRowStates[i].string = 'KO';
                this.scoreRowStates[i].color = c3(UI_PAL.muted);
            } else if (this.showAIDebug && t.aiState) {
                this.scoreRowStates[i].string = t.aiState.slice(0, 5);
                this.scoreRowStates[i].color = c3(UI_PAL.blue);
            } else {
                this.scoreRowStates[i].string = t.controller === 'human' ? 'YOU' : 'AI';
                this.scoreRowStates[i].color = c3(t.controller === 'human' ? UI_PAL.red : UI_PAL.green);
            }
            const sc = engine.scores[t.id] || 0;
            this.scoreRowVals[i].string = Number.isInteger(sc) ? String(sc) : sc.toFixed(1);
        }

        // 回合结束横幅
        if (engine.roundPhase === 'round_over') {
            this.roundBannerNode.active = true;
            if (engine.lastRoundDraw) {
                this.roundBannerLb.string = '同归于尽 · 平局各得 +0.5 分';
            } else {
                const winId = engine.lastRoundWinnerIds[0];
                const wt = engine.tanks.find((t) => t.id === winId);
                this.roundBannerLb.string = `${wt ? wt.name : '胜者'} 拿下本局！(+1 分)`;
            }
        } else {
            this.roundBannerNode.active = false;
        }
    }
}
