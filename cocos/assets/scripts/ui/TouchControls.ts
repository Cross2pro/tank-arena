/**
 * 移动端 / 微信小游戏触屏虚拟摇杆与开火按钮
 *
 * 公平性约束：虚拟摇杆不会让坦克瞬时转向，而是将摇杆目标方向换算为标准
 * TankInput { move, turn, fire }，严格受 TANK_STATS.turnSpeed 与 forwardSpeed 约束。
 */
import { Color, EventTouch, Graphics, Node, UITransform, Vec2 } from 'cc';
import { TankInput } from '../GameTypes';
import { normalizeAngle } from '../game/Ballistics';
import { mkLabel, mkNode, UI_PAL } from './UiKit';

export class TouchControls {
    public readonly root: Node;
    private joyZone: Node;
    private joyGfx: Graphics;
    private fireBtn: Node;
    private fireGfx: Graphics;

    private joyTouchId: number | null = null;
    private fireTouchId: number | null = null;
    private joyCenter = new Vec2(0, 0);
    private joyKnob = new Vec2(0, 0);
    private readonly joyRadius = 64;
    private stickVec = new Vec2(0, 0);
    private fireHeld = false;
    private fireQueued = false;

    constructor(parent: Node, screenW: number, screenH: number) {
        this.root = mkNode('TouchControls', parent, screenW, screenH, 0, 0);

        // 左下角虚拟摇杆交互区
        this.joyZone = mkNode('JoyZone', this.root, 240, 240, -screenW * 0.5 + 140, -screenH * 0.5 + 130);
        this.joyGfx = this.joyZone.addComponent(Graphics);

        // 右下角开火按钮
        this.fireBtn = mkNode('FireBtn', this.root, 116, 116, screenW * 0.5 - 110, -screenH * 0.5 + 110);
        this.fireGfx = this.fireBtn.addComponent(Graphics);
        mkLabel(this.fireBtn, '开火', 24, [255, 255, 255], 0, 10, { bold: true });
        mkLabel(this.fireBtn, 'FIRE', 13, [254, 226, 226], 0, -16, { bold: true });

        this.bindEvents();
        this.redrawJoy();
        this.redrawFire(false);
    }

    public layout(screenW: number, screenH: number): void {
        const ut = this.root.getComponent(UITransform);
        if (ut) ut.setContentSize(screenW, screenH);
        this.joyZone.setPosition(-screenW * 0.5 + 132, -screenH * 0.5 + 124, 0);
        this.fireBtn.setPosition(screenW * 0.5 - 110, -screenH * 0.5 + 112, 0);
    }

    public setVisible(visible: boolean): void {
        this.root.active = visible;
        if (!visible) this.reset();
    }

    public reset(): void {
        this.joyTouchId = null;
        this.fireTouchId = null;
        this.stickVec.set(0, 0);
        this.joyKnob.set(0, 0);
        this.fireHeld = false;
        this.fireQueued = false;
        this.redrawJoy();
        this.redrawFire(false);
    }

    /** 将摇杆向量转为相对坦克当前朝向的标准公平输入 { move, turn, fire } */
    public sampleInput(tankAngleWorld: number): TankInput {
        const fire = this.fireHeld || this.fireQueued;
        this.fireQueued = false;

        const mag = Math.hypot(this.stickVec.x, this.stickVec.y);
        if (mag < 0.16) {
            return { move: 0, turn: 0, fire };
        }

        // 摇杆坐标 Y 向上，仿真世界坐标 Y 向下 -> 取反 Y 得到世界目标角
        const targetAngle = Math.atan2(-this.stickVec.y, this.stickVec.x);
        const diff = normalizeAngle(targetAngle - tankAngleWorld);
        const turn = Math.abs(diff) < 0.08 ? 0 : Math.max(-1, Math.min(1, diff * 2.4));

        let move = 0;
        if (Math.abs(diff) < 1.1) {
            move = Math.min(1, mag * 1.15) * Math.max(0.25, Math.cos(diff));
        } else if (Math.abs(diff) > 2.35 && mag < 0.72) {
            // 轻推反方向时可顺滑倒车
            move = -0.7;
        }
        return { move, turn, fire };
    }

    private bindEvents(): void {
        const updateStick = (e: EventTouch) => {
            const uiPos = e.getUILocation();
            const ut = this.joyZone.getComponent(UITransform);
            if (!ut) return;
            const local = ut.convertToNodeSpaceAR({ x: uiPos.x, y: uiPos.y, z: 0 } as any);
            const dx = local.x - this.joyCenter.x;
            const dy = local.y - this.joyCenter.y;
            const d = Math.hypot(dx, dy);
            const clamped = Math.min(d, this.joyRadius);
            const nx = d > 1e-4 ? dx / d : 0;
            const ny = d > 1e-4 ? dy / d : 0;
            this.joyKnob.set(this.joyCenter.x + nx * clamped, this.joyCenter.y + ny * clamped);
            this.stickVec.set((nx * clamped) / this.joyRadius, (ny * clamped) / this.joyRadius);
            this.redrawJoy();
        };

        this.joyZone.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            if (this.joyTouchId !== null) return;
            this.joyTouchId = e.getID();
            this.joyCenter.set(0, 0);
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

        this.fireBtn.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            e.propagationStopped = true;
            this.fireTouchId = e.getID();
            this.fireHeld = true;
            this.fireQueued = true;
            this.redrawFire(true);
        });
        const endFire = (e: EventTouch) => {
            if (e.getID() !== this.fireTouchId) return;
            this.fireTouchId = null;
            this.fireHeld = false;
            this.redrawFire(false);
        };
        this.fireBtn.on(Node.EventType.TOUCH_END, endFire);
        this.fireBtn.on(Node.EventType.TOUCH_CANCEL, endFire);
    }

    private redrawJoy(): void {
        const g = this.joyGfx;
        g.clear();
        // 外环底座
        g.fillColor = new Color(15, 23, 42, 26);
        g.circle(0, 0, this.joyRadius);
        g.fill();
        g.strokeColor = new Color(30, 41, 59, 105);
        g.lineWidth = 2.5;
        g.circle(0, 0, this.joyRadius);
        g.stroke();
        // 摇杆圆头
        g.fillColor = new Color(30, 41, 59, 175);
        g.circle(this.joyKnob.x, this.joyKnob.y, 26);
        g.fill();
        g.strokeColor = new Color(255, 255, 255, 220);
        g.lineWidth = 2.5;
        g.circle(this.joyKnob.x, this.joyKnob.y, 26);
        g.stroke();
    }

    private redrawFire(pressed: boolean): void {
        const g = this.fireGfx;
        g.clear();
        const r = pressed ? 48 : 52;
        g.fillColor = new Color(UI_PAL.red[0], UI_PAL.red[1], UI_PAL.red[2], pressed ? 245 : 215);
        g.circle(0, 0, r);
        g.fill();
        g.strokeColor = new Color(255, 255, 255, 230);
        g.lineWidth = 3;
        g.circle(0, 0, r);
        g.stroke();
    }
}
