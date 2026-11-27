/**
 * 移动端 / 微信小游戏触屏控制器（支持双布局随时切换）
 *
 * 布局 1 - 'joystick'（单摇杆模式）：
 *   左下虚拟摇杆（自动平滑转向并前进） + 右下大号开火键
 *
 * 布局 2 - 'split'（分体双操模式）：
 *   左手前进/倒车滑槽（支持点按或上下滑动无缝切换前进与倒车） +
 *   右手左转/右转微调区（支持点按或左右滑动精准微调炮口反弹角）+ 右手开火键
 *
 * 公平性约束：两种布局均只输出标准 TankInput { move, turn, fire }，严格受 TANK_STATS 约束。
 */
import { Color, EventTouch, Graphics, Node, UITransform, Vec2, Vec3 } from 'cc';
import { TankInput } from '../GameTypes';
import { normalizeAngle } from '../game/Ballistics';
import { mkLabel, mkNode, UI_PAL } from './UiKit';

export type TouchLayoutMode = 'joystick' | 'split';

export interface TouchLayoutConfig {
    mode: TouchLayoutMode;
    /** 按钮整体缩放 [0.75..1.35] */
    scale: number;
    /** 水平边距偏移（正值往内收，负值靠边） */
    edgeInsetX: number;
    /** 底部抬高偏移 (px) */
    bottomLiftY: number;
    /** 左右手镜像互换 */
    mirrored: boolean;
}

export const DEFAULT_TOUCH_LAYOUT: Readonly<TouchLayoutConfig> = Object.freeze({
    mode: 'joystick',
    scale: 1.0,
    edgeInsetX: 0,
    bottomLiftY: 0,
    mirrored: false,
});

export class TouchControls {
    public readonly root: Node;
    private layoutMode: TouchLayoutMode = 'joystick';
    private cfg: TouchLayoutConfig = { ...DEFAULT_TOUCH_LAYOUT };
    private lastScreenW = 1280;
    private lastScreenH = 720;

    // 布局 1：摇杆组
    private joyGroup: Node;
    private joyZone: Node;
    private joyGfx: Graphics;
    private joyFireBtn: Node;
    private joyFireGfx: Graphics;

    // 布局 2：分体双操组（左手移动 + 右手旋转与开火）
    private splitGroup: Node;
    private movePad: Node;
    private moveGfx: Graphics;
    private turnPad: Node;
    private turnGfx: Graphics;
    private splitFireBtn: Node;
    private splitFireGfx: Graphics;

    // 摇杆状态
    private joyTouchId: number | null = null;
    private joyKnob = new Vec2(0, 0);
    private readonly joyRadius = 64;
    private stickVec = new Vec2(0, 0);

    // 分体双操状态（独立多点触控 ID）
    private moveTouchId: number | null = null;
    private turnTouchId: number | null = null;
    private splitMoveVal = 0; // [-1, 1]
    private splitTurnVal = 0; // [-1, 1]

    // 通用开火状态
    private fireTouchId: number | null = null;
    private fireHeld = false;
    private fireQueued = false;

    constructor(parent: Node, screenW: number, screenH: number, initialMode: TouchLayoutMode = 'joystick') {
        this.root = mkNode('TouchControls', parent, screenW, screenH, 0, 0);
        this.layoutMode = initialMode;

        // ---------- 布局 1：单摇杆 ----------
        this.joyGroup = mkNode('JoyGroup', this.root, screenW, screenH, 0, 0);
        this.joyZone = mkNode('JoyZone', this.joyGroup, 240, 240, -screenW * 0.5 + 132, -screenH * 0.5 + 124);
        this.joyGfx = this.joyZone.addComponent(Graphics);

        this.joyFireBtn = mkNode('JoyFireBtn', this.joyGroup, 116, 116, screenW * 0.5 - 110, -screenH * 0.5 + 112);
        this.joyFireGfx = this.joyFireBtn.addComponent(Graphics);
        mkLabel(this.joyFireBtn, '开火', 24, [255, 255, 255], 0, 10, { bold: true });
        mkLabel(this.joyFireBtn, 'FIRE', 13, [254, 226, 226], 0, -16, { bold: true });

        // ---------- 布局 2：分体双操（左手前后移动 + 右手左右旋转 & 开火） ----------
        this.splitGroup = mkNode('SplitGroup', this.root, screenW, screenH, 0, 0);

        // 左手前进/倒车竖向滑槽
        this.movePad = mkNode('MovePad', this.splitGroup, 118, 220, -screenW * 0.5 + 94, -screenH * 0.5 + 138);
        this.moveGfx = this.movePad.addComponent(Graphics);
        mkLabel(this.movePad, '▲ 前进', 18, UI_PAL.dark, 0, 56, { bold: true });
        mkLabel(this.movePad, '▼ 倒车', 18, UI_PAL.dark, 0, -56, { bold: true });

        // 右手左右旋转横向滑槽
        this.turnPad = mkNode('TurnPad', this.splitGroup, 232, 102, screenW * 0.5 - 148, -screenH * 0.5 + 78);
        this.turnGfx = this.turnPad.addComponent(Graphics);
        mkLabel(this.turnPad, '↺ 左转', 18, UI_PAL.dark, -58, 0, { bold: true });
        mkLabel(this.turnPad, '右转 ↻', 18, UI_PAL.dark, 58, 0, { bold: true });

        // 右手开火按钮（位于旋转键正上方偏右，拇指轻松兼顾旋转与射击）
        this.splitFireBtn = mkNode('SplitFireBtn', this.splitGroup, 112, 112, screenW * 0.5 - 98, -screenH * 0.5 + 200);
        this.splitFireGfx = this.splitFireBtn.addComponent(Graphics);
        mkLabel(this.splitFireBtn, '开火', 23, [255, 255, 255], 0, 10, { bold: true });
        mkLabel(this.splitFireBtn, 'FIRE', 12, [254, 226, 226], 0, -15, { bold: true });

        this.bindEvents();
        this.setMode(initialMode);
        this.redrawAll();
    }

