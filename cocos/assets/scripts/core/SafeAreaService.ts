/**
 * 屏幕适配与微信胶囊避让服务（1280×720 横屏基准）
 */
import { ResolutionPolicy, screen, view } from 'cc';

const DESIGN_W = 1280;
const DESIGN_H = 720;
const DESIGN_ASPECT = DESIGN_W / DESIGN_H;

export interface ScreenMetrics {
    W: number;
    H: number;
    capsuleLeft: number;
    capsuleBottom: number;
    isTouchDevice: boolean;
}

export class SafeAreaService {
    private static _inst: SafeAreaService | null = null;
    public static get inst(): SafeAreaService {
        if (!this._inst) this._inst = new SafeAreaService();
        return this._inst;
    }

    public measure(): ScreenMetrics {
        const win = screen.windowSize;
        const pw = Math.max(1, win?.width || DESIGN_W);
        const ph = Math.max(1, win?.height || DESIGN_H);
        const aspect = pw / ph;

        if (aspect >= DESIGN_ASPECT) {
            view.setDesignResolutionSize(DESIGN_W, DESIGN_H, ResolutionPolicy.FIXED_HEIGHT);
        } else {
            view.setDesignResolutionSize(DESIGN_W, DESIGN_H, ResolutionPolicy.FIXED_WIDTH);
        }

        const vis = view.getVisibleSize();
        const W = Math.max(DESIGN_W, Math.round(vis?.width || DESIGN_W));
        const H = Math.max(DESIGN_H, Math.round(vis?.height || DESIGN_H));

        let capsuleLeft = W - 110;
        let capsuleBottom = 46;
        const wxObj = (globalThis as any).wx;
        let isTouchDevice = Boolean(wxObj);
        if (!isTouchDevice && typeof navigator !== 'undefined') {
            isTouchDevice = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');
        }

        if (wxObj && typeof wxObj.getMenuButtonBoundingClientRect === 'function' && typeof wxObj.getSystemInfoSync === 'function') {
            try {
                const sysInfo = wxObj.getSystemInfoSync();
                const cap = wxObj.getMenuButtonBoundingClientRect();
                if (sysInfo && cap && sysInfo.windowWidth > 0 && sysInfo.windowHeight > 0) {
                    const sx = W / sysInfo.windowWidth;
                    const sy = H / sysInfo.windowHeight;
                    capsuleLeft = Math.round(cap.left * sx);
                    capsuleBottom = Math.round(cap.bottom * sy);
                }
            } catch {
                // ignore
            }
        }

        return { W, H, capsuleLeft, capsuleBottom, isTouchDevice };
    }
}
