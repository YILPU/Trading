// Crisp chart on scaled screens (Windows at 125 % / 150 %, some laptops and tablets).
//
// A canvas is only sharp when its top-left corner sits exactly on a screen pixel. With the
// screen scaled to 125 %, a pane that starts 39 CSS px down starts at screen pixel 48.75, and
// the browser then resamples the whole canvas a quarter pixel over: every candle, wick and line
// comes out soft. Each chart canvas is nudged here by that fraction (never more than a pixel),
// so it lands on the pixel grid. Runs when the layout or the screen scale changes.
const nudged = new WeakMap<HTMLCanvasElement, { x: number; y: number }>();

function snapAll(): void {
    const dpr = window.devicePixelRatio || 1;
    if (Number.isInteger(dpr) && dpr === 1) {
        // Nothing to correct at 100 %: clear any earlier nudge (screen moved between monitors).
        document.querySelectorAll<HTMLCanvasElement>('canvas[data-oc-snap]').forEach((c) => {
            c.style.translate = '';
            c.removeAttribute('data-oc-snap');
            nudged.delete(c);
        });
        return;
    }
    for (const c of document.querySelectorAll<HTMLCanvasElement>('canvas')) {
        if (!c.offsetParent || c.clientWidth < 40 || c.clientHeight < 40) continue;
        const prev = nudged.get(c) ?? { x: 0, y: 0 };
        const r = c.getBoundingClientRect();
        const baseX = r.left - prev.x;
        const baseY = r.top - prev.y;
        const x = (Math.round(baseX * dpr) - baseX * dpr) / dpr;
        const y = (Math.round(baseY * dpr) - baseY * dpr) / dpr;
        if (Math.abs(x - prev.x) < 0.001 && Math.abs(y - prev.y) < 0.001) continue;
        c.style.translate = `${x.toFixed(4)}px ${y.toFixed(4)}px`;
        c.setAttribute('data-oc-snap', '');
        nudged.set(c, { x, y });
    }
}

export function installPixelSnap(): void {
    // Debounced: the chart restyles many small elements while the mouse moves.
    let timer: number | undefined;
    const schedule = (): void => {
        if (timer !== undefined) return;
        timer = window.setTimeout(() => {
            timer = undefined;
            snapAll();
        }, 150);
    };
    window.addEventListener('resize', schedule);
    // Pane added or removed, panel opened, divider dragged: the layout moved.
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'width', 'height'] });
    // Screen scale changes (window dragged to another monitor, browser zoom).
    const watchDpr = (): void => {
        const mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        mq.addEventListener('change', () => {
            schedule();
            watchDpr();
        }, { once: true });
    };
    watchDpr();
    schedule();
}