    public getMode(): TouchLayoutMode {
        return this.layoutMode;
    }

    public setMode(mode: TouchLayoutMode): void {
        this.layoutMode = mode;
        this.cfg.mode = mode;
        this.reset();
        this.joyGroup.active = mode === 'joystick';
        this.splitGroup.active = mode === 'split';
    }

    public applyConfig(cfg: Partial<TouchLayoutConfig>): void {
        this.cfg = {
            ...this.cfg,
            ...cfg,
            scale: Math.max(0.75, Math.min(1.35, cfg.scale ?? this.cfg.scale)),
            edgeInsetX: Math.max(-24, Math.min(120, cfg.edgeInsetX ?? this.cfg.edgeInsetX)),
            bottomLiftY: Math.max(-16, Math.min(100, cfg.bottomLiftY ?? this.cfg.bottomLiftY)),
        };
        this.setMode(this.cfg.mode);
        this.layout(this.lastScreenW, this.lastScreenH);
    }

    public layout(screenW: number, screenH: number): void {
        this.lastScreenW = screenW;
        this.lastScreenH = screenH;
        for (const n of [this.root, this.joyGroup, this.splitGroup]) {
            const ut = n.getComponent(UITransform);
            if (ut) ut.setContentSize(screenW, screenH);
        }
        const s = this.cfg.scale;
        const insetX = this.cfg.edgeInsetX;
        const liftY = this.cfg.bottomLiftY;
        const sign = this.cfg.mirrored ? -1 : 1;

        const leftX = (-screenW * 0.5 + 132 + insetX) * sign;
        const rightX = (screenW * 0.5 - 110 - insetX) * sign;
        this.joyZone.setPosition(leftX, -screenH * 0.5 + 124 + liftY, 0);
        this.joyFireBtn.setPosition(rightX, -screenH * 0.5 + 112 + liftY, 0);
        this.joyZone.setScale(new Vec3(s, s, 1));
        this.joyFireBtn.setScale(new Vec3(s, s, 1));

        const moveX = (-screenW * 0.5 + 94 + insetX) * sign;
        const turnX = (screenW * 0.5 - 148 - insetX) * sign;
        const sFireX = (screenW * 0.5 - 98 - insetX) * sign;
        this.movePad.setPosition(moveX, -screenH * 0.5 + 138 + liftY, 0);
        this.turnPad.setPosition(turnX, -screenH * 0.5 + 78 + liftY, 0);
        this.splitFireBtn.setPosition(sFireX, -screenH * 0.5 + 200 + liftY, 0);
        this.movePad.setScale(new Vec3(s, s, 1));
        this.turnPad.setScale(new Vec3(s, s, 1));
        this.splitFireBtn.setScale(new Vec3(s, s, 1));
    }

    public setVisible(visible: boolean): void {
        this.root.active = visible;
        if (!visible) this.reset();
    }

    public reset(): void {
        this.joyTouchId = null;
        this.moveTouchId = null;
        this.turnTouchId = null;
        this.fireTouchId = null;
        this.stickVec.set(0, 0);
        this.joyKnob.set(0, 0);
        this.splitMoveVal = 0;
        this.splitTurnVal = 0;
        this.fireHeld = false;
        this.fireQueued = false;
        this.redrawAll();
    }

