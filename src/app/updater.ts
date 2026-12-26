// Keeps the published app (GitHub Pages, also when installed as a desktop/iPad app) on the
// latest version. Installed apps stay open for days and GitHub Pages caches index.html for
// ~10 minutes, so a new deploy was never picked up. The build writes version.json with its id;
// the app checks it (bypassing every cache) at start, every 5 minutes and whenever the window
// comes back to the front, and offers to reload when the id differs. Nothing is lost on
// reload: scripts, lists and layout are saved in the browser.
// The Windows app also asks its local server to download new versions (see public/windows/servidor.ps1).
import { h } from './ui';

const CHECK_MS = 5 * 60_000;
let banner: HTMLElement | null = null;

async function latestBuild(): Promise<string | null> {
    try {
        const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const data = (await res.json()) as { build?: string };
        return typeof data.build === 'string' ? data.build : null;
    } catch {
        return null; // offline, or the local dev server (no version.json)
    }
}

function showBanner(): void {
    if (banner) return;
    const reload = h('button.oc-update-btn', { type: 'button', text: 'Actualizar' });
    const later = h('button.oc-update-later', { type: 'button', text: 'Después', 'aria-label': 'Recordar después' });
    banner = h('div.oc-update', { role: 'status' }, h('span.oc-update-dot'), h('span', { text: 'Hay una versión nueva de Outliners Charts.' }), later, reload);
    reload.onclick = () => location.reload();
    later.onclick = () => {
        banner?.remove();
        banner = null;
    };
    document.body.append(banner);
}

/** The Windows app (served by its local server on localhost): ask that server to fetch the
 *  latest version from GitHub Pages. It answers at once and downloads in the background;
 *  while it says "descargando", ask again every 20 s. */
const IS_LOCAL_APP = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
let followUp: number | undefined;

async function askLocalServer(): Promise<void> {
    try {
        const res = await fetch(`${import.meta.env.BASE_URL}api/actualizar?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const { estado } = (await res.json()) as { estado?: string };
        if (estado === 'descargando' && followUp === undefined) {
            followUp = window.setTimeout(() => {
                followUp = undefined;
                void check();
            }, 20_000);
        }
    } catch {
        /* not the Windows app's server (dev server, preview) */
    }
}

async function check(): Promise<void> {
    if (IS_LOCAL_APP) await askLocalServer();
    const latest = await latestBuild();
    if (!latest || latest === __BUILD_ID__) return;
    // Hidden window (minimized, other tab): reload quietly so it is current when it comes back.
    if (document.visibilityState === 'hidden') location.reload();
    else showBanner();
}

export function startUpdater(): void {
    if (import.meta.env.DEV) return;
    void check();
    window.setInterval(() => void check(), CHECK_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void check();
    });
    window.addEventListener('online', () => void check());
}
