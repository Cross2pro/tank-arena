/**
 * 迷宫生成器与网格 BFS 寻路器
 *
 * 生成类似《坦克动荡 / Tank Arena》风格的 2D 极简迷宫：
 *  1. 随机 DFS 生成全连通无孤岛骨架；
 *  2. 按比例打通部分内墙（Braiding），创造绕后通道与反弹走廊，避免死胡同僵局；
 *  3. 自动合并共线墙段以减少碰撞线段数、提升弹道与 AI 光线追踪性能；
 *  4. 提供精确的网格 BFS 寻路与距离场计算，供高强度 AI 快速导航。
 */
import { ARENA_DEFAULTS, MazeData, WallSegment } from '../GameTypes';
import { Prng } from './Prng';

interface CellOpen {
    N: boolean;
    S: boolean;
    E: boolean;
    W: boolean;
}

const DIRS: Array<{ key: keyof CellOpen; opp: keyof CellOpen; dc: number; dr: number; angle: number }> = [
    { key: 'E', opp: 'W', dc: 1, dr: 0, angle: 0 },
    { key: 'S', opp: 'N', dc: 0, dr: 1, angle: Math.PI / 2 },
    { key: 'W', opp: 'E', dc: -1, dr: 0, angle: Math.PI },
    { key: 'N', opp: 'S', dc: 0, dr: -1, angle: -Math.PI / 2 },
];

export function cellCenter(maze: MazeData, col: number, row: number): { x: number; y: number } {
    return {
        x: (col + 0.5) * maze.cellSize,
        y: (row + 0.5) * maze.cellSize,
    };
}

export function worldToCell(maze: MazeData, x: number, y: number): { col: number; row: number } {
    return {
        col: Math.max(0, Math.min(maze.cols - 1, Math.floor(x / maze.cellSize))),
        row: Math.max(0, Math.min(maze.rows - 1, Math.floor(y / maze.cellSize))),
    };
}

/**
 * 将单元格墙网格合并为最简轴对齐墙段列表（包含四周封闭边界）
 */
export function buildWallsFromOpenDirs(
    cols: number,
    rows: number,
    cellSize: number,
    openDirs: CellOpen[][],
): WallSegment[] {
    const walls: WallSegment[] = [];
    let nextId = 1;

    // 水平墙：rowEdge in [0..rows]
    for (let r = 0; r <= rows; r++) {
        let runStart = -1;
        for (let c = 0; c <= cols; c++) {
            let hasWall = false;
            if (c < cols) {
                if (r === 0 || r === rows) hasWall = true;
                else hasWall = !openDirs[r][c].N;
            }
            if (hasWall && runStart < 0) {
                runStart = c;
            } else if (!hasWall && runStart >= 0) {
                walls.push({
                    id: nextId++,
                    x1: runStart * cellSize,
                    y1: r * cellSize,
                    x2: c * cellSize,
                    y2: r * cellSize,
                    axis: 'H',
                });
                runStart = -1;
            }
        }
    }

    // 垂直墙：colEdge in [0..cols]
    for (let c = 0; c <= cols; c++) {
        let runStart = -1;
        for (let r = 0; r <= rows; r++) {
            let hasWall = false;
            if (r < rows) {
                if (c === 0 || c === cols) hasWall = true;
                else hasWall = !openDirs[r][c].W;
            }
            if (hasWall && runStart < 0) {
                runStart = r;
            } else if (!hasWall && runStart >= 0) {
                walls.push({
                    id: nextId++,
                    x1: c * cellSize,
                    y1: runStart * cellSize,
                    x2: c * cellSize,
                    y2: r * cellSize,
                    axis: 'V',
                });
                runStart = -1;
            }
        }
    }

    return walls;
}

/**
 * 生成标准 4 坦克对战随机迷宫
 */