    public sampleInput(tankAngleWorld: number): TankInput {
        const fire = this.fireHeld || this.fireQueued;
        this.fireQueued = false;

        if (this.layoutMode === 'split') {
            return {
                move: this.splitMoveVal,
                turn: this.splitTurnVal,
                fire,
            };
        }

        const mag = Math.hypot(this.stickVec.x, this.stickVec.y);
        if (mag < 0.16) {
            return { move: 0, turn: 0, fire };
        }
        const targetAngle = Math.atan2(-this.stickVec.y, this.stickVec.x);
        const diff = normalizeAngle(targetAngle - tankAngleWorld);
        const turn = Math.abs(diff) < 0.08 ? 0 : Math.max(-1, Math.min(1, diff * 2.4));

        let move = 0;
        if (Math.abs(diff) < 1.1) {
            move = Math.min(1, mag * 1.15) * Math.max(0.25, Math.cos(diff));
        } else if (Math.abs(diff) > 2.35 && mag < 0.72) {
            move = -0.7;
        }
        return { move, turn, fire };
    }

    private bindEvents(): void {
        // 1. 摇杆事件
        const updateStick = (e: EventTouch) => {
            const uiPos = e.getUILocation();
            const ut = this.joyZone.getComponent(UITransform);
            if (!ut) return;
            const local = ut.convertToNodeSpaceAR({ x: uiPos.x, y: uiPos.y, z: 0 } as any);
            const d = Math.hypot(local.x, local.y);
            const clamped = Math.min(d, this.joyRadius);
            const nx = d > 1e-4 ? local.x / d : 0;
            const ny = d > 1e-4 ? local.y / d : 0;
            this.joyKnob.set(nx * clamped, ny * clamped);
            this.stickVec.set((nx * clamped) / this.joyRadius, (ny * clamped) / this.joyRadius);
            this.redrawJoy();
        };
        this.joyZone.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            if (this.joyTouchId !== null) return;
            this.joyTouchId = e.getID();
            updateStick(e);
        });
        this.joyZone.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
            if (e.getID() !== this.joyTouchId) return;
            updateStick(e);
        });
        const endJoy = (e: EventTouch) => {
            if (e.getID() !== this.joyTouchId) return;
            this.joyTouchId = null;
            this.joyKnob.set(0, 0);
            this.stickVec.set(0, 0);
            this.redrawJoy();
        };
        this.joyZone.on(Node.EventType.TOUCH_END, endJoy);
        this.joyZone.on(Node.EventType.TOUCH_CANCEL, endJoy);

        // 2. 分体双操：左手前进/倒车
        const updateSplitMove = (e: EventTouch) => {
            const uiPos = e.getUILocation();
            const ut = this.movePad.getComponent(UITransform);
            if (!ut) return;
            const local = ut.convertToNodeSpaceAR({ x: uiPos.x, y: uiPos.y, z: 0 } as any);
            if (Math.abs(local.y) < 12) this.splitMoveVal = 0;
            else this.splitMoveVal = Math.max(-1, Math.min(1, local.y / 68));
            this.redrawMovePad();
        };
        this.movePad.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            e.propagationStopped = true;
            if (this.moveTouchId !== null) return;
            this.moveTouchId = e.getID();
            updateSplitMove(e);
        });
        this.movePad.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
            if (e.getID() !== this.moveTouchId) return;
            updateSplitMove(e);
        });
        const endMove = (e: EventTouch) => {
            if (e.getID() !== this.moveTouchId) return;
            this.moveTouchId = null;
            this.splitMoveVal = 0;
            this.redrawMovePad();
        };
        this.movePad.on(Node.EventType.TOUCH_END, endMove);
        this.movePad.on(Node.EventType.TOUCH_CANCEL, endMove);

        // 3. 分体双操：右手左右旋转
        const updateSplitTurn = (e: EventTouch) => {
            const uiPos = e.getUILocation();
            const ut = this.turnPad.getComponent(UITransform);
            if (!ut) return;
            const local = ut.convertToNodeSpaceAR({ x: uiPos.x, y: uiPos.y, z: 0 } as any);
            if (Math.abs(local.x) < 12) this.splitTurnVal = 0;
            else this.splitTurnVal = Math.max(-1, Math.min(1, local.x / 72));
            this.redrawTurnPad();
        };
        this.turnPad.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            e.propagationStopped = true;
            if (this.turnTouchId !== null) return;
            this.turnTouchId = e.getID();
            updateSplitTurn(e);
        });
        this.turnPad.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
            if (e.getID() !== this.turnTouchId) return;
            updateSplitTurn(e);
        });
        const endTurn = (e: EventTouch) => {
            if (e.getID() !== this.turnTouchId) return;
            this.turnTouchId = null;
            this.splitTurnVal = 0;
            this.redrawTurnPad();
        };
        this.turnPad.on(Node.EventType.TOUCH_END, endTurn);
        this.turnPad.on(Node.EventType.TOUCH_CANCEL, endTurn);

        // 4. 开火键（两套布局复用事件绑定）
        const bindFire = (btn: Node, gfx: Graphics, radius: number) => {
            btn.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
                e.propagationStopped = true;
                this.fireTouchId = e.getID();
                this.fireHeld = true;
                this.fireQueued = true;
                this.redrawFire(gfx, radius, true);
            });
            const endF = (e: EventTouch) => {
                if (e.getID() !== this.fireTouchId) return;
                this.fireTouchId = null;
                this.fireHeld = false;
                this.redrawFire(gfx, radius, false);
            };
            btn.on(Node.EventType.TOUCH_END, endF);
            btn.on(Node.EventType.TOUCH_CANCEL, endF);
        };
        bindFire(this.joyFireBtn, this.joyFireGfx, 52);
        bindFire(this.splitFireBtn, this.splitFireGfx, 50);
    }

    private redrawAll(): void {
        this.redrawJoy();
        this.redrawMovePad();
        this.redrawTurnPad();
        this.redrawFire(this.joyFireGfx, 52, this.fireHeld);
        this.redrawFire(this.splitFireGfx, 50, this.fireHeld);
    }

    private redrawJoy(): void {
        const g = this.joyGfx;
        g.clear();
        g.fillColor = new Color(15, 23, 42, 26);
        g.circle(0, 0, this.joyRadius);
        g.fill();
        g.strokeColor = new Color(30, 41, 59, 105);
        g.lineWidth = 2.5;
        g.circle(0, 0, this.joyRadius);
        g.stroke();

        g.fillColor = new Color(30, 41, 59, 175);
        g.circle(this.joyKnob.x, this.joyKnob.y, 26);
        g.fill();
        g.strokeColor = new Color(255, 255, 255, 220);
        g.lineWidth = 2.5;
        g.circle(this.joyKnob.x, this.joyKnob.y, 26);
        g.stroke();
    }

    private redrawMovePad(): void {
        const g = this.moveGfx;
        g.clear();
        // 上半区（前进）
        g.fillColor = this.splitMoveVal > 0.15 ? new Color(22, 163, 74, 95) : new Color(255, 255, 255, 195);
        g.roundRect(-54, 6, 108, 98, 16);
        g.fill();
        g.strokeColor = new Color(30, 41, 59, 140);
        g.lineWidth = 2.5;
        g.roundRect(-54, 6, 108, 98, 16);
        g.stroke();
        // 下半区（倒车）
        g.fillColor = this.splitMoveVal < -0.15 ? new Color(217, 119, 6, 95) : new Color(255, 255, 255, 195);
        g.roundRect(-54, -104, 108, 98, 16);
        g.fill();
        g.strokeColor = new Color(30, 41, 59, 140);
        g.lineWidth = 2.5;
        g.roundRect(-54, -104, 108, 98, 16);
        g.stroke();
    }

    private redrawTurnPad(): void {
        const g = this.turnGfx;
        g.clear();
        // 左半区（左转）
        g.fillColor = this.splitTurnVal < -0.15 ? new Color(37, 99, 235, 95) : new Color(255, 255, 255, 195);
        g.roundRect(-114, -48, 108, 96, 16);
        g.fill();
        g.strokeColor = new Color(30, 41, 59, 140);
        g.lineWidth = 2.5;
        g.roundRect(-114, -48, 108, 96, 16);
        g.stroke();
        // 右半区（右转）
        g.fillColor = this.splitTurnVal > 0.15 ? new Color(37, 99, 235, 95) : new Color(255, 255, 255, 195);
        g.roundRect(6, -48, 108, 96, 16);
        g.fill();
        g.strokeColor = new Color(30, 41, 59, 140);
        g.lineWidth = 2.5;
        g.roundRect(6, -48, 108, 96, 16);
        g.stroke();
    }

    private redrawFire(g: Graphics, baseR: number, pressed: boolean): void {
        g.clear();
        const r = pressed ? baseR - 4 : baseR;
        g.fillColor = new Color(UI_PAL.red[0], UI_PAL.red[1], UI_PAL.red[2], pressed ? 245 : 215);
        g.circle(0, 0, r);
        g.fill();
        g.strokeColor = new Color(255, 255, 255, 230);
        g.lineWidth = 3;
        g.circle(0, 0, r);
        g.stroke();
    }
}
