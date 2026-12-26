// iPad / touch fix for Vela's dropdown menus (timeframes, chart type, settings…).
//
// Vela's menus are tuned for a mouse: the row is chosen through hover → press → click. A finger
// tap skips the hover and the first tap was lost — it took two taps to pick a timeframe on iPad.
// Here a tap on a menu row is replayed as the mouse sequence the menu expects (hover, press,
// release, click), and the browser's own click from that tap is swallowed so it can't land on
// whatever is under the menu once it closes, or on the row's invisible favorite star.
// A finger that moved (scrolling the list) is left alone.
const ROW = '.vela-menu-item';
const MOVE_TOLERANCE = 10;

export function installTouchMenuFix(): void {
    let start: { x: number; y: number } | null = null;
    let swallowUntil = 0;

    const mouse = (type: string, row: Element, x: number, y: number): void => {
        const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: type.endsWith('down') ? 1 : 0, view: window };
        row.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerType: 'mouse', pointerId: 1, isPrimary: true }) : type === 'click' ? new MouseEvent('click', { ...init, detail: 1 }) : new MouseEvent(type, init));
    };

    document.addEventListener(
        'pointerdown',
        (e) => {
            if (e.pointerType === 'mouse' || !e.isTrusted) return;
            const target = e.target as Element | null;
            const row = target?.closest?.(ROW);
            start = row ? { x: e.clientX, y: e.clientY } : null;
        },
        true,
    );

    document.addEventListener(
        'pointerup',
        (e) => {
            if (e.pointerType === 'mouse' || !e.isTrusted || !start) return;
            const { x, y } = start;
            start = null;
            if (Math.hypot(e.clientX - x, e.clientY - y) > MOVE_TOLERANCE) return;
            // The menu may have re-rendered its rows since the finger went down: use the row there now.
            const row = document.elementFromPoint(e.clientX, e.clientY)?.closest(ROW);
            if (!row) return;
            // On a touch screen the row's favorite star is invisible yet covers part of the row:
            // a tap anywhere on the row chooses it, replayed on the label, away from the star.
            const label = row.querySelector('.vela-menu-label') ?? row;
            const box = label.getBoundingClientRect();
            e.stopPropagation();
            const cx = box.left + Math.min(8, box.width / 2);
            const cy = box.top + box.height / 2;
            for (const type of ['pointermove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) mouse(type, label, cx, cy);
            swallowUntil = performance.now() + 700;
        },
        true,
    );

    // The tap's own (trusted) mouse emulation and click: already handled above.
    for (const type of ['mousedown', 'mouseup', 'click']) {
        document.addEventListener(
            type,
            (e) => {
                if (e.isTrusted && performance.now() < swallowUntil) {
                    e.stopPropagation();
                    e.preventDefault();
                    if (type === 'click') swallowUntil = 0;
                }
            },
            true,
        );
    }
}
