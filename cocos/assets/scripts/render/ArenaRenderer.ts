/**
 * 2D 极简战术风格竞技场渲染器（基于 Cocos Graphics 全矢量渲染，复刻参考图 Tank Arena 视觉语言）
 *
 * 坐标系转换：
 *  - 仿真世界坐标 (wx, wy) 为左上角原点、Y 轴向下；
 *  - Cocos Canvas 节点坐标 (cx, cy) 为屏幕中心原点、Y 轴向上；
 *  - 本渲染器统一计算缩放与居中偏移，确保任意屏幕比例下迷宫锐利清晰不裁切。
 */
import { Color, Graphics } from 'cc';
import { RGB, TANK_STATS, TankEntity } from '../GameTypes';
import { TankArenaEngine } from '../game/TankArenaEngine';
import { TutorialPrompt } from '../game/TutorialManager';

export interface ArenaViewport {
    originX: number; // 迷宫左上角在 Canvas 中心坐标系中的 X
    originY: number; // 迷宫左上角在 Canvas 中心坐标系中的 Y（高处）
    scale: number;
    width: number;
    height: number;
}

const _col = new Color();
function col(r: number, g: number, b: number, a = 255): Color {
    _col.set(r, g, b, a);
    return _col;
}

export class ArenaRenderer {
    public viewport: ArenaViewport = { originX: -432, originY: 288, scale: 1, width: 864, height: 576 };

    public computeViewport(
        screenW: number,
        screenH: number,
        mazeW: number,
        mazeH: number,
        reserveRight = 270,
        reserveTop = 76,
        reserveBottom = 42,
    ): ArenaViewport {
        const availW = Math.max(320, screenW - reserveRight - 56);
        const availH = Math.max(240, screenH - reserveTop - reserveBottom);
        const scale = Math.min(availW / mazeW, availH / mazeH, 1.15);
        const drawW = mazeW * scale;
        const drawH = mazeH * scale;
        const leftEdge = -screenW * 0.5 + 28 + (availW - drawW) * 0.5;
        const topEdge = screenH * 0.5 - reserveTop - (availH - drawH) * 0.5;

        this.viewport = {
            originX: leftEdge,
            originY: topEdge,
            scale,
            width: drawW,
            height: drawH,
        };
        return this.viewport;
    }

    public toScreenX(wx: number): number {
        return this.viewport.originX + wx * this.viewport.scale;
    }

    public toScreenY(wy: number): number {
        return this.viewport.originY - wy * this.viewport.scale;
    }

