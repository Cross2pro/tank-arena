/**
 * 跨端本地存档封装（兼容浏览器 localStorage、微信小游戏 wx.getStorageSync 与 Node 无头垫片）
 */
import { sys } from 'cc';

const KEY_PREFIX = 'tank_arena_v1_';

export class StorageService {
    private static _inst: StorageService | null = null;
    public static get inst(): StorageService {
        if (!this._inst) this._inst = new StorageService();
        return this._inst;
    }

    public getBool(key: string, fallback = false): boolean {
        const raw = this.getString(key, '');
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        return fallback;
    }

    public setBool(key: string, val: boolean): void {
        this.setString(key, val ? '1' : '0');
    }

    public getString(key: string, fallback = ''): string {
        const fullKey = KEY_PREFIX + key;
        try {
            const wxObj = (globalThis as any).wx;
            if (wxObj && typeof wxObj.getStorageSync === 'function') {
                const v = wxObj.getStorageSync(fullKey);
                return typeof v === 'string' && v.length > 0 ? v : fallback;
            }
            const v = sys.localStorage.getItem(fullKey);
            return v !== null && v !== undefined ? String(v) : fallback;
        } catch {
            return fallback;
        }
    }

    public setString(key: string, value: string): void {
        const fullKey = KEY_PREFIX + key;
        try {
            const wxObj = (globalThis as any).wx;
            if (wxObj && typeof wxObj.setStorageSync === 'function') {
                wxObj.setStorageSync(fullKey, value);
                return;
            }
            sys.localStorage.setItem(fullKey, value);
        } catch {
            // ignore
        }
    }
}
