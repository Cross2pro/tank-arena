/**
 * 精确 2D 碰撞与反弹弹道核心（引擎物理与 AI 预测共用同一套解析算法）
 *
 * 特点：
 *  1. 坦克 vs 墙段：最近点圆-胶囊体分离，保证墙角滑行不卡死；
 *  2. 子弹 vs 墙段：连续时间扫描（Swept Ray vs Inflated Wall AABB），绝不穿墙，
 *     反弹法线精确，墙端帽自动处理斜角回弹；
 *  3. traceBulletTrajectory：供 AI 进行多反弹精确瞄准与来袭弹道威胁预测。
 */
import { MazeData, TANK_STATS, WallSegment } from '../GameTypes';

export interface RayWallHit {
    t: number; // [0, 1] 沿位移向量的命中比例
    x: number;
    y: number;
    nx: number;
    ny: number;
    wallId: number;
}

export interface TrajectorySegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    tStart: number;
    tEnd: number;
    bounceIndex: number;
}

/** 规范化角度到 (-PI, PI] */
export function normalizeAngle(a: number): number {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a <= -Math.PI) a += Math.PI * 2;
    return a;
}

/**
 * 将圆形实体（坦克）推出所有相交墙段（支持多轮迭代消除墙角夹角穿透）
 */
export function resolveCircleMazeCollision(
    x: number,
    y: number,
    radius: number,
    maze: MazeData,
): { x: number; y: number; collided: boolean } {
    let cx = x;
    let cy = y;
    let collided = false;
    const minDist = radius + maze.wallHalfThick;
    const minDistSq = minDist * minDist;

    for (let iter = 0; iter < 3; iter++) {
        let moved = false;
        for (let i = 0; i < maze.walls.length; i++) {
            const w = maze.walls[i];
            let qx: number;
            let qy: number;
            if (w.axis === 'H') {
                qx = Math.max(w.x1, Math.min(w.x2, cx));
                qy = w.y1;
            } else {
                qx = w.x1;
                qy = Math.max(w.y1, Math.min(w.y2, cy));
            }
            const dx = cx - qx;
            const dy = cy - qy;
            const dSq = dx * dx + dy * dy;
            if (dSq < minDistSq) {
                collided = true;
                moved = true;
                if (dSq > 1e-8) {
                    const d = Math.sqrt(dSq);
                    const push = minDist - d;
                    cx += (dx / d) * push;
                    cy += (dy / d) * push;
                } else {
                    // 正好压在线上时沿墙法线推开
                    if (w.axis === 'H') cy += cy >= maze.height * 0.5 ? -minDist : minDist;
                    else cx += cx >= maze.width * 0.5 ? -minDist : minDist;
                }
            }
        }
        if (!moved) break;
    }

    // 兜底约束在场地边界内
    const pad = radius + maze.wallHalfThick;
    cx = Math.max(pad, Math.min(maze.width - pad, cx));
    cy = Math.max(pad, Math.min(maze.height - pad, cy));
    return { x: cx, y: cy, collided };
}

/**
 * 连续射线-膨胀墙段求交（Slab 算法），返回最早命中点及反弹法线
 */
export function sweepBulletAgainstWalls(
    x: number,
    y: number,
    dx: number,
    dy: number,
    bulletRadius: number,
    maze: MazeData,
): RayWallHit | null {
    const pad = maze.wallHalfThick + bulletRadius;
    let bestT = Infinity;
    let bestHit: RayWallHit | null = null;

    for (let i = 0; i < maze.walls.length; i++) {
        const w: WallSegment = maze.walls[i];
        const minX = Math.min(w.x1, w.x2) - pad;
        const maxX = Math.max(w.x1, w.x2) + pad;
        const minY = Math.min(w.y1, w.y2) - pad;
        const maxY = Math.max(w.y1, w.y2) + pad;

        let tEnter = 0;
        let tExit = 1;
        let nx = 0;
        let ny = 0;

        // X slab
        if (Math.abs(dx) < 1e-9) {
            if (x < minX || x > maxX) continue;
        } else {
            const invDx = 1 / dx;
            let t1 = (minX - x) * invDx;
            let t2 = (maxX - x) * invDx;
            let hitNx = -1;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
                hitNx = 1;
            }
            if (t1 > tEnter) {
                tEnter = t1;
                nx = hitNx;
                ny = 0;
            }
            if (t2 < tExit) tExit = t2;
            if (tEnter > tExit) continue;
        }

        // Y slab
        if (Math.abs(dy) < 1e-9) {
            if (y < minY || y > maxY) continue;
        } else {
            const invDy = 1 / dy;
            let t1 = (minY - y) * invDy;
            let t2 = (maxY - y) * invDy;
            let hitNy = -1;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
                hitNy = 1;
            }
            if (t1 > tEnter) {
                tEnter = t1;
                nx = 0;
                ny = hitNy;
            }
            if (t2 < tExit) tExit = t2;
            if (tEnter > tExit) continue;
        }

        // 忽略起点就在箱体内且正远离的表面
        if (tEnter === 0) {
            // 如果起点刚好贴壁（微小数值误差），根据相对墙中心判断法线
            if (w.axis === 'H') {
                const side = y >= w.y1 ? 1 : -1;
                if (dy * side >= 0) continue;
                nx = 0;
                ny = side;
            } else {
                const side = x >= w.x1 ? 1 : -1;
                if (dx * side >= 0) continue;
                nx = side;
                ny = 0;
            }
        }

        if (tEnter >= 0 && tEnter <= 1 && tEnter < bestT) {
            // 仅当速度指向墙内侧时才判定碰撞
            if (dx * nx + dy * ny < 0) {
                bestT = tEnter;
                bestHit = {
                    t: tEnter,
                    x: x + dx * tEnter,
                    y: y + dy * tEnter,
                    nx,
                    ny,
                    wallId: w.id,
                };
            }
        }
    }

    return bestHit;
}

