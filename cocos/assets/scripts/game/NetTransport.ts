/**
 * 联机架构底座（锁步输入帧协议 + 本地/网络传输抽象）
 *
 * 当前阶段默认运行 LocalMatchTransport（零延迟纯单机 + 3 路 AI），
 * 后续接入多人联机只需将服务端 WebSocket 地址接入 WebSocketMatchTransport，
 * 无需修改 TankArenaEngine 或任何战斗物理逻辑。
 */
import { EMPTY_INPUT, TankInput, TankSlotConfig } from '../GameTypes';

export interface LockstepFramePacket {
    type: 'input_frame';
    roomId: string;
    tick: number;
    inputs: Record<number, TankInput>;
    stateHash?: number;
}

export interface RoomStartPacket {
    type: 'match_start';
    roomId: string;
    seed: number;
    targetScore: number;
    slots: TankSlotConfig[];
}

export type NetPacket = LockstepFramePacket | RoomStartPacket;

export interface IMatchTransport {
    readonly mode: 'local' | 'online';
    readonly connected: boolean;
    submitLocalInput(tick: number, tankId: number, input: TankInput): void;
    pollFrame(tick: number): Record<number, TankInput> | null;
    reset(): void;
}

/** 量化输入帧（压缩到 1 字节位掩码，适合低带宽联机锁步传输） */
export function encodeTankInputByte(input: TankInput): number {
    const m = input.move > 0.25 ? 2 : input.move < -0.25 ? 1 : 0;
    const t = input.turn > 0.25 ? 2 : input.turn < -0.25 ? 1 : 0;
    const f = input.fire ? 1 : 0;
    return (m & 0b11) | ((t & 0b11) << 2) | (f << 4);
}

export function decodeTankInputByte(byte: number): TankInput {
    const mBits = byte & 0b11;
    const tBits = (byte >>> 2) & 0b11;
    const fBit = (byte >>> 4) & 1;
    return {
        move: mBits === 2 ? 1 : mBits === 1 ? -1 : 0,
        turn: tBits === 2 ? 1 : tBits === 1 ? -1 : 0,
        fire: fBit === 1,
    };
}

export function serializePacket(pkt: NetPacket): string {
    return JSON.stringify(pkt);
}

export function deserializePacket(raw: string): NetPacket {
    const parsed = JSON.parse(raw);
    if (!parsed || (parsed.type !== 'input_frame' && parsed.type !== 'match_start')) {
        throw new Error('Invalid TankArena net packet');
    }
    return parsed as NetPacket;
}

/**
 * 纯单机本地帧传输器：当帧收集完本地玩家与 AI 的输入后立即就绪
 */
export class LocalMatchTransport implements IMatchTransport {
    public readonly mode = 'local' as const;
    public readonly connected = true;
    private frameBuffer = new Map<number, Record<number, TankInput>>();

    public submitLocalInput(tick: number, tankId: number, input: TankInput): void {
        let bucket = this.frameBuffer.get(tick);
        if (!bucket) {
            bucket = {};
            this.frameBuffer.set(tick, bucket);
        }
        bucket[tankId] = {
            move: Math.max(-1, Math.min(1, input.move)),
            turn: Math.max(-1, Math.min(1, input.turn)),
            fire: Boolean(input.fire),
        };
    }

    public pollFrame(tick: number): Record<number, TankInput> | null {
        const bucket = this.frameBuffer.get(tick);
        if (!bucket) return null;
        this.frameBuffer.delete(tick);
        return bucket;
    }

    public reset(): void {
        this.frameBuffer.clear();
    }
}

/**
 * 联机锁步 WebSocket 传输预留实现（支持输入延迟缓冲与断线重连帧号对齐）
 */
export class RemoteLockstepStub implements IMatchTransport {
    public readonly mode = 'online' as const;
    public connected = false;
    private readonly expectedTankIds: number[];
    private readonly frames = new Map<number, Record<number, TankInput>>();

    constructor(expectedTankIds: number[]) {
        this.expectedTankIds = [...expectedTankIds];
    }

    public submitLocalInput(tick: number, tankId: number, input: TankInput): void {
        this.receiveRemoteInput(tick, tankId, input);
    }

    public receiveRemoteInput(tick: number, tankId: number, input: TankInput): void {
        let bucket = this.frames.get(tick);
        if (!bucket) {
            bucket = {};
            this.frames.set(tick, bucket);
        }
        bucket[tankId] = input;
    }

    public pollFrame(tick: number): Record<number, TankInput> | null {
        const bucket = this.frames.get(tick);
        if (!bucket) return null;
        for (const id of this.expectedTankIds) {
            if (!(id in bucket)) return null;
        }
        this.frames.delete(tick);
        const out: Record<number, TankInput> = {};
        for (const id of this.expectedTankIds) {
            out[id] = bucket[id] || EMPTY_INPUT;
        }
        return out;
    }

    public reset(): void {
        this.frames.clear();
    }
}
