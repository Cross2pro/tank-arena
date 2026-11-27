/**
 * 极简纸感战术 UI 组件库（与 Tank Arena 竞技场白底黑线风格高度统一）
 */
import { BlockInputEvents, Color, EventTouch, Graphics, Label, Layers, Node, UITransform, Vec3 } from 'cc';
import { RGB } from '../GameTypes';

export const UI_PAL = {
    bg: [244, 246, 249] as RGB,
    card: [255, 255, 255] as RGB,
    border: [203, 213, 225] as RGB,
    dark: [15, 23, 42] as RGB,
    sub: [71, 85, 105] as RGB,
    muted: [148, 163, 184] as RGB,
    red: [220, 38, 38] as RGB,
    green: [22, 163, 74] as RGB,
    blue: [37, 99, 235] as RGB,
    amber: [217, 119, 6] as RGB,
    slateBtn: [241, 245, 249] as RGB,
};

export function c3(rgb: RGB, a = 255): Color {
    return new Color(rgb[0], rgb[1], rgb[2], a);
}

export function mkNode(name: string, parent: Node, w = 100, h = 40, x = 0, y = 0): Node {
    const n = new Node(name);
    n.layer = Layers.Enum.UI_2D;
    const ut = n.addComponent(UITransform);
    ut.setContentSize(w, h);
    n.setPosition(x, y, 0);
    parent.addChild(n);
    return n;
}

export function mkLabel(
    parent: Node,
    text: string,
    fontSize: number,
    color: RGB = UI_PAL.dark,
    x = 0,
    y = 0,
    opts: { bold?: boolean; maxW?: number; align?: 'left' | 'center' | 'right' } = {},
): Label {
    const n = mkNode('Label', parent, opts.maxW || 400, fontSize + 14, x, y);
    const lb = n.addComponent(Label);
    lb.string = text;
    lb.fontSize = fontSize;
    lb.lineHeight = Math.round(fontSize * 1.28);
    lb.color = c3(color);
    lb.isBold = Boolean(opts.bold);
    if (opts.align === 'left') lb.horizontalAlign = Label.HorizontalAlign.LEFT;
    else if (opts.align === 'right') lb.horizontalAlign = Label.HorizontalAlign.RIGHT;
    else lb.horizontalAlign = Label.HorizontalAlign.CENTER;
    lb.verticalAlign = Label.VerticalAlign.CENTER;
    if (opts.maxW) {
        lb.overflow = Label.Overflow.RESIZE_HEIGHT;
        lb.enableWrapText = true;
    }
    return lb;
}

export function drawCard(g: Graphics, w: number, h: number, fill: RGB = UI_PAL.card, border: RGB = UI_PAL.border, radius = 12): void {
    g.clear();
    // 轻量底部阴影
    g.fillColor = new Color(15, 23, 42, 20);
    g.roundRect(-w * 0.5 + 2, -h * 0.5 - 4, w, h, radius);
    g.fill();
    // 主卡片
    g.fillColor = c3(fill, 252);
    g.roundRect(-w * 0.5, -h * 0.5, w, h, radius);
    g.fill();
    g.strokeColor = c3(border, 255);
    g.lineWidth = 2;
    g.roundRect(-w * 0.5, -h * 0.5, w, h, radius);
    g.stroke();
}

export interface SimpleButton {
    node: Node;
    label: Label;
    setStyle: (fill: RGB, textColor: RGB, border?: RGB) => void;
}

export function mkButton(
    parent: Node,
    text: string,
    w: number,
    h: number,
    x: number,
    y: number,
    onClick: () => void,
    style: { fill?: RGB; textColor?: RGB; border?: RGB; fontSize?: number } = {},
): SimpleButton {
    const node = mkNode(`Btn_${text}`, parent, w, h, x, y);
    node.addComponent(BlockInputEvents);
    const g = node.addComponent(Graphics);

    let fill = style.fill || UI_PAL.dark;
    let textColor = style.textColor || [255, 255, 255];
    let border = style.border || fill;

    const redraw = (pressed = false) => {
        g.clear();
        const r = Math.min(12, h * 0.3);
        if (!pressed) {
            g.fillColor = new Color(15, 23, 42, 26);
            g.roundRect(-w * 0.5, -h * 0.5 - 3, w, h, r);
            g.fill();
        }
        g.fillColor = c3(fill, pressed ? 225 : 255);
        g.roundRect(-w * 0.5, -h * 0.5 + (pressed ? -1.5 : 0), w, h, r);
        g.fill();
        g.strokeColor = c3(border, 255);
        g.lineWidth = 2;
        g.roundRect(-w * 0.5, -h * 0.5 + (pressed ? -1.5 : 0), w, h, r);
        g.stroke();
    };
    redraw(false);

    const label = mkLabel(node, text, style.fontSize || 20, textColor, 0, 0, { bold: true });

    node.on(Node.EventType.TOUCH_START, (e: EventTouch) => {
        e.propagationStopped = true;
        node.setScale(new Vec3(0.97, 0.97, 1));
        redraw(true);
    });
    node.on(Node.EventType.TOUCH_CANCEL, () => {
        node.setScale(new Vec3(1, 1, 1));
        redraw(false);
    });
    node.on(Node.EventType.TOUCH_END, (e: EventTouch) => {
        e.propagationStopped = true;
        node.setScale(new Vec3(1, 1, 1));
        redraw(false);
        onClick();
    });

    return {
        node,
        label,
        setStyle(newFill: RGB, newText: RGB, newBorder?: RGB) {
            fill = newFill;
            textColor = newText;
            border = newBorder || newFill;
            label.color = c3(textColor);
            redraw(false);
        },
    };
}
