/**
 * 坦克对战 · 核心数据类型与全局平衡常量（单一真相来源）
 *
 * 公平性红线：玩家坦克与所有 AI 坦克共享同一份冻结的 TANK_STATS，
 * 不存在任何隐藏移速、射速、弹速或判定框加成。
 */
export const APP_VERSION = '0.1.0';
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
export const EMPTY_INPUT = Object.freeze({ move: 0, turn: 0, fire: false });
export const DEFAULT_TANK_BUFF = Object.freeze({
    maxHp: 1,
    speedMul: 1.0,
    turnMul: 1.0,
    fireRateMul: 1.0,
    bulletSpeedMul: 1.0,
    maxBullets: TANK_STATS.maxActiveBullets,
});
export const DEFAULT_SLOTS = [
    { id: 0, name: '你 (红鹰)', color: [220, 38, 38], hex: '#DC2626', controller: 'human', difficulty: 'master' },
    { id: 1, name: '绿影 AI', color: [22, 163, 74], hex: '#16A34A', controller: 'ai', difficulty: 'master' },
    { id: 2, name: '蓝刃 AI', color: [37, 99, 235], hex: '#2563EB', controller: 'ai', difficulty: 'master' },
    { id: 3, name: '金锋 AI', color: [217, 119, 6], hex: '#D97706', controller: 'ai', difficulty: 'master' },
];
