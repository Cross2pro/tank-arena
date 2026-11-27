/**
 * 联机架构底座（锁步输入帧协议 + 本地/网络传输抽象）
 *
 * 当前阶段默认运行 LocalMatchTransport（零延迟纯单机 + 3 路 AI），
 * 后续接入多人联机只需将服务端 WebSocket 地址接入 WebSocketMatchTransport，
 * 无需修改 TankArenaEngine 或任何战斗物理逻辑。
 */
import { EMPTY_INPUT } from '../GameTypes.js';
/** 量化输入帧（压缩到 1 字节位掩码，适合低带宽联机锁步传输） */
export function encodeTankInputByte(input) {
    const m = input.move > 0.25 ? 2 : input.move < -0.25 ? 1 : 0;
    const t = input.turn > 0.25 ? 2 : input.turn < -0.25 ? 1 : 0;
    const f = input.fire ? 1 : 0;
    return (m & 0b11) | ((t & 0b11) << 2) | (f << 4);
}
export function decodeTankInputByte(byte) {
    const mBits = byte & 0b11;
    const tBits = (byte >>> 2) & 0b11;
    const fBit = (byte >>> 4) & 1;
    return {
        move: mBits === 2 ? 1 : mBits === 1 ? -1 : 0,
        turn: tBits === 2 ? 1 : tBits === 1 ? -1 : 0,
        fire: fBit === 1,
    };
}
export function serializePacket(pkt) {
    return JSON.stringify(pkt);
}
export function deserializePacket(raw) {
    const parsed = JSON.parse(raw);
    if (!parsed || (parsed.type !== 'input_frame' && parsed.type !== 'match_start')) {
        throw new Error('Invalid TankArena net packet');
    }
    return parsed;
}
/**
 * 纯单机本地帧传输器：当帧收集完本地玩家与 AI 的输入后立即就绪
 */
export class LocalMatchTransport {
    mode = 'local';
    connected = true;
    frameBuffer = new Map();
    submitLocalInput(tick, tankId, input) {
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
    pollFrame(tick) {
        const bucket = this.frameBuffer.get(tick);
        if (!bucket)
            return null;
        this.frameBuffer.delete(tick);
        return bucket;
    }
    reset() {
        this.frameBuffer.clear();
    }
}
/**
 * 联机锁步 WebSocket 传输预留实现（支持输入延迟缓冲与断线重连帧号对齐）
 */
export class RemoteLockstepStub {
    mode = 'online';
    connected = false;
    expectedTankIds;
    frames = new Map();
    constructor(expectedTankIds) {
        this.expectedTankIds = [...expectedTankIds];
    }
    submitLocalInput(tick, tankId, input) {
        this.receiveRemoteInput(tick, tankId, input);
    }
    receiveRemoteInput(tick, tankId, input) {
        let bucket = this.frames.get(tick);
        if (!bucket) {
            bucket = {};
            this.frames.set(tick, bucket);
        }
        bucket[tankId] = input;
    }
    pollFrame(tick) {
        const bucket = this.frames.get(tick);
        if (!bucket)
            return null;
        for (const id of this.expectedTankIds) {
            if (!(id in bucket))
                return null;
        }
        this.frames.delete(tick);
        const out = {};
        for (const id of this.expectedTankIds) {
            out[id] = bucket[id] || EMPTY_INPUT;
        }
        return out;
    }
    reset() {
        this.frames.clear();
    }
}