    public render(
        g: Graphics,
        engine: TankArenaEngine,
        screenW: number,
        screenH: number,
        opts: { showAIDebug?: boolean; tutorialPrompt?: TutorialPrompt | null; pulseTime?: number } = {},
    ): void {
        g.clear();
        const maze = engine.maze;
        const vp = this.computeViewport(screenW, screenH, maze.width, maze.height);
        const s = vp.scale;
        const pulse = opts.pulseTime ?? 0;

        // 1. 整体页面浅灰白底色（与参考截图一致的高对比度极简棋盘风）
        g.fillColor = col(244, 246, 249, 255);
        g.rect(-screenW * 0.5, -screenH * 0.5, screenW, screenH);
        g.fill();

        // 2. 迷宫纸面背景 + 轻微投影框
        const boxX = vp.originX;
        const boxY = vp.originY - vp.height;
        g.fillColor = col(15, 23, 42, 16);
        g.roundRect(boxX + 4, boxY - 6, vp.width, vp.height, 4);
        g.fill();

        g.fillColor = col(255, 255, 255, 255);
        g.rect(boxX, boxY, vp.width, vp.height);
        g.fill();

        // 3. 淡淡的战术格子参考线
        g.strokeColor = col(226, 232, 240, 155);
        g.lineWidth = 1;
        for (let c = 1; c < maze.cols; c++) {
            const x = this.toScreenX(c * maze.cellSize);
            g.moveTo(x, boxY);
            g.lineTo(x, vp.originY);
        }
        for (let r = 1; r < maze.rows; r++) {
            const y = this.toScreenY(r * maze.cellSize);
            g.moveTo(boxX, y);
            g.lineTo(boxX + vp.width, y);
        }
        g.stroke();

        // 4. 爆炸焦痕
        for (const sc of engine.scorches) {
            g.fillColor = col(30, 41, 59, Math.round(sc.alpha * 255));
            g.circle(this.toScreenX(sc.x), this.toScreenY(sc.y), sc.radius * s);
            g.fill();
        }

        // 5. 教学目标光圈与反弹虚线引导
        if (opts.tutorialPrompt?.guideLine && opts.tutorialPrompt.guideLine.length >= 2) {
            this.drawDashedPath(g, opts.tutorialPrompt.guideLine, [245, 158, 11], 2.6, 210);
        }
        for (const wp of engine.waypoints) {
            const wx = this.toScreenX(wp.x);
            const wy = this.toScreenY(wp.y);
            const r = (wp.radius + Math.sin(pulse * 5) * 3.5) * s;
            g.fillColor = wp.reached ? col(16, 185, 129, 70) : col(16, 185, 129, 34);
            g.circle(wx, wy, r);
            g.fill();
            g.strokeColor = col(5, 150, 105, 230);
            g.lineWidth = 2.8;
            g.circle(wx, wy, r);
            g.stroke();
        }

        // 6. 教学标靶
        for (const dm of engine.dummies) {
            if (!dm.alive) continue;
            const dx = this.toScreenX(dm.x);
            const dy = this.toScreenY(dm.y);
            const r = dm.radius * s;
            g.fillColor = col(245, 158, 11, 235);
            g.circle(dx, dy, r);
            g.fill();
            g.fillColor = col(255, 255, 255, 245);
            g.circle(dx, dy, r * 0.62);
            g.fill();
            g.fillColor = col(220, 38, 38, 245);
            g.circle(dx, dy, r * 0.28);
            g.fill();
        }

        // 7. 可选 AI 瞄准反弹弹道调试线
        if (opts.showAIDebug) {
            for (const tank of engine.tanks) {
                if (!tank.alive || tank.controller !== 'ai' || !tank.aiAimPath || tank.aiAimPath.length < 2) continue;
                this.drawDashedPath(g, tank.aiAimPath, tank.color, 1.8, 130);
            }
        }

        // 8. 迷宫锐利深色墙体（带圆头端帽，视觉干净利落）
        g.strokeColor = col(30, 41, 59, 255);
        g.lineWidth = Math.max(3, maze.wallHalfThick * 2 * s);
        for (let i = 0; i < maze.walls.length; i++) {
            const w = maze.walls[i];
            g.moveTo(this.toScreenX(w.x1), this.toScreenY(w.y1));
            g.lineTo(this.toScreenX(w.x2), this.toScreenY(w.y2));
        }
        g.stroke();

        // 墙端点小圆帽补齐拐角缝隙
        g.fillColor = col(30, 41, 59, 255);
        const capR = Math.max(1.5, maze.wallHalfThick * s);
        for (let i = 0; i < maze.walls.length; i++) {
            const w = maze.walls[i];
            g.circle(this.toScreenX(w.x1), this.toScreenY(w.y1), capR);
            g.circle(this.toScreenX(w.x2), this.toScreenY(w.y2), capR);
        }
        g.fill();

        // 9. 子弹尾迹与实心炮弹
        for (const b of engine.bullets) {
            if (!b.alive) continue;
            if (b.trail.length >= 2) {
                g.strokeColor = col(100, 116, 139, 95);
                g.lineWidth = Math.max(1.5, 2.2 * s);
                g.moveTo(this.toScreenX(b.trail[0].x), this.toScreenY(b.trail[0].y));
                for (let k = 1; k < b.trail.length; k++) {
                    g.lineTo(this.toScreenX(b.trail[k].x), this.toScreenY(b.trail[k].y));
                }
                g.stroke();
            }
            const bx = this.toScreenX(b.x);
            const by = this.toScreenY(b.y);
            const br = Math.max(2.6, TANK_STATS.bulletRadius * s);
            g.fillColor = col(15, 23, 42, 255);
            g.circle(bx, by, br);
            g.fill();
            g.fillColor = col(255, 255, 255, 190);
            g.circle(bx - br * 0.28, by + br * 0.28, br * 0.32);
            g.fill();
        }

        // 10. 4 辆坦克绘制
        for (const tank of engine.tanks) {
            if (!tank.alive) continue;
            this.drawTank(g, tank, s, pulse);
        }

        // 11. 粒子特效（炮口闪光、反弹火花、爆炸冲击波）
        for (const p of engine.particles) {
            const frac = Math.max(0, Math.min(1, p.life / p.maxLife));
            const px = this.toScreenX(p.x);
            const py = this.toScreenY(p.y);
            if (p.kind === 'ring') {
                g.strokeColor = col(p.color[0], p.color[1], p.color[2], Math.round(frac * 210));
                g.lineWidth = Math.max(1.5, 3.2 * frac);
                g.circle(px, py, p.size * s);
                g.stroke();
            } else {
                g.fillColor = col(p.color[0], p.color[1], p.color[2], Math.round(frac * 240));
                g.circle(px, py, Math.max(1.2, p.size * frac * s));
                g.fill();
            }
        }
    }

