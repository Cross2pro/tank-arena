/**
 * 移动端 / 微信小游戏触屏控制器（支持双摇杆与单摇杆随时切换）
 *
 * 布局 1 - 'split'（双摇杆模式，推荐默认）：
 *   左摇杆控制 360° 自由移动（moveX / moveY） +
 *   右摇杆控制炮口方向（aimAngle，指哪打哪立即瞬转） +
 *   独立射击键（FIRE）
 *
 * 布局 2 - 'joystick'（单摇杆模式）：
 *   左下虚拟摇杆（指哪打哪瞬转并前进） + 右下大号开火键
 */
import { Color, EventTouch, Graphics, Node, UITransform, Vec2, Vec3 } from 'cc';
import { TankInput } from '../GameTypes';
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
    mode: 'split',
    scale: 1.0,
    edgeInsetX: 0,
    bottomLiftY: 0,
    mirrored: false,
});

export class TouchControls {
    public readonly root: Node;
    private layoutMode: TouchLayoutMode = 'split';
    private cfg: TouchLayoutConfig = { ...DEFAULT_TOUCH_LAYOUT };
    private lastScreenW = 1280;
    private lastScreenH = 720;

    // 布局 1：单摇杆组
    private joyGroup: Node;
    private joyZone: Node;
    private joyGfx: Graphics;
    private joyFireBtn: Node;
    private joyFireGfx: Graphics;

    // 布局 2：双摇杆组（左移动摇杆 + 右方向摇杆 + 独立射击键）
    private splitGroup: Node;
    private moveJoyZone: Node;
    private moveJoyGfx: Graphics;
    private aimJoyZone: Node;
    private aimJoyGfx: Graphics;
    private splitFireBtn: Node;
    private splitFireGfx: Graphics;

    // 单摇杆状态
    private joyTouchId: number | null = null;
    private joyKnob = new Vec2(0, 0);
    private readonly joyRadius = 62;
    private stickVec = new Vec2(0, 0);

    // 双摇杆状态（完全独立的多点触控 ID）
    private moveTouchId: number | null = null;
    private moveKnob = new Vec2(0, 0);
    private moveStickVec = new Vec2(0, 0);

    private aimTouchId: number | null = null;
    private aimKnob = new Vec2(0, 0);
    private aimStickVec = new Vec2(0, 0);

    // 通用开火状态
    private fireTouchId: number | null = null;
    private fireHeld = false;
    private fireQueued = false;

    constructor(parent: Node, screenW: number, screenH: number, initialMode: TouchLayoutMode = 'split') {
        this.root = mkNode('TouchControls', parent, screenW, screenH, 0, 0);
        this.layoutMode = initialMode;

        // ---------- 布局 1：单摇杆 ----------
        this.joyGroup = mkNode('JoyGroup', this.root, screenW, screenH, 0, 0);
        this.joyZone = mkNode('JoyZone', this.joyGroup, 220, 220, -screenW * 0.5 + 132, -screenH * 0.5 + 124);
        this.joyGfx = this.joyZone.addComponent(Graphics);

        this.joyFireBtn = mkNode('JoyFireBtn', this.joyGroup, 116, 116, screenW * 0.5 - 110, -screenH * 0.5 + 112);
        this.joyFireGfx = this.joyFireBtn.addComponent(Graphics);
        mkLabel(this.joyFireBtn, '开火', 24, [255, 255, 255], 0, 10, { bold: true });
        mkLabel(this.joyFireBtn, 'FIRE', 13, [254, 226, 226], 0, -16, { bold: true });

        // ---------- 布局 2：双摇杆（左摇杆移动 + 右摇杆方向 + 独立射击键） ----------
        this.splitGroup = mkNode('SplitGroup', this.root, screenW, screenH, 0, 0);

        this.moveJoyZone = mkNode('MoveJoyZone', this.splitGroup, 220, 220, -screenW * 0.5 + 132, -screenH * 0.5 + 124);
        this.moveJoyGfx = this.moveJoyZone.addComponent(Graphics);
        mkLabel(this.moveJoyZone, '移动', 15, [22, 101, 52], 0, -82, { bold: true });

        this.aimJoyZone = mkNode('AimJoyZone', this.splitGroup, 220, 220, screenW * 0.5 - 230, -screenH * 0.5 + 124);
        this.aimJoyGfx = this.aimJoyZone.addComponent(Graphics);
        mkLabel(this.aimJoyZone, '方向', 15, [29, 78, 216], 0, -82, { bold: true });

        this.splitFireBtn = mkNode('SplitFireBtn', this.splitGroup, 112, 112, screenW * 0.5 - 92, -screenH * 0.5 + 220);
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

        const moveX = (-screenW * 0.5 + 132 + insetX) * sign;
        const aimX = (screenW * 0.5 - 230 - insetX) * sign;
        const sFireX = (screenW * 0.5 - 92 - insetX) * sign;
        this.moveJoyZone.setPosition(moveX, -screenH * 0.5 + 124 + liftY, 0);
        this.aimJoyZone.setPosition(aimX, -screenH * 0.5 + 124 + liftY, 0);
        this.splitFireBtn.setPosition(sFireX, -screenH * 0.5 + 220 + liftY, 0);
        this.moveJoyZone.setScale(new Vec3(s, s, 1));
        this.aimJoyZone.setScale(new Vec3(s, s, 1));
        this.splitFireBtn.setScale(new Vec3(s, s, 1));
    }

    public setVisible(visible: boolean): void {
        this.root.active = visible;
        if (!visible) this.reset();
    }

