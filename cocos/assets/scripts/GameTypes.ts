/**
 * 坦克对战 · 核心数据类型与全局平衡常量（单一真相来源）
 *
 * 公平性红线：玩家坦克与所有 AI 坦克共享同一份冻结的 TANK_STATS，
 * 不存在任何隐藏移速、射速、弹速或判定框加成。
 */

export const APP_VERSION = '0.1.0';

export type RGB = [number, number, number];

export type ControllerKind = 'human' | 'ai' | 'remote';

export type AIDifficulty = 'easy' | 'hard' | 'master' | 'neural';

export type AIStateName = 'EVADE' | 'KILL_SHOT' | 'PEEK_AMBUSH' | 'HUNT' | 'FLANK_RETREAT';

/** 100% 公平的坦克物理与弹道数值（玩家与 AI 完全一致） */
export const TANK_STATS = Object.freeze({
    /** 坦克碰撞圆半径 (px) */
    radius: 15,
    /** 炮管前端到中心的距离 (px) */
    barrelLength: 21,
    /** 前进最大线速度 (px/s) */
    forwardSpeed: 185,
    /** 后退最大线速度 (px/s) */
    reverseSpeed: 125,
    /** 原地/行进最大转向角速度 (rad/s) */
    turnSpeed: 3.6,
    /** 子弹飞行速度 (px/s) */
    bulletSpeed: 330,
    /** 子弹碰撞半径 (px) */
    bulletRadius: 3.8,
    /** 子弹最长存活时间 (s) */
    bulletLifetime: 6.0,
    /** 单发子弹最大反弹次数 */
    bulletMaxBounces: 12,
    /** 每辆坦克场上最多同时存在子弹数 */
    maxActiveBullets: 5,
    /** 两次开火最小冷却间隔 (s) */
    fireCooldown: 0.22,
    /** 子弹出膛自伤保护时间 (s)，过此时间后反弹子弹同样可击毁自己 */
    selfHitGraceSec: 0.14,
});

export const ARENA_DEFAULTS = Object.freeze({
    fixedDt: 1 / 60,
    cols: 9,
    rows: 6,
    cellSize: 96,
    wallHalfThick: 3.5,
    /** 剩余 <=1 辆坦克后等待在途子弹结算的缓冲时间，用于判定同归于尽平局 */
    roundEndGraceSec: 0.85,
    /** 回合结束后自动进入下一回合的展示时间 */
    roundBannerSec: 2.1,
    /** 单场目标胜分 */
    targetScore: 5,
});

/** 坦克输入帧（联机锁步 / 单机键盘 / 虚拟摇杆 / AI 全部统一输出此结构） */
export interface TankInput {
    /** -1 后退, 0 静止, 1 前进（允许 [-1, 1] 连续值，引擎统一 clamp） */
    move: number;
    /** -1 逆时针(左转), 0 不转, 1 顺时针(右转)（允许 [-1, 1] 连续值，引擎统一 clamp） */
    turn: number;
    /** 是否请求开火 */
    fire: boolean;
    /** 可选：摇杆直接指定目标朝向（弧度），提供时立即瞬转指向该方向（指哪打哪） */
    aimAngle?: number;
    /** 可选：双摇杆左摇杆世界坐标移动向量 X（[-1, 1]，与 moveY 共同做单位圆限幅） */
    moveX?: number;
    /** 可选：双摇杆左摇杆世界坐标移动向量 Y（[-1, 1]，向下为正） */
    moveY?: number;
}

export const EMPTY_INPUT: Readonly<TankInput> = Object.freeze({ move: 0, turn: 0, fire: false });

/** 可选单辆坦克属性强化配置（默认全为 1，保持玩家与 AI 100% 公平同数值） */
export interface TankBuffConfig {
    /** 生命值 / 护甲格数（默认 1 = 一击必杀，可调 1~5） */
    maxHp: number;
    /** 移动速度倍率（默认 1.0，可调 1.0~1.8） */
    speedMul: number;
    /** 旋转角速度倍率（默认 1.0，可调 1.0~2.0） */
    turnMul: number;
    /** 射速倍率（默认 1.0，可调 1.0~2.0，越高冷却越短） */
    fireRateMul: number;
    /** 炮弹飞行速度倍率（默认 1.0，可调 1.0~1.6） */
    bulletSpeedMul: number;
    /** 场上最大同时子弹数（默认 5，可调 5~10） */
    maxBullets: number;
}