export function generateMaze(
    seed: number,
    cols: number = ARENA_DEFAULTS.cols,
    rows: number = ARENA_DEFAULTS.rows,
    cellSize: number = ARENA_DEFAULTS.cellSize,
    braidRatio = 0.28,
): MazeData {
    const rng = new Prng(seed);
    const openDirs: CellOpen[][] = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => ({ N: false, S: false, E: false, W: false })),
    );
    const visited: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false));

    // 1. 迭代随机 DFS 生成全连通生成树
    const startC = rng.int(0, cols - 1);
    const startR = rng.int(0, rows - 1);
    const stack: Array<{ c: number; r: number }> = [{ c: startC, r: startR }];
    visited[startR][startC] = true;

    while (stack.length > 0) {
        const cur = stack[stack.length - 1];
        const candidates = DIRS.filter((d) => {
            const nc = cur.c + d.dc;
            const nr = cur.r + d.dr;
            return nc >= 0 && nc < cols && nr >= 0 && nr < rows && !visited[nr][nc];
        });
        if (candidates.length === 0) {
            stack.pop();
            continue;
        }
        const pick = candidates[rng.int(0, candidates.length - 1)];
        const nc = cur.c + pick.dc;
        const nr = cur.r + pick.dr;
        openDirs[cur.r][cur.c][pick.key] = true;
        openDirs[nr][nc][pick.opp] = true;
        visited[nr][nc] = true;
        stack.push({ c: nc, r: nr });
    }

    // 2. 打通部分内墙（优先消解死胡同，形成战术环路与反弹走廊）
    const internalWalls: Array<{ c: number; r: number; dir: (typeof DIRS)[number] }> = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            if (c + 1 < cols && !openDirs[r][c].E) internalWalls.push({ c, r, dir: DIRS[0] });
            if (r + 1 < rows && !openDirs[r][c].S) internalWalls.push({ c, r, dir: DIRS[1] });
        }
    }
    rng.shuffle(internalWalls);

    const openCount = (c: number, r: number): number => {
        const o = openDirs[r][c];
        return (o.N ? 1 : 0) + (o.S ? 1 : 0) + (o.E ? 1 : 0) + (o.W ? 1 : 0);
    };

    // 先消除大部分死胡同（只有 1 个出口的格子），让战斗节奏紧凑流畅
    for (const w of internalWalls) {
        const { c, r, dir } = w;
        const nc = c + dir.dc;
        const nr = r + dir.dr;
        if (openCount(c, r) === 1 || openCount(nc, nr) === 1) {
            if (rng.next() < 0.72) {
                openDirs[r][c][dir.key] = true;
                openDirs[nr][nc][dir.opp] = true;
            }
        }
    }
    // 再按 braidRatio 额外打开少量通道
    const extraOpen = Math.floor(internalWalls.length * braidRatio * 0.45);
    let opened = 0;
    for (const w of internalWalls) {
        if (opened >= extraOpen) break;
        const { c, r, dir } = w;
        if (!openDirs[r][c][dir.key]) {
            openDirs[r][c][dir.key] = true;
            openDirs[r + dir.dr][c + dir.dc][dir.opp] = true;
            opened++;
        }
    }

    const walls = buildWallsFromOpenDirs(cols, rows, cellSize, openDirs);

    // 3. 在四个象限挑选出生点并朝向开放方向
    const midC = Math.floor(cols / 2);
    const midR = Math.floor(rows / 2);
    const quadrants = [
        { c0: 0, c1: Math.max(0, midC - 1), r0: 0, r1: Math.max(0, midR - 1) },
        { c0: Math.min(cols - 1, midC), c1: cols - 1, r0: 0, r1: Math.max(0, midR - 1) },
        { c0: 0, c1: Math.max(0, midC - 1), r0: Math.min(rows - 1, midR), r1: rows - 1 },
        { c0: Math.min(cols - 1, midC), c1: cols - 1, r0: Math.min(rows - 1, midR), r1: rows - 1 },
    ];
    rng.shuffle(quadrants);

    const spawnCells = quadrants.map((q) => {
        const col = rng.int(q.c0, q.c1);
        const row = rng.int(q.r0, q.r1);
        const openAngles = DIRS.filter((d) => openDirs[row][col][d.key]).map((d) => d.angle);
        const angle = openAngles.length > 0 ? openAngles[rng.int(0, openAngles.length - 1)] : 0;
        return { col, row, angle };
    });

    return {
        cols,
        rows,
        cellSize,
        width: cols * cellSize,
        height: rows * cellSize,
        wallHalfThick: ARENA_DEFAULTS.wallHalfThick,
        walls,
        openDirs,
        spawnCells,
    };
}

/**
 * 构建自定义教学训练场迷宫
 */