    private drawTank(g: Graphics, tank: TankEntity, s: number, pulse: number): void {
        const cx = this.toScreenX(tank.x);
        const cy = this.toScreenY(tank.y);
        // 世界坐标 Y 向下，Cocos 屏幕 Y 向上 -> 屏幕朝向角取反
        const ang = -tank.angle;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);

        const pt = (lx: number, ly: number): [number, number] => [
            cx + (lx * cos - ly * sin) * s,
            cy + (lx * sin + ly * cos) * s,
        ];

        const drawPoly = (pts: Array<[number, number]>, fill: RGB, alpha = 255, stroke?: RGB) => {
            g.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
            g.close();
            g.fillColor = col(fill[0], fill[1], fill[2], alpha);
            g.fill();
            if (stroke) {
                g.strokeColor = col(stroke[0], stroke[1], stroke[2], 235);
                g.lineWidth = Math.max(1.2, 1.5 * s);
                g.moveTo(pts[0][0], pts[0][1]);
                for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
                g.close();
                g.stroke();
            }
        };

        // 玩家专属底部微脉冲识别圈（让玩家在混战中一眼找到自己）
        if (tank.controller === 'human') {
            const haloR = (TANK_STATS.radius + 6.5 + Math.sin(pulse * 5.5) * 1.6) * s;
            g.strokeColor = col(tank.color[0], tank.color[1], tank.color[2], 120);
            g.lineWidth = 2;
            g.circle(cx, cy, haloR);
            g.stroke();
        }

        // 柔和底影
        g.fillColor = col(15, 23, 42, 36);
        g.circle(cx + 2 * s, cy - 2.5 * s, (TANK_STATS.radius + 1) * s);
        g.fill();

        const darkHull: RGB = [
            Math.max(0, Math.round(tank.color[0] * 0.62)),
            Math.max(0, Math.round(tank.color[1] * 0.62)),
            Math.max(0, Math.round(tank.color[2] * 0.62)),
        ];
        const lightHull: RGB = [
            Math.min(255, Math.round(tank.color[0] + (255 - tank.color[0]) * 0.24)),
            Math.min(255, Math.round(tank.color[1] + (255 - tank.color[1]) * 0.24)),
            Math.min(255, Math.round(tank.color[2] + (255 - tank.color[2]) * 0.24)),
        ];

