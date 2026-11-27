/**
 * 极速零依赖前馈神经网络推理与反向传播模块（纯 TypeScript / Float32Array）
 *
 * 支持：
 *  - 零 GC 前向推理（forward / forwardScalar）
 *  - 监督模仿学习：MSE / BCE / Listwise Softmax KL 排序蒸馏（精确对齐 argmax 动作选择！）
 *  - 强化学习子空间微调：支持仅抽取/写入最后一层 readout 权重，与特征残差连接联合优化
 */

export interface LayerSpec {
    inDim: number;
    outDim: number;
    activation: 'tanh' | 'linear';
}

export function sigmoid(x: number): number {
    if (x >= 0) {
        const z = Math.exp(-x);
        return 1 / (1 + z);
    }
    const z = Math.exp(x);
    return z / (1 + z);
}

export class TinyMLP {
    public readonly specs: LayerSpec[];
    public readonly paramCount: number;
    public readonly lastLayerOffset: number;
    public readonly lastLayerCount: number;
    public readonly weights: Float32Array;
    private readonly buffers: Float32Array[];

    constructor(specs: LayerSpec[], flatWeights?: ArrayLike<number>) {
        this.specs = specs;
        let total = 0;
        let lastOff = 0;
        let lastCnt = 0;
        this.buffers = [];
        for (let i = 0; i < specs.length; i++) {
            const s = specs[i];
            const cnt = s.inDim * s.outDim + s.outDim;
            if (i === specs.length - 1) {
                lastOff = total;
                lastCnt = cnt;
            }
            total += cnt;
            this.buffers.push(new Float32Array(s.outDim));
        }
        this.paramCount = total;
        this.lastLayerOffset = lastOff;
        this.lastLayerCount = lastCnt;
        this.weights = new Float32Array(total);
        if (flatWeights) this.loadFlat(flatWeights);
    }

    public loadFlat(src: ArrayLike<number>, srcOffset = 0): void {
        const len = Math.min(this.paramCount, src.length - srcOffset);
        for (let i = 0; i < len; i++) this.weights[i] = src[srcOffset + i];
    }

    public loadLastLayer(src: ArrayLike<number>, srcOffset = 0): void {
        for (let i = 0; i < this.lastLayerCount; i++) {
            this.weights[this.lastLayerOffset + i] = src[srcOffset + i];
        }
    }

    public initXavier(nextRand: () => number): void {
        let offset = 0;
        for (const { inDim, outDim } of this.specs) {
            const limit = Math.sqrt(6 / (inDim + outDim));
            const matCount = inDim * outDim;
            for (let i = 0; i < matCount; i++) {
                this.weights[offset + i] = (nextRand() * 2 - 1) * limit;
            }
            for (let o = 0; o < outDim; o++) this.weights[offset + matCount + o] = 0;
            offset += matCount + outDim;
        }
    }

    public forward(input: ArrayLike<number>): Float32Array {
        let cur: ArrayLike<number> = input;
        let offset = 0;
        const w = this.weights;

        for (let li = 0; li < this.specs.length; li++) {
            const { inDim, outDim, activation } = this.specs[li];
            const out = this.buffers[li];
            const biasOffset = offset + inDim * outDim;

            for (let o = 0; o < outDim; o++) {
                let sum = w[biasOffset + o];
                const rowOff = offset + o * inDim;
                for (let i = 0; i < inDim; i++) sum += w[rowOff + i] * cur[i];
                out[o] = activation === 'tanh' ? Math.tanh(sum) : sum;
            }
            offset = biasOffset + outDim;
            cur = out;
        }
        return this.buffers[this.buffers.length - 1];
    }

    public forwardScalar(input: ArrayLike<number>): number {
        return this.forward(input)[0];
    }

