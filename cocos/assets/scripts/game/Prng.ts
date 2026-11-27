/**
 * 确定性伪随机数生成器（Mulberry32）
 *
 * 用于迷宫生成、AI 微扰与未来联机锁步帧同步，确保同种子在所有客户端完全一致。
 */
export class Prng {
    private state: number;

    constructor(seed: number) {
        this.state = (seed >>> 0) || 0x9e3779b9;
    }

    /** 返回 [0, 1) 均匀分布浮点数 */
    public next(): number {
        let s = (this.state + 0x6d2b79f5) | 0;
        this.state = s;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    /** 返回 [min, max] 闭区间整数 */
    public int(min: number, max: number): number {
        return min + Math.floor(this.next() * (max - min + 1));
    }

    /** 返回 [min, max) 浮点数 */
    public range(min: number, max: number): number {
        return min + this.next() * (max - min);
    }

    /** 原地 Fisher-Yates 洗牌 */
    public shuffle<T>(arr: T[]): T[] {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(this.next() * (i + 1));
            const tmp = arr[i];
            arr[i] = arr[j];
            arr[j] = tmp;
        }
        return arr;
    }

    public cloneState(): number {
        return this.state;
    }
}
