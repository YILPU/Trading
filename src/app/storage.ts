// Small typed wrapper over localStorage. Every app key lives under the `oc.` prefix so the
// backup (src/app/backup.ts) can find them; the chart workspace itself is persisted by
// Vela under its own key (`persist: WORKSPACE_KEY` in main.ts).

export const WORKSPACE_KEY = 'outliners-charts';
const PREFIX = 'oc.';

export function load<T>(key: string, fallback: T): T {
    try {
        const raw = localStorage.getItem(PREFIX + key);
        return raw === null ? fallback : (JSON.parse(raw) as T);
    } catch {
        return fallback;
    }
}

export function save(key: string, value: unknown): void {
    try {
        localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (err) {
        console.warn('[storage] no se pudo guardar', key, err);
    }
}

export function remove(key: string): void {
    localStorage.removeItem(PREFIX + key);
}

/** Every app-owned key (without prefix) currently stored. */
export function appKeys(): string[] {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(PREFIX)) keys.push(k.slice(PREFIX.length));
    }
    return keys;
}

export const uid = (prefix = ''): string =>
    prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** Tiny event emitter used by the stores. */
export class Emitter<T = void> {
    private fns = new Set<(v: T) => void>();
    on(fn: (v: T) => void): () => void {
        this.fns.add(fn);
        return () => this.fns.delete(fn);
    }
    emit(v: T): void {
        for (const fn of [...this.fns]) fn(v);
    }
}

export function downloadText(filename: string, text: string, type = 'text/plain'): void {
    const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function pickFile(accept: string, multiple = false): Promise<File[]> {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        // En iPad / iPhone, Safari deja en gris los archivos cuya extensión no conoce (.pine)
        // e incluso .json según cómo se descargó: allí no se filtra y la app valida al leer.
        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        if (!isIOS) input.accept = accept;
        input.multiple = multiple;
        input.style.display = 'none';
        input.addEventListener('change', () => {
            resolve(input.files ? [...input.files] : []);
            input.remove();
        });
        document.body.appendChild(input);
        input.click();
    });
}

export async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        // Fallback for contexts without the async clipboard permission.
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
}

export const escapeHtml = (s: string): string =>
    s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