    /** 反向传播单样本标量梯度 dL/dOut */
    public backpropScalar(input: ArrayLike<number>, dOut: number, gradOut: Float32Array): number {
        const acts: Float32Array[] = [];
        const x0 = new Float32Array(this.specs[0].inDim);
        for (let i = 0; i < x0.length; i++) x0[i] = input[i];
        acts.push(x0);

        let offset = 0;
        const layerOffsets: number[] = [];
        const w = this.weights;
        for (let li = 0; li < this.specs.length; li++) {
            layerOffsets.push(offset);
            const { inDim, outDim, activation } = this.specs[li];
            const prev = acts[li];
            const a = new Float32Array(outDim);
            const biasOffset = offset + inDim * outDim;
            for (let o = 0; o < outDim; o++) {
                let sum = w[biasOffset + o];
                const rowOff = offset + o * inDim;
                for (let i = 0; i < inDim; i++) sum += w[rowOff + i] * prev[i];
                a[o] = activation === 'tanh' ? Math.tanh(sum) : sum;
            }
            acts.push(a);
            offset = biasOffset + outDim;
        }

        const pred = acts[acts.length - 1][0];
        let delta = new Float32Array([dOut]);
        for (let li = this.specs.length - 1; li >= 0; li--) {
            const { inDim, outDim, activation } = this.specs[li];
            const prevAct = acts[li];
            const curAct = acts[li + 1];
            const lOff = layerOffsets[li];
            const biasOff = lOff + inDim * outDim;

            const dz = new Float32Array(outDim);
            for (let o = 0; o < outDim; o++) {
                const deriv = activation === 'tanh' ? 1 - curAct[o] * curAct[o] : 1;
                dz[o] = delta[o] * deriv;
                gradOut[biasOff + o] += dz[o];
                const rowOff = lOff + o * inDim;
                for (let i = 0; i < inDim; i++) gradOut[rowOff + i] += dz[o] * prevAct[i];
            }

            if (li > 0) {
                const nextDelta = new Float32Array(inDim);
                for (let i = 0; i < inDim; i++) {
                    let s = 0;
                    for (let o = 0; o < outDim; o++) s += w[lOff + o * inDim + i] * dz[o];
                    nextDelta[i] = s;
                }
                delta = nextDelta;
            }
        }
        return pred;
    }

    public accumulateGrad(
        input: ArrayLike<number>,
        target: number,
        lossKind: 'mse' | 'bce',
        gradOut: Float32Array,
        sampleWeight = 1,
    ): number {
        const pred = this.forwardScalar(input);
        let loss: number;
        let dOut: number;
        if (lossKind === 'bce') {
            const p = Math.max(1e-6, Math.min(1 - 1e-6, sigmoid(pred)));
            loss = -(target * Math.log(p) + (1 - target) * Math.log(1 - p)) * sampleWeight;
            dOut = (p - target) * sampleWeight;
        } else {
            const diff = pred - target;
            loss = 0.5 * diff * diff * sampleWeight;
            dOut = diff * sampleWeight;
        }
        this.backpropScalar(input, dOut, gradOut);
        return loss;
    }

    /**
     * Listwise Softmax 排序蒸馏损失（KL + 轻量 MSE 锚定）：
     * 专门对齐候选动作集合里的 argmax 排序，杜绝单纯 MSE 丢失最优动作边界！
     */
    public accumulateListwiseGrad(
        inputs: Array<ArrayLike<number>>,
        teacherScores: number[],
        gradOut: Float32Array,
        temperature = 0.35,
    ): { loss: number; top1Match: boolean } {
        const n = inputs.length;
        const preds = new Float32Array(n);
        let maxP = -Infinity;
        let maxT = -Infinity;
        let argmaxP = 0;
        let argmaxT = 0;

        for (let i = 0; i < n; i++) {
            const p = this.forwardScalar(inputs[i]);
            preds[i] = p;
            if (p > maxP) {
                maxP = p;
                argmaxP = i;
            }
            if (teacherScores[i] > maxT) {
                maxT = teacherScores[i];
                argmaxT = i;
            }
        }

        const invT = 1 / temperature;
        const probP = new Float32Array(n);
        const probT = new Float32Array(n);
        let sumP = 0;
        let sumT = 0;
        for (let i = 0; i < n; i++) {
            probP[i] = Math.exp((preds[i] - maxP) * invT);
            probT[i] = Math.exp((teacherScores[i] - maxT) * invT);
            sumP += probP[i];
            sumT += probT[i];
        }

        let loss = 0;
        for (let i = 0; i < n; i++) {
            const pp = Math.max(1e-7, probP[i] / sumP);
            const pt = Math.max(1e-7, probT[i] / sumT);
            loss += -pt * Math.log(pp);
            const dKl = (pp - pt) * invT;
            const dMse = 0.08 * (preds[i] - teacherScores[i]) / n;
            this.backpropScalar(inputs[i], dKl + dMse, gradOut);
        }
        return { loss, top1Match: argmaxP === argmaxT };
    }
}