/**
 * 线段与圆的最早命中参数 t in [0, 1]（用于子弹精确命中移动/静止坦克）
 */
export function segmentCircleHitT(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    cx: number,
    cy: number,
    radius: number,
): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const fx = x1 - cx;
    const fy = y1 - cy;
    const a = dx * dx + dy * dy;
    const c = fx * fx + fy * fy - radius * radius;
    if (c <= 0) return 0;
    if (a < 1e-9) return -1;
    const b = 2 * (fx * dx + fy * dy);
    const disc = b * b - 4 * a * c;
    if (disc < 0) return -1;
    const sqrtD = Math.sqrt(disc);
    const t = (-b - sqrtD) / (2 * a);
    if (t >= 0 && t <= 1) return t;
    return -1;
}

/**
 * 点到线段的最短距离与最近点参数
 */
export function pointToSegmentDist(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
): { dist: number; t: number; qx: number; qy: number } {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-9) {
        t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    }
    const qx = x1 + dx * t;
    const qy = y1 + dy * t;
    return { dist: Math.hypot(px - qx, py - qy), t, qx, qy };
}

/**
 * 检查两点之间是否有无遮挡直线视线（LOS）
 */
export function hasLineOfSight(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    maze: MazeData,
    radius: number = TANK_STATS.bulletRadius,
): boolean {
    const hit = sweepBulletAgainstWalls(x1, y1, x2 - x1, y2 - y1, radius, maze);
    return hit === null;
}

/**
 * 精确追踪子弹在未来 maxTime 秒、最多 maxBounces 次反弹内的折线轨迹
 * 引擎与 AI 共享同一套弹道解算，保证 AI 看到的反弹路径 100% 物理真实。
 */
export function traceBulletTrajectory(
    startX: number,
    startY: number,
    vx0: number,
    vy0: number,
    maze: MazeData,
    maxTime: number,
    maxBounces: number,
    bulletRadius: number = TANK_STATS.bulletRadius,
): TrajectorySegment[] {
    const segs: TrajectorySegment[] = [];
    let x = startX;
    let y = startY;
    let vx = vx0;
    let vy = vy0;
    let tElapsed = 0;
    let bounces = 0;

    while (tElapsed < maxTime && bounces <= maxBounces) {
        const remT = maxTime - tElapsed;
        const dx = vx * remT;
        const dy = vy * remT;
        const hit = sweepBulletAgainstWalls(x, y, dx, dy, bulletRadius, maze);
        if (!hit) {
            segs.push({
                x1: x,
                y1: y,
                x2: x + dx,
                y2: y + dy,
                tStart: tElapsed,
                tEnd: maxTime,
                bounceIndex: bounces,
            });
            break;
        }
        const dtHit = remT * hit.t;
        const hx = hit.x + hit.nx * 0.05;
        const hy = hit.y + hit.ny * 0.05;
        segs.push({
            x1: x,
            y1: y,
            x2: hit.x,
            y2: hit.y,
            tStart: tElapsed,
            tEnd: tElapsed + dtHit,
            bounceIndex: bounces,
        });
        tElapsed += dtHit;
        bounces++;
        // 反射速度
        const dot = vx * hit.nx + vy * hit.ny;
        vx = vx - 2 * dot * hit.nx;
        vy = vy - 2 * dot * hit.ny;
        x = hx;
        y = hy;
        if (dtHit < 1e-5 && bounces > 2) break;
    }

    return segs;
}

/**
 * 检查炮口位置是否会穿入墙体（如果炮口紧贴墙面，则自动回退到坦克中心附近发射，避免出膛卡墙）
 */
export function computeSafeMuzzlePos(
    tankX: number,
    tankY: number,
    angle: number,
    maze: MazeData,
): { x: number; y: number; blocked: boolean } {
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const len = TANK_STATS.barrelLength;
    const hit = sweepBulletAgainstWalls(
        tankX,
        tankY,
        dirX * len,
        dirY * len,
        TANK_STATS.bulletRadius,
        maze,
    );
    if (!hit) {
        return { x: tankX + dirX * len, y: tankY + dirY * len, blocked: false };
    }
    const safeDist = Math.max(2, len * hit.t - 1.5);
    return {
        x: tankX + dirX * safeDist,
        y: tankY + dirY * safeDist,
        blocked: hit.t < 0.45,
    };
}