        // 左右履带
        const treadL: Array<[number, number]> = [pt(-14, 11.5), pt(14, 11.5), pt(14, 7.2), pt(-14, 7.2)];
        const treadR: Array<[number, number]> = [pt(-14, -7.2), pt(14, -7.2), pt(14, -11.5), pt(-14, -11.5)];
        drawPoly(treadL, [30, 41, 59], 255);
        drawPoly(treadR, [30, 41, 59], 255);

        // 主车体
        const body: Array<[number, number]> = [pt(-12.5, 8.8), pt(12.5, 8.8), pt(12.5, -8.8), pt(-12.5, -8.8)];
        drawPoly(body, tank.color, 255, darkHull);

        // 炮管（带开火后坐力回缩）
        const recoilShift = tank.recoil * 3.5;
        const barrelStart = 4 - recoilShift;
        const barrelEnd = TANK_STATS.barrelLength - recoilShift;
        const barrel: Array<[number, number]> = [
            pt(barrelStart, 2.7),
            pt(barrelEnd, 2.7),
            pt(barrelEnd, -2.7),
            pt(barrelStart, -2.7),
        ];
        drawPoly(barrel, darkHull, 255, [15, 23, 42]);

        // 炮塔圆盖
        g.fillColor = col(lightHull[0], lightHull[1], lightHull[2], 255);
        g.circle(cx, cy, 6.8 * s);
        g.fill();
        g.strokeColor = col(darkHull[0], darkHull[1], darkHull[2], 255);
        g.lineWidth = Math.max(1.2, 1.5 * s);
        g.circle(cx, cy, 6.8 * s);
        g.stroke();

        // 多生命护甲视觉指示（护盾外圈 + 血格点）
        if (tank.maxHp > 1) {
            if (tank.hp > 1 || tank.hitInvuln > 0) {
                g.strokeColor = col(56, 189, 248, tank.hitInvuln > 0 ? 245 : 165);
                g.lineWidth = (tank.hitInvuln > 0 ? 3.2 : 2.0) * s;
                g.circle(cx, cy, (TANK_STATS.radius + 3.8) * s);
                g.stroke();
            }
            const pipW = 5.5 * s;
            const gap = 2.5 * s;
            const totalW = tank.maxHp * pipW + (tank.maxHp - 1) * gap;
            const startX = cx - totalW * 0.5;
            const pipY = cy + (TANK_STATS.radius + 11) * s;
            for (let i = 0; i < tank.maxHp; i++) {
                g.fillColor = i < tank.hp ? col(16, 185, 129, 245) : col(203, 213, 225, 220);
                g.roundRect(startX + i * (pipW + gap), pipY, pipW, 3.6 * s, 1.5 * s);
                g.fill();
            }
        }
    }

    private drawDashedPath(g: Graphics, pts: Array<{ x: number; y: number }>, color: RGB, width: number, alpha: number): void {
        g.strokeColor = col(color[0], color[1], color[2], alpha);
        g.lineWidth = width;
        const dashLen = 10;
        const gapLen = 7;

        for (let i = 0; i < pts.length - 1; i++) {
            const x1 = this.toScreenX(pts[i].x);
            const y1 = this.toScreenY(pts[i].y);
            const x2 = this.toScreenX(pts[i + 1].x);
            const y2 = this.toScreenY(pts[i + 1].y);
            const dist = Math.hypot(x2 - x1, y2 - y1);
            if (dist < 1) continue;
            const ux = (x2 - x1) / dist;
            const uy = (y2 - y1) / dist;
            let cur = 0;
            while (cur < dist) {
                const segEnd = Math.min(dist, cur + dashLen);
                g.moveTo(x1 + ux * cur, y1 + uy * cur);
                g.lineTo(x1 + ux * segEnd, y1 + uy * segEnd);
                cur += dashLen + gapLen;
            }
        }
        g.stroke();
    }
}
