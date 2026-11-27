import { assert, createSuiteRunner, isDirectMain, runStandalone } from './helpers.mjs';

const { ARENA_DEFAULTS, DEFAULT_SLOTS } = await import('../../assets/scripts/GameTypes.ts');
const {
    LocalMatchTransport,
    RemoteLockstepStub,
    decodeTankInputByte,
    deserializePacket,
    encodeTankInputByte,
    serializePacket,
} = await import('../../assets/scripts/game/NetTransport.ts');
const { TankArenaEngine } = await import('../../assets/scripts/game/TankArenaEngine.ts');

export const suite = createSuiteRunner('联机锁步输入帧编解码与传输底座');

suite.test('TankInput 单字节位掩码无损编解码', () => {
    for (const move of [-1, 0, 1]) {
        for (const turn of [-1, 0, 1]) {
            for (const fire of [false, true]) {
                const byte = encodeTankInputByte({ move, turn, fire });
                const dec = decodeTankInputByte(byte);
                assert.deepEqual(dec, { move, turn, fire });
            }
        }
    }
});

suite.test('联机协议包序列化与反序列化校验', () => {
    const pkt = {
        type: 'input_frame',
        roomId: 'room_001',
        tick: 120,
        inputs: { 0: { move: 1, turn: -1, fire: true } },
        stateHash: 31415926,
    };
    const raw = serializePacket(pkt);
    const parsed = deserializePacket(raw);
    assert.deepEqual(parsed, pkt);
});

suite.test('RemoteLockstepStub 在 4 路输入齐全前阻塞，齐全后两端引擎零偏差', () => {
    const stubA = new RemoteLockstepStub([0, 1, 2, 3]);
    const stubB = new RemoteLockstepStub([0, 1, 2, 3]);
    const engA = new TankArenaEngine({ seed: 5566, slots: [...DEFAULT_SLOTS] });
    const engB = new TankArenaEngine({ seed: 5566, slots: [...DEFAULT_SLOTS] });

    for (let tick = 0; tick < 60; tick++) {
        stubA.receiveRemoteInput(tick, 0, { move: 1, turn: 0, fire: tick === 10 });
        assert.equal(stubA.pollFrame(tick), null, '未收齐 4 路输入时不得推进帧');
        for (const id of [1, 2, 3]) {
            stubA.receiveRemoteInput(tick, id, { move: id % 2 ? 1 : -1, turn: 1, fire: false });
        }
        // B 端乱序到达
        for (const id of [3, 1, 0, 2]) {
            stubB.receiveRemoteInput(
                tick,
                id,
                id === 0 ? { move: 1, turn: 0, fire: tick === 10 } : { move: id % 2 ? 1 : -1, turn: 1, fire: false },
            );
        }
        const fA = stubA.pollFrame(tick);
        const fB = stubB.pollFrame(tick);
        assert.ok(fA && fB);
        engA.step(ARENA_DEFAULTS.fixedDt, fA);
        engB.step(ARENA_DEFAULTS.fixedDt, fB);
    }

    assert.equal(engA.computeStateHash(), engB.computeStateHash(), '乱序网络帧锁步同步后两端状态必须完全一致');

    const local = new LocalMatchTransport();
    local.submitLocalInput(0, 0, { move: 2, turn: -2, fire: true });
    const lf = local.pollFrame(0);
    assert.deepEqual(lf[0], { move: 1, turn: -1, fire: true });
});

if (isDirectMain(import.meta.url)) await runStandalone(suite);