    public reset(): void {
        this.joyTouchId = null;
        this.moveTouchId = null;
        this.aimTouchId = null;
        this.fireTouchId = null;
        this.stickVec.set(0, 0);
        this.joyKnob.set(0, 0);
        this.moveStickVec.set(0, 0);
        this.moveKnob.set(0, 0);
        this.aimStickVec.set(0, 0);
        this.aimKnob.set(0, 0);
        this.fireHeld = false;
        this.fireQueued = false;
        this.redrawAll();
    }

    public sampleInput(_tankAngleWorld: number): TankInput {
        const fire = this.fireHeld || this.fireQueued;
        this.fireQueued = false;

        if (this.layoutMode === 'split') {
            const moveMag = Math.hypot(this.moveStickVec.x, this.moveStickVec.y);
            let moveX = 0;
            let moveY = 0;
            if (moveMag >= 0.12) {
                const gain = Math.min(1, moveMag * 1.15);
                moveX = (this.moveStickVec.x / moveMag) * gain;
                // Cocos UI Y 轴向上，世界坐标 Y 轴向下
                moveY = (-this.moveStickVec.y / moveMag) * gain;
            }
            const aimMag = Math.hypot(this.aimStickVec.x, this.aimStickVec.y);
            const aimAngle = aimMag >= 0.12 ? Math.atan2(-this.aimStickVec.y, this.aimStickVec.x) : undefined;
            return {
                move: 0,
                turn: 0,
                fire,
                moveX,
                moveY,
                aimAngle,
            };
        }

        const mag = Math.hypot(this.stickVec.x, this.stickVec.y);
        if (mag < 0.14) {
            return { move: 0, turn: 0, fire };
        }
        const aimAngle = Math.atan2(-this.stickVec.y, this.stickVec.x);
        const move = mag < 0.22 ? 0 : Math.min(1, (mag - 0.18) / 0.65);
        return { move, turn: 0, fire, aimAngle };
    }

    private bindStick(
        zone: Node,
        getId: () => number | null,
        setId: (id: number | null) => void,
        knob: Vec2,
        vec: Vec2,
        redraw: () => void,
    ): void {
        const update = (e: EventTouch) => {
            const uiPos = e.getUILocation();
            const ut = zone.getComponent(UITransform);
            if (!ut) return;
            const local = ut.convertToNodeSpaceAR({ x: uiPos.x, y: uiPos.y, z: 0 } as any);
            const d = Math.hypot(local.x, local.y);
            const clamped = Math.min(d, this.joyRadius);
            const nx = d > 1e-4 ? local.x / d : 0;
            const ny = d > 1e-4 ? local.y / d : 0;
            knob.set(nx * clamped, ny * clamped);
            vec.set((nx * clamped) / this.joyRadius, (ny * clamped) / this.joyRadius);
            redraw();
        };
        zone.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
            e.propagationStopped = true;
            if (getId() !== null) return;
            setId(e.getID());
            update(e);
        });
        zone.on(Node.EventType.TOUCH_MOVE, (e: EventTouch) => {
            if (e.getID() !== getId()) return;
            update(e);
        });
        const end = (e: EventTouch) => {
            if (e.getID() !== getId()) return;
            setId(null);
            knob.set(0, 0);
            vec.set(0, 0);
            redraw();
        };
        zone.on(Node.EventType.TOUCH_END, end);
        zone.on(Node.EventType.TOUCH_CANCEL, end);
    }

    private bindEvents(): void {
        this.bindStick(
            this.joyZone,
            () => this.joyTouchId,
            (id) => {
                this.joyTouchId = id;
            },
            this.joyKnob,
            this.stickVec,
            () => this.redrawJoy(this.joyGfx, this.joyKnob, [30, 41, 59]),
        );
        this.bindStick(
            this.moveJoyZone,
            () => this.moveTouchId,
            (id) => {
                this.moveTouchId = id;
            },
            this.moveKnob,
            this.moveStickVec,
            () => this.redrawJoy(this.moveJoyGfx, this.moveKnob, [22, 163, 74]),
        );
        this.bindStick(
            this.aimJoyZone,
            () => this.aimTouchId,
            (id) => {
                this.aimTouchId = id;
            },
            this.aimKnob,
            this.aimStickVec,
            () => this.redrawJoy(this.aimJoyGfx, this.aimKnob, [37, 99, 235]),
        );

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
        this.redrawJoy(this.joyGfx, this.joyKnob, [30, 41, 59]);
        this.redrawJoy(this.moveJoyGfx, this.moveKnob, [22, 163, 74]);
        this.redrawJoy(this.aimJoyGfx, this.aimKnob, [37, 99, 235]);
        this.redrawFire(this.joyFireGfx, 52, this.fireHeld);
        this.redrawFire(this.splitFireGfx, 50, this.fireHeld);
    }

    private redrawJoy(g: Graphics, knob: Vec2, accent: [number, number, number]): void {
        g.clear();
        g.fillColor = new Color(accent[0], accent[1], accent[2], 24);
        g.circle(0, 0, this.joyRadius);
        g.fill();
        g.strokeColor = new Color(accent[0], accent[1], accent[2], 120);
        g.lineWidth = 2.5;
        g.circle(0, 0, this.joyRadius);
        g.stroke();

        g.fillColor = new Color(accent[0], accent[1], accent[2], 185);
        g.circle(knob.x, knob.y, 25);
        g.fill();
        g.strokeColor = new Color(255, 255, 255, 225);
        g.lineWidth = 2.5;
        g.circle(knob.x, knob.y, 25);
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
