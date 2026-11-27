/**
 * 极简 Cocos Creator 3.8 无头运行时垫片（供 tools/test 与 tools/playground 在 Node.js 直接加载 assets/scripts/*.ts）
 */
const memStorage = new Map();

export const sys = {
    localStorage: {
        getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
        setItem: (k, v) => memStorage.set(k, String(v)),
        removeItem: (k) => memStorage.delete(k),
        clear: () => memStorage.clear(),
    },
    isBrowser: false,
    isNative: false,
    platform: 'NODE_PLAYGROUND',
};

export function resetPlaygroundStorage() {
    memStorage.clear();
}

export class Color {
    constructor(r = 255, g = 255, b = 255, a = 255) {
        this.r = r;
        this.g = g;
        this.b = b;
        this.a = a;
    }
    set(r, g, b, a = 255) {
        this.r = r;
        this.g = g;
        this.b = b;
        this.a = a;
        return this;
    }
}

export class Vec2 {
    constructor(x = 0, y = 0) {
        this.x = x;
        this.y = y;
    }
    set(x, y) {
        this.x = x;
        this.y = y;
        return this;
    }
}

export class Vec3 {
    constructor(x = 0, y = 0, z = 0) {
        this.x = x;
        this.y = y;
        this.z = z;
    }
}

export class Component {
    constructor() {
        this.node = null;
    }
}

export class Graphics {
    clear() {}
    rect() {}
    roundRect() {}
    circle() {}
    moveTo() {}
    lineTo() {}
    close() {}
    fill() {}
    stroke() {}
}

export class UITransform {
    setContentSize() {}
    convertToNodeSpaceAR(p) {
        return p;
    }
}

export class BlockInputEvents {}

export class Label {
    static HorizontalAlign = { LEFT: 0, CENTER: 1, RIGHT: 2 };
    static VerticalAlign = { TOP: 0, CENTER: 1, BOTTOM: 2 };
    static Overflow = { NONE: 0, CLAMP: 1, SHRINK: 2, RESIZE_HEIGHT: 3 };
    constructor() {
        this.string = '';
    }
}

export const Layers = { Enum: { UI_2D: 1 << 25 } };

export class Node {
    static EventType = {
        TOUCH_START: 'touch-start',
        TOUCH_MOVE: 'touch-move',
        TOUCH_END: 'touch-end',
        TOUCH_CANCEL: 'touch-cancel',
    };
    constructor(name = 'Node') {
        this.name = name;
        this.children = [];
        this.parent = null;
        this.active = true;
        this._comps = [];
    }
    addChild(c) {
        c.parent = this;
        this.children.push(c);
    }
    removeAllChildren() {
        this.children = [];
    }
    addComponent(Ctor) {
        const inst = new Ctor();
        inst.node = this;
        this._comps.push(inst);
        return inst;
    }
    getComponent(Ctor) {
        return this._comps.find((c) => c instanceof Ctor) || null;
    }
    setPosition() {}
    setScale() {}
    on() {}
    off() {}
}

export const ResolutionPolicy = { FIXED_HEIGHT: 2, FIXED_WIDTH: 3, SHOW_ALL: 4 };
export const view = {
    getVisibleSize: () => ({ width: 1280, height: 720 }),
    setDesignResolutionSize: () => {},
    on: () => {},
    off: () => {},
};
export const screen = { windowSize: { width: 1280, height: 720 } };
export const input = { on: () => {}, off: () => {} };
export const Input = { EventType: { KEY_DOWN: 'key-down', KEY_UP: 'key-up' } };
export const KeyCode = {
    KEY_W: 87,
    KEY_A: 65,
    KEY_S: 83,
    KEY_D: 68,
    KEY_J: 74,
    KEY_V: 86,
    ARROW_UP: 38,
    ARROW_DOWN: 40,
    ARROW_LEFT: 37,
    ARROW_RIGHT: 39,
    SPACE: 32,
    ENTER: 13,
    ESCAPE: 27,
};
export const _decorator = { ccclass: () => (cls) => cls };
