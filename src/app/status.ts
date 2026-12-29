// Connection status in the topbar: provider of the active chart and whether its data is live,
// delayed (no update for a while) or offline. Also feeds the chart's live price to the quote
// feed (alerts on the charted symbol) and turns data errors into readable messages.
import type { Vela } from '@luxalgo/vela';
import { registerWidgetAction, registerWidgetAttachment, type WidgetContext } from '@luxalgo/vela/plugin';
import { normalizeSymbol, publishFromChart, quotes } from '../market/feed';
import { isMacroProvider } from '../market/macro';
import { tradfiOf } from '../market/tradfi';

const PROVIDER: Record<string, string> = {
    binance: 'Binance',
    coinbase: 'Coinbase',
    hyperliquid: 'Hyperliquid',
    bingx: 'BingX',
    economics: 'Datos macro',
    fx: 'Divisas',
    fx_idc: 'Divisas',
};
/** No live update for this long: the chart's prices are no longer current. */
const STALE_MS = 60_000;
/** Waits between reconnection attempts while the data stays stale. */
const RETRY_MS = [0, 60_000, 120_000, 300_000];

const fmtAgo = (ms: number): string => {
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/**
 * Banner over the chart when its prices are not current: no internet, the live feed stopped
 * (sleep, network change, exchange hiccup) or a TradFi market with no trading. Hidden while
 * everything is live; a short green note confirms the recovery.
 */
class DataBanner {
    private el: HTMLElement | null = null;
    private hideTimer: number | undefined;
    constructor(private readonly host: HTMLElement) {}

    show(kind: 'offline' | 'stale' | 'closed' | 'ok', text: string): void {
        if (!this.el) {
            this.el = document.createElement('div');
            this.el.className = 'oc-databanner';
            this.el.setAttribute('role', 'status');
            this.el.setAttribute('aria-live', 'polite');
            this.host.appendChild(this.el);
        }
        window.clearTimeout(this.hideTimer);
        this.el.dataset.kind = kind;
        if (this.el.textContent !== text) this.el.textContent = text;
        this.el.hidden = false;
        if (kind === 'ok') this.hideTimer = window.setTimeout(() => this.hide(), 4000);
    }

    hide(): void {
        window.clearTimeout(this.hideTimer);
        if (this.el) this.el.hidden = true;
    }

    get visibleKind(): string | null {
        return this.el && !this.el.hidden ? (this.el.dataset.kind ?? null) : null;
    }

    destroy(): void {
        window.clearTimeout(this.hideTimer);
        this.el?.remove();
    }
}

type Level = 'live' | 'delayed' | 'offline' | 'connecting';

function render(btnEl: HTMLElement, level: Level, text: string, title: string): void {
    let dot = btnEl.querySelector<HTMLElement>('.oc-status-dot');
    let label = btnEl.querySelector<HTMLElement>('.oc-status-text');
    if (!dot || !label) {
        btnEl.replaceChildren();
        dot = document.createElement('span');
        dot.className = 'oc-status-dot';
        label = document.createElement('span');
        label.className = 'oc-status-text';
        btnEl.append(dot, label);
    }
    btnEl.dataset.level = level;
    btnEl.classList.add('oc-status');
    if (label.textContent !== text) label.textContent = text;
    btnEl.title = title;
    btnEl.setAttribute('aria-label', `Estado de conexión: ${text}`);
}

export function registerStatus(): void {
    registerWidgetAction({
        id: 'oc.status',
        target: 'topbar',
        label: 'Estado de conexión',
        order: -100,
        run: (ctx) => {
            const m = ctx.chart.market;
            ctx.toast(`${PROVIDER[m.provider ?? ''] ?? m.provider ?? '—'} · ${m.symbol ?? ''} · ${navigator.onLine ? 'red disponible' : 'sin red'}`, 'info');
        },
    });

    registerWidgetAttachment({
        id: 'oc.status',
        mount(ctx: WidgetContext) {
            let chart: Vela | null = null;
            let offs: Array<() => void> = [];
            let lastBar = 0;
            let loading = true;
            const banner = new DataBanner(ctx.host);
            let attempts = 0;
            let lastAttempt = 0;
            let hiddenAt = 0;
            // A quiet market (an illiquid coin, late at night) also goes a minute without a
            // trade. Before raising the alarm, Binance is asked for the current price: if it is
            // the one on the chart, the feed is fine and nothing is shown.
            let quietUntil = 0;
            let checking = false;
            let lastCheck = 0;
            const checkQuiet = async (symbol: string): Promise<void> => {
                const m = /^BINANCE:([A-Z0-9]+?)(\.P)?$/i.exec(symbol);
                if (!m || checking || Date.now() - lastCheck < 30_000) return;
                checking = true;
                lastCheck = Date.now();
                try {
                    const url = m[2] ? `https://fapi.binance.com/fapi/v1/ticker/price?symbol=${m[1]!.toUpperCase()}` : `https://api.binance.com/api/v3/ticker/price?symbol=${m[1]!.toUpperCase()}`;
                    const r = await fetch(url, { cache: 'no-store' });
                    const { price } = (await r.json()) as { price?: string };
                    const onChart = quotes.get(normalizeSymbol(symbol))?.price;
                    if (price !== undefined && onChart !== undefined && Math.abs(Number(price) - onChart) <= Math.abs(onChart) * 1e-9) quietUntil = Date.now() + 60_000;
                } catch {
                    /* the check itself failed: keep the warning */
                } finally {
                    checking = false;
                }
            };

            // Ask the chart to fetch again and re-open its live feed (the same call that loads
            // more history; one more bar so it is never a no-op).
            const reconnect = (): void => {
                if (!chart) return;
                attempts++;
                lastAttempt = Date.now();
                const bars = chart.market.bars ?? 3000;
                void Promise.resolve(chart.setMarket({ bars: bars + 1 })).catch(() => undefined);
            };

            const bind = (): void => {
                if (chart === ctx.chart) return;
                for (const off of offs) off();
                chart = ctx.chart;
                // The clock starts now: a feed that never delivers is flagged too, not only one
                // that stops (the chart may have finished loading before this attached).
                lastBar = Date.now();
                loading = false;
                offs = [
                    chart.on('bar', (b) => {
                        if (attempts > 0 || banner.visibleKind === 'stale' || banner.visibleKind === 'offline') {
                            banner.show('ok', 'Precios en vivo de nuevo');
                        }
                        attempts = 0;
                        lastBar = Date.now();
                        loading = false;
                        publishFromChart(normalizeSymbol(ctx.symbol), b.close);
                    }),
                    chart.on('load:start', () => {
                        loading = true;
                    }),
                    chart.on('load:end', () => {
                        loading = false;
                        lastBar = Date.now();
                    }),
                    chart.on('market:changed', () => {
                        lastBar = Date.now();
                        attempts = 0;
                        banner.hide();
                    }),
                    chart.on('data:unavailable', (e) => {
                        const why = e.reason === 'timeframe' ? `la temporalidad no está disponible para ${e.symbol}${e.finest ? ` (mínima: ${e.finest})` : ''}` : `no hay datos para ${e.symbol} (${e.reason})`;
                        ctx.toast(`Datos no disponibles: ${why}`, 'error');
                    }),
                    chart.on('data:unresolved', (e) => ctx.toast(`Ningún proveedor reconoce «${e.symbol}»`, 'error')),
                ];
            };

            const tick = (): void => {
                bind();
                const el = ctx.host.querySelector<HTMLElement>('[data-action-id="oc.status"]');
                if (!el || !chart) return;
                const m = chart.market;
                const provider = PROVIDER[m.provider ?? ''] ?? m.provider ?? '—';
                let level: Level;
                let text: string;
                if (!navigator.onLine || m.offline) {
                    level = 'offline';
                    text = 'Sin conexión';
                } else if (loading && !lastBar) {
                    level = 'connecting';
                    text = 'Conectando…';
                } else if (isMacroProvider(m.provider)) {
                    // Official figures: daily or monthly, never a live tape.
                    render(el, 'live', `${provider} · Oficial`, `Proveedor: ${provider}\nSímbolo: ${m.symbol ?? '—'}\nDatos oficiales (bancos centrales, FMI, OCDE) descargados por el servidor local, sin claves.\nSe actualizan cada 6 a 12 horas.`);
                    return;
                } else if (lastBar && Date.now() - lastBar > STALE_MS && Date.now() < quietUntil) {
                    level = 'live';
                    text = 'En vivo · sin operaciones';
                } else if (lastBar && Date.now() - lastBar > STALE_MS) {
                    level = 'delayed';
                    text = 'Retrasado';
                } else {
                    level = 'live';
                    text = 'En vivo';
                }
                // Banner over the chart, and reconnection while the feed stays silent.
                const silent = lastBar ? Date.now() - lastBar : 0;
                const isTradfi = !!tradfiOf(m.symbol ?? '');
                if (level === 'offline') {
                    banner.show('offline', 'Sin conexión a internet: los precios del gráfico no se están actualizando');
                } else if (level === 'delayed' && Date.now() < quietUntil) {
                    if (banner.visibleKind && banner.visibleKind !== 'ok') banner.hide();
                } else if (level === 'delayed' && /^BINANCE:/i.test(m.symbol ?? '') && (checking || lastCheck < lastBar + STALE_MS)) {
                    void checkQuiet(m.symbol ?? ''); // wait for the answer before warning or reconnecting
                } else if (level === 'delayed') {
                    void checkQuiet(m.symbol ?? '');
                    const wait = RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)] * (isTradfi ? 4 : 1);
                    if (Date.now() - lastAttempt >= wait) reconnect();
                    if (isTradfi) banner.show('closed', `${m.symbol?.replace(/^BINANCE:/, '') ?? ''}: sin operaciones desde hace ${fmtAgo(silent)} (mercado TradFi cerrado o sin actividad)`);
                    else banner.show('stale', `Sin precios nuevos desde hace ${fmtAgo(silent)} · reconectando${attempts > 1 ? ` (intento ${attempts})` : ''}…`);
                } else if (banner.visibleKind && banner.visibleKind !== 'ok') {
                    banner.hide();
                }
                const ago = lastBar ? `${Math.round((Date.now() - lastBar) / 1000)} s` : '—';
                render(el, level, `${provider} · ${text}`, `Proveedor: ${provider}\nSímbolo: ${m.symbol ?? '—'}\nÚltima actualización: hace ${ago}\nDatos en tiempo real vía API pública (sin claves).`);
            };
            // Back online, or back from sleep / another app (iPad): reconnect at once if silent.
            const onOnline = (): void => {
                if (lastBar && Date.now() - lastBar > 5000) reconnect();
                tick();
            };
            const onVisibility = (): void => {
                if (document.hidden) {
                    hiddenAt = Date.now();
                    return;
                }
                if (hiddenAt && Date.now() - hiddenAt > STALE_MS && lastBar && Date.now() - lastBar > 5000) reconnect();
                hiddenAt = 0;
                tick();
            };
            const timer = window.setInterval(tick, 1000);
            window.addEventListener('online', onOnline);
            window.addEventListener('offline', tick);
            document.addEventListener('visibilitychange', onVisibility);
            tick();
            return () => {
                window.clearInterval(timer);
                window.removeEventListener('online', onOnline);
                window.removeEventListener('offline', tick);
                document.removeEventListener('visibilitychange', onVisibility);
                banner.destroy();
                for (const off of offs) off();
            };
        },
    });
}