export function buildTutorialMaze(stage: 'move' | 'shoot' | 'ricochet' | 'spar'): MazeData {
    const cellSize = ARENA_DEFAULTS.cellSize;
    if (stage === 'move' || stage === 'shoot') {
        const cols = 7;
        const rows = 4;
        const openDirs: CellOpen[][] = Array.from({ length: rows }, (_, r) =>
            Array.from({ length: cols }, (_, c) => ({
                N: r > 0,
                S: r < rows - 1,
                W: c > 0,
                E: c < cols - 1,
            })),
        );
        // 在中间放两段短掩体柱，增加空间参考感
        if (stage === 'move') {
            openDirs[1][3].W = false;
            openDirs[1][2].E = false;
            openDirs[2][3].W = false;
            openDirs[2][2].E = false;
        }
        const walls = buildWallsFromOpenDirs(cols, rows, cellSize, openDirs);
        return {
            cols,
            rows,
            cellSize,
            width: cols * cellSize,
            height: rows * cellSize,
            wallHalfThick: ARENA_DEFAULTS.wallHalfThick,
            walls,
            openDirs,
            spawnCells: [
                { col: 1, row: 2, angle: 0 },
                { col: 5, row: 1, angle: Math.PI },
            ],
        };
    }

    if (stage === 'ricochet') {
        // 经典反弹教学房：中间有一道竖直隔墙阻挡直射，需要朝上墙或下墙斜射反弹击中墙后标靶
        const cols = 6;
        const rows = 4;
        const openDirs: CellOpen[][] = Array.from({ length: rows }, (_, r) =>
            Array.from({ length: cols }, (_, c) => ({
                N: r > 0,
                S: r < rows - 1,
                W: c > 0,
                E: c < cols - 1,
            })),
        );
        // 在 c=2 和 c=3 之间封住 row 1,2,3，仅留 row 0 顶部走廊供子弹反弹穿过！
        for (const r of [1, 2, 3]) {
            openDirs[r][2].E = false;
            openDirs[r][3].W = false;
        }
        const walls = buildWallsFromOpenDirs(cols, rows, cellSize, openDirs);
        return {
            cols,
            rows,
            cellSize,
            width: cols * cellSize,
            height: rows * cellSize,
            wallHalfThick: ARENA_DEFAULTS.wallHalfThick,
            walls,
            openDirs,
            spawnCells: [
                { col: 1, row: 2, angle: -0.65 },
                { col: 4, row: 2, angle: Math.PI },
            ],
        };
    }

    // 1v1 实战热身小迷宫
    return generateMaze(20261127, 6, 4, cellSize, 0.35);
}

/**
 * 迷宫连通性验证（供测试使用）
 */
export function countReachableCells(maze: MazeData, startCol = 0, startRow = 0): number {
    const seen = new Set<number>();
    const queue: Array<{ c: number; r: number }> = [{ c: startCol, r: startRow }];
    seen.add(startRow * maze.cols + startCol);
    while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const d of DIRS) {
            if (!maze.openDirs[cur.r][cur.c][d.key]) continue;
            const nc = cur.c + d.dc;
            const nr = cur.r + d.dr;
            const idx = nr * maze.cols + nc;
            if (!seen.has(idx)) {
                seen.add(idx);
                queue.push({ c: nc, r: nr });
            }
        }
    }
    return seen.size;
}

/**
 * 计算从起点格到终点格的 BFS 最短路径（返回格子坐标序列，含起终点）
 */
export function findMazePath(
    maze: MazeData,
    startCol: number,
    startRow: number,
    goalCol: number,
    goalRow: number,
): Array<{ col: number; row: number }> {
    if (startCol === goalCol && startRow === goalRow) {
        return [{ col: startCol, row: startRow }];
    }
    const total = maze.cols * maze.rows;
    const parent = new Int32Array(total).fill(-1);
    const startIdx = startRow * maze.cols + startCol;
    const goalIdx = goalRow * maze.cols + goalCol;
    parent[startIdx] = startIdx;

    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;

    while (head < tail) {
        const curIdx = queue[head++];
        if (curIdx === goalIdx) break;
        const r = Math.floor(curIdx / maze.cols);
        const c = curIdx - r * maze.cols;
        const open = maze.openDirs[r][c];
        for (const d of DIRS) {
            if (!open[d.key]) continue;
            const nc = c + d.dc;
            const nr = r + d.dr;
            const nIdx = nr * maze.cols + nc;
            if (parent[nIdx] === -1) {
                parent[nIdx] = curIdx;
                queue[tail++] = nIdx;
            }
        }
    }

    if (parent[goalIdx] === -1) return [];
    const path: Array<{ col: number; row: number }> = [];
    let cur = goalIdx;
    while (cur !== startIdx) {
        const r = Math.floor(cur / maze.cols);
        const c = cur - r * maze.cols;
        path.push({ col: c, row: r });
        cur = parent[cur];
    }
    path.push({ col: startCol, row: startRow });
    path.reverse();
    return path;
}

/**
 * 计算到某一格的整图 BFS 距离表（dist[row * cols + col]）
 */
export function computeDistanceField(maze: MazeData, originCol: number, originRow: number): Int16Array {
    const total = maze.cols * maze.rows;
    const dist = new Int16Array(total).fill(999);
    const startIdx = originRow * maze.cols + originCol;
    dist[startIdx] = 0;
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;

    while (head < tail) {
        const curIdx = queue[head++];
        const d0 = dist[curIdx];
        const r = Math.floor(curIdx / maze.cols);
        const c = curIdx - r * maze.cols;
        const open = maze.openDirs[r][c];
        for (const d of DIRS) {
            if (!open[d.key]) continue;
            const nIdx = (r + d.dr) * maze.cols + (c + d.dc);
            if (dist[nIdx] > d0 + 1) {
                dist[nIdx] = d0 + 1;
                queue[tail++] = nIdx;
            }
        }
    }
    return dist;
}