export const DEFAULT_TANK_BUFF: Readonly<TankBuffConfig> = Object.freeze({
    maxHp: 1,
    speedMul: 1.0,
    turnMul: 1.0,
    fireRateMul: 1.0,
    bulletSpeedMul: 1.0,
    maxBullets: TANK_STATS.maxActiveBullets,
});

export interface TankSlotConfig {
    id: number;
    name: string;
    color: RGB;
    hex: string;
    controller: ControllerKind;
    difficulty: AIDifficulty;
    buff?: Partial<TankBuffConfig>;
}

export const DEFAULT_SLOTS: ReadonlyArray<TankSlotConfig> = [
    { id: 0, name: '你 (红鹰)', color: [220, 38, 38], hex: '#DC2626', controller: 'human', difficulty: 'master' },
    { id: 1, name: '绿影 AI', color: [22, 163, 74], hex: '#16A34A', controller: 'ai', difficulty: 'master' },
    { id: 2, name: '蓝刃 AI', color: [37, 99, 235], hex: '#2563EB', controller: 'ai', difficulty: 'master' },
    { id: 3, name: '金锋 AI', color: [217, 119, 6], hex: '#D97706', controller: 'ai', difficulty: 'master' },
];

export interface WallSegment {
    id: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    axis: 'H' | 'V';
}

export interface MazeData {
    cols: number;
    rows: number;
    cellSize: number;
    width: number;
    height: number;
    wallHalfThick: number;
    walls: WallSegment[];
    /** 邻接通行表：openDirs[row][col] = { N, S, E, W } */
    openDirs: Array<Array<{ N: boolean; S: boolean; E: boolean; W: boolean }>>;
    /** 预计算的推荐出生格坐标（尽量分散） */
    spawnCells: Array<{ col: number; row: number; angle: number }>;
}

export interface TankEntity {
    id: number;
    name: string;
    color: RGB;
    hex: string;
    controller: ControllerKind;
    difficulty: AIDifficulty;
    x: number;
    y: number;
    /** 朝向角（弧度，0=向右 +X，顺时针为 +Y 方向） */
    angle: number;
    vx: number;
    vy: number;
    alive: boolean;
    /** 当前生命值与最大生命值（默认 1/1，开启玩家强化后可承受多次命中） */
    hp: number;
    maxHp: number;
    /** 受击破甲后的短暂无敌保护时间 (s) */
    hitInvuln: number;
    /** 生效属性倍率（默认全为 1.0） */
    buff: TankBuffConfig;
    fireCooldown: number;
    recoil: number;
    /** 存活时长（用于平局判定） */
    deathTick: number;
    kills: number;
    deaths: number;
    selfKills: number;
    shotsFired: number;
    /** 调试/HUD 显示的当前 AI 状态 */
    aiState?: AIStateName;
    /** 仅用于测试/可视化：AI 当前锁定弹道预览 */
    aiAimPath?: Array<{ x: number; y: number }>;
}

export interface BulletEntity {
    id: number;
    ownerId: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    age: number;
    bounces: number;
    alive: boolean;
    trail: Array<{ x: number; y: number }>;
}

export interface TargetDummy {
    id: number;
    x: number;
    y: number;
    radius: number;
    alive: boolean;
    label: string;
    requireBounce?: boolean;
}

export interface WaypointZone {
    x: number;
    y: number;
    radius: number;
    reached: boolean;
    label: string;
}

export interface ParticleFX {
    x: number;
    y: number;
    vx: number;
    vy: number;
    life: number;
    maxLife: number;
    size: number;
    color: RGB;
    kind: 'spark' | 'smoke' | 'ring' | 'muzzle';
}

export interface ScorchMark {
    x: number;
    y: number;
    radius: number;
    alpha: number;
}

export interface MatchEvent {
    type: 'fire' | 'bounce' | 'armor_hit' | 'kill' | 'dummy_hit' | 'waypoint' | 'round_end' | 'match_end';
    x?: number;
    y?: number;
    tankId?: number;
    killerId?: number;
    isSelfKill?: boolean;
    hpLeft?: number;
    winnerIds?: number[];
    isDraw?: boolean;
}

export type RoundPhase = 'playing' | 'round_over' | 'match_over';

export interface ArenaConfig {
    seed: number;
    cols?: number;
    rows?: number;
    cellSize?: number;
    targetScore?: number;
    slots: TankSlotConfig[];
    customMaze?: MazeData;
    /** 教程模式关闭自动回合结算，由 TutorialManager 接管 */
    tutorialMode?: boolean;
}
