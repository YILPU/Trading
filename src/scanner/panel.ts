// «Escáner» side panel: runs the RSI PRO+ X signal (src/scanner/engine.ts, the Panel script's
// ADX + Squeeze Momentum logic) over every Binance USDⓈ-M perpetual — crypto and TradFi — or
// over the active watchlist, on one timeframe, and lists the markets that fired in the last
// candles. Closed candles only. Data: public REST endpoints (no keys); requests are paced so a
// full scan stays well under Binance's weight limit.
import { registerSidePanel, type WidgetContext } from '@luxalgo/vela/plugin';
import { btn, h, icon } from '../app/ui';
import { load, save } from '../app/storage';
import { computeSignals, DEFAULT_PARAMS, latestSignal, type Bar, type SignalParams } from './engine';
import { loadTradfi, tradfiOf } from '../market/tradfi';
import { normalizeSymbol, parseSymbol } from '../market/feed';
import * as store from '../watchlist/store';
import { formatPrice } from '../watchlist/panel';

const FAPI = 'https://fapi.binance.com/fapi/v1';
const LIMIT = 499; // weight 2 per request; the indicators are fully warmed up well before
const CONCURRENCY = 6;

type Universe = 'all' | 'crypto' | 'tradfi' | 'list';
type Mode = 'signal' | 'oversold' | 'overbought' | 'trend';

interface Settings {
    universe: Universe;
    tf: string;
    minVolM: number;
    lookback: number;
    mode: Mode;
    auto: boolean;
    params: SignalParams;
}

const TF: Array<[string, string, string, number]> = [
    // chart tf, label, Binance interval, minutes
    ['5', '5m', '5m', 5],
    ['15', '15m', '15m', 15],
    ['30', '30m', '30m', 30],
    ['60', '1h', '1h', 60],
    ['120', '2h', '2h', 120],
    ['240', '4h', '4h', 240],
    ['D', '1D', '1d', 1440],
];

const DEFAULTS: Settings = { universe: 'all', tf: '60', minVolM: 20, lookback: 3, mode: 'signal', auto: false, params: { ...DEFAULT_PARAMS } };

interface Market {
    symbol: string; // BTCUSDT
    base: string;
    tradfi: boolean;
    label?: string;
}

interface Row {
    market: Market;
    side: 'buy' | 'sell' | 'info';
    barsAgo: number;
    time: number;
    price: number;
    rsi: number;
    adx: number;
    adxUp: boolean;
    changePct: number;
    quoteVolume: number;
}

let exchangeInfo: Promise<Market[]> | null = null;
function allPerpetuals(): Promise<Market[]> {
    exchangeInfo ??= fetch(`${FAPI}/exchangeInfo`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((j: { symbols?: Array<{ symbol: string; contractType: string; status: string; baseAsset: string }> }) =>
            (j.symbols ?? [])
                .filter((s) => s.status === 'TRADING' && (s.contractType === 'PERPETUAL' || s.contractType === 'TRADIFI_PERPETUAL'))
                .map((s) => ({ symbol: s.symbol, base: s.baseAsset, tradfi: s.contractType === 'TRADIFI_PERPETUAL' })),
        )
        .catch((e: unknown) => {
            exchangeInfo = null;
            throw e;
        });
    return exchangeInfo;
}

async function fetchTickers(): Promise<Map<string, { changePct: number; quoteVolume: number; price: number }>> {
    const r = await fetch(`${FAPI}/ticker/24hr`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = (await r.json()) as Array<{ symbol: string; priceChangePercent: string; quoteVolume: string; lastPrice: string }>;
    return new Map(rows.map((x) => [x.symbol, { changePct: Number(x.priceChangePercent), quoteVolume: Number(x.quoteVolume), price: Number(x.lastPrice) }]));
}

async function fetchClosedBars(symbol: string, interval: string, signal: AbortSignal): Promise<Bar[]> {
    const r = await fetch(`${FAPI}/klines?symbol=${symbol}&interval=${interval}&limit=${LIMIT}`, { signal });
    if (r.status === 429 || r.status === 418) throw new Error('rate');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const k = (await r.json()) as Array<[number, string, string, string, string, string, number]>;
    const now = Date.now();
    return k.filter((x) => x[6] < now).map((x) => ({ time: x[0], open: +x[1], high: +x[2], low: +x[3], close: +x[4], volume: +x[5] }));
}

function beep(): void {
    try {
        const ac = new AudioContext();
        const o = ac.createOscillator();
        const g = ac.createGain();
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, ac.currentTime);
        g.gain.exponentialRampToValueAtTime(0.15, ac.currentTime + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.35);
        o.connect(g).connect(ac.destination);
        o.start();
        o.stop(ac.currentTime + 0.4);
    } catch {
        /* no audio */
    }
}

export function registerScannerPanel(): void {
    registerSidePanel({
        id: 'oc.scanner',
        title: 'Escáner RSI PRO+ X',
        icon: 'oc-scan',
        order: 12,
        width: 380,
        resizable: true,
        minWidth: 300,
        maxWidth: 680,
        mount(ctx: WidgetContext, body) {
            body.classList.add('oc-panel', 'oc-scan');
            const st: Settings = { ...DEFAULTS, ...load<Partial<Settings>>('scanner', {}) };
            st.params = { ...DEFAULT_PARAMS, ...(st.params ?? {}) };
            const persist = (): void => save('scanner', st);

            let rows: Row[] = [];
            let running: AbortController | null = null;
            let autoTimer = 0;
            const seen = new Set<string>(load<string[]>('scanner.seen', []));

            // ── Controls ──
            const sel = (opts: Array<[string, string]>, value: string, label: string, on: (v: string) => void): HTMLSelectElement => {
                const s = h('select.oc-select', { 'aria-label': label, title: label });
                for (const [v, t] of opts) s.append(h('option', { value: v, text: t, selected: v === value }));
                s.addEventListener('change', () => on(s.value));
                return s;
            };
            const uniSel = sel([['all', 'Cripto + TradFi'], ['crypto', 'Solo cripto'], ['tradfi', 'Solo TradFi'], ['list', 'Mi lista activa']], st.universe, 'Mercados', (v) => ((st.universe = v as Universe), persist()));
            const tfSel = sel(TF.map(([v, l]) => [v, l]), st.tf, 'Temporalidad', (v) => ((st.tf = v), persist(), reschedule()));
            const modeSel = sel(
                [['signal', 'Señal ADX + Squeeze'], ['oversold', 'RSI en sobreventa'], ['overbought', 'RSI en sobrecompra'], ['trend', 'Tendencia fuerte (ADX ↗)']],
                st.mode,
                'Qué buscar',
                (v) => ((st.mode = v as Mode), persist(), paint()),
            );
            const volIn = h('input.oc-input.oc-scan-num', { type: 'number', min: 0, step: 5, value: st.minVolM, title: 'Volumen mínimo en 24 h (millones de USD)' });
            volIn.addEventListener('change', () => ((st.minVolM = Math.max(0, Number(volIn.value) || 0)), persist()));
            const lbIn = h('input.oc-input.oc-scan-num', { type: 'number', min: 1, max: 20, step: 1, value: st.lookback, title: 'Señales en las últimas N velas cerradas' });
            lbIn.addEventListener('change', () => ((st.lookback = Math.min(20, Math.max(1, Math.round(Number(lbIn.value) || 1)))), persist(), paint()));

            const scanBtn = h('button.oc-btn.oc-btn-primary.oc-scan-go', { type: 'button' }, icon('oc-scan'), h('span', { text: 'Escanear' }));
            const autoChk = h('input', { type: 'checkbox', checked: st.auto });
            const autoLbl = h('label.oc-check.oc-scan-auto', { title: 'Vuelve a escanear al cierre de cada vela y avisa de las señales nuevas' }, autoChk, h('span', { text: 'Automático al cierre de vela' }));
            const progress = h('div.oc-scan-progress', {}, h('div.oc-scan-bar'));
            const status = h('div.oc-scan-status', { text: 'Elige los mercados y toca Escanear.' });
            const list = h('div.oc-list.oc-scan-rows');

            // Advanced: the signal's own inputs (the Panel's defaults).
            const adv = h('details.oc-scan-adv');
            const advBody = h('div.oc-scan-adv-body');
            adv.append(h('summary', { text: 'Parámetros de la señal (iguales al Panel)' }), advBody);
            const num = (key: keyof SignalParams, label: string, step = 1): void => {
                const inp = h('input.oc-input.oc-scan-num', { type: 'number', step, value: String(st.params[key]) });
                inp.addEventListener('change', () => {
                    (st.params[key] as number) = Number(inp.value);
                    persist();
                });
                advBody.append(h('label.oc-scan-field', {}, h('span', { text: label }), inp));
            };
            const chk = (key: keyof SignalParams, label: string): void => {
                const inp = h('input', { type: 'checkbox', checked: Boolean(st.params[key]) });
                inp.addEventListener('change', () => {
                    (st.params[key] as boolean) = inp.checked;
                    persist();
                });
                advBody.append(h('label.oc-check', {}, inp, h('span', { text: label })));
            };
            num('rsiLen', 'Longitud RSI');
            num('obLvl', 'Sobrecompra');
            num('osLvl', 'Sobreventa');
            num('sqzLen', 'Longitud Squeeze (KC)');
            num('adxTurnMin', 'ADX mínimo en el giro');
            num('sigWin', 'Velas desde el giro del momentum');
            num('adxPeakWin', 'Giro del ADX hasta hace (velas)');
            num('obosWin', 'Velas para buscar sobreventa/compra');
            num('emaFiltLen', 'EMA del filtro');
            chk('obosFilt', 'Exigir sobreventa (compra) / sobrecompra (venta)');
            chk('emaFilt', 'Exigir cierre del lado correcto de la EMA');
            chk('reqDIq', 'Exigir tendencia previa contraria (DI)');
            chk('adxAnyTurn', 'Aceptar cualquier giro del ADX');
            const resetBtn = btn('Restablecer', { text: 'Restablecer valores del Panel' });
            resetBtn.onclick = () => {
                st.params = { ...DEFAULT_PARAMS };
                persist();
                ctx.toast('Parámetros restablecidos. Cierra y abre el panel para verlos.', 'info');
            };
            advBody.append(resetBtn);

            body.append(
                h(
                    'div.oc-panel-tools',
                    {},
                    h('div.oc-row', {}, uniSel, tfSel),
                    h('div.oc-row', {}, modeSel),
                    h('div.oc-row.oc-scan-nums', {}, h('label.oc-scan-field', {}, h('span', { text: 'Vol. 24 h mín. (M$)' }), volIn), h('label.oc-scan-field', {}, h('span', { text: 'Últimas velas' }), lbIn)),
                    adv,
                    h('div.oc-row', {}, scanBtn, autoLbl),
                ),
                progress,
                status,
                list,
                h('div.oc-tradfi-foot', {}, icon('oc-alert'), h('span', { text: 'Señales técnicas de tu estrategia sobre velas cerradas. No son recomendaciones de inversión.' })),
            );

            // ── Results ──
            const marketName = (m: Market): { name: string; sub: string } => {
                const t = m.tradfi ? tradfiOf(`${m.symbol}.P`) : undefined;
                const quote = m.symbol.slice(m.base.length);
                return { name: m.base, sub: m.tradfi ? `${t?.label && t.label !== m.base ? t.label + ' · ' : ''}TradFi${quote !== 'USDT' ? ' · ' + quote : ''}` : `Perp${quote !== 'USDT' ? ' · ' + quote : ''}` };
            };
            const tfLabel = (): string => TF.find((t) => t[0] === st.tf)?.[1] ?? st.tf;

            const paint = (): void => {
                list.replaceChildren();
                const shown = rows.filter((r) => (st.mode === 'signal' ? r.side !== 'info' && r.barsAgo < st.lookback : r.side === 'info'));
                if (!shown.length) {
                    list.append(h('div.oc-empty', { text: running ? 'Buscando…' : rows.length || status.dataset.done ? 'Ningún mercado cumple ahora mismo.' : 'Aún no hay resultados.' }));
                    return;
                }
                const current = normalizeSymbol(ctx.symbol);
                for (const r of shown) {
                    const nm = marketName(r.market);
                    const sym = `BINANCE:${r.market.symbol}.P`;
                    const badge =
                        r.side === 'buy'
                            ? h('span.oc-scan-badge.buy', { text: 'COMPRA' })
                            : r.side === 'sell'
                              ? h('span.oc-scan-badge.sell', { text: 'VENTA' })
                              : h('span.oc-scan-badge.info', { text: st.mode === 'trend' ? `ADX ${r.adx.toFixed(0)}` : `RSI ${r.rsi.toFixed(0)}` });
                    const when = r.side === 'info' ? '' : r.barsAgo === 0 ? 'última vela' : `hace ${r.barsAgo} vela${r.barsAgo > 1 ? 's' : ''}`;
                    const chg = h('span.oc-chg', { text: `${r.changePct >= 0 ? '+' : ''}${r.changePct.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %` });
                    chg.classList.add(r.changePct >= 0 ? 'up' : 'down');
                    const row = h(
                        'div.oc-scan-row',
                        { role: 'button', tabindex: 0, title: `Abrir ${r.market.symbol} en ${tfLabel()}` },
                        h('span.oc-tradfi-name', {}, h('b', { text: nm.name }), h('small', { text: nm.sub })),
                        h('span.oc-scan-sig', {}, badge, when ? h('small', { text: when }) : null),
                        h('span.oc-scan-meta', {}, h('span', { text: formatPrice(r.price) }), h('small', { text: `RSI ${r.rsi.toFixed(0)} · ADX ${r.adx.toFixed(0)}${r.adxUp ? '↗' : '↘'}` })),
                        chg,
                    );
                    if (normalizeSymbol(sym) === current) row.classList.add('active');
                    const open = (): void => {
                        ctx.setSymbol(sym);
                        if (ctx.timeframe !== st.tf) ctx.setTimeframe(st.tf);
                    };
                    row.onclick = open;
                    row.onkeydown = (e) => e.key === 'Enter' && open();
                    list.append(row);
                }
            };

            // ── Scan ──
            const universe = async (): Promise<Market[]> => {
                const all = await allPerpetuals();
                if (st.universe === 'list') {
                    const want = new Set(
                        store
                            .activeList()
                            .symbols.map((s) => parseSymbol(s))
                            .filter((p) => p?.source === 'binance-futures' || p?.source === 'binance')
                            .map((p) => p!.key.toUpperCase()),
                    );
                    return all.filter((m) => want.has(m.symbol));
                }
                return all.filter((m) => st.universe === 'all' || (st.universe === 'tradfi') === m.tradfi);
            };

            const scan = async (notify: boolean): Promise<void> => {
                if (running) return;
                const ac = new AbortController();
                running = ac;
                scanBtn.disabled = true;
                delete status.dataset.done;
                body.classList.add('scanning');
                const interval = TF.find((t) => t[0] === st.tf)?.[2] ?? '1h';
                const prm = { ...st.params };
                const found: Row[] = [];
                let fail = 0;
                try {
                    status.textContent = 'Cargando mercados…';
                    void loadTradfi().catch(() => undefined); // TradFi names
                    const [markets, tick] = await Promise.all([universe(), fetchTickers()]);
                    const minVol = st.universe === 'list' ? 0 : st.minVolM * 1e6;
                    const todo = markets.filter((m) => (tick.get(m.symbol)?.quoteVolume ?? 0) >= minVol);
                    let done = 0;
                    const bar = progress.firstElementChild as HTMLElement;
                    const work = async (): Promise<void> => {
                        while (todo.length && !ac.signal.aborted) {
                            const m = todo.shift()!;
                            try {
                                const bars = await fetchClosedBars(m.symbol, interval, ac.signal);
                                if (bars.length > 60) {
                                    const s = computeSignals(bars, prm);
                                    const i = bars.length - 1;
                                    const t = tick.get(m.symbol);
                                    const base = { market: m, price: t?.price ?? bars[i]!.close, rsi: s.rsi[i]!, adx: s.adx[i]!, adxUp: s.adx[i]! > s.adx[i - 1]!, changePct: t?.changePct ?? 0, quoteVolume: t?.quoteVolume ?? 0 };
                                    const hit = latestSignal(bars, s, 20);
                                    if (hit) found.push({ ...base, side: hit.side, barsAgo: hit.barsAgo, time: hit.time });
                                    const info =
                                        (st.mode === 'oversold' && s.rsi[i]! <= prm.osLvl) ||
                                        (st.mode === 'overbought' && s.rsi[i]! >= prm.obLvl) ||
                                        (st.mode === 'trend' && s.adx[i]! >= prm.adxTh && s.adx[i]! > s.adx[i - 1]!);
                                    if (info) found.push({ ...base, side: 'info', barsAgo: 0, time: bars[i]!.time });
                                }
                            } catch (e) {
                                if ((e as Error).message === 'rate') {
                                    todo.unshift(m);
                                    await new Promise((r) => setTimeout(r, 15_000)); // Binance asked us to slow down
                                    continue;
                                }
                                if (!ac.signal.aborted) fail++;
                            }
                            done++;
                            bar.style.width = `${Math.round((done / (done + todo.length)) * 100)}%`;
                            status.textContent = `Analizando ${done} de ${done + todo.length} mercados (${tfLabel()})…`;
                        }
                    };
                    await Promise.all(Array.from({ length: CONCURRENCY }, work));
                    found.sort((a, b) => a.barsAgo - b.barsAgo || b.quoteVolume - a.quoteVolume);
                    rows = found;
                    const sig = found.filter((r) => r.side !== 'info' && r.barsAgo < st.lookback);
                    status.dataset.done = '1';
                    status.textContent = `${done} mercados en ${tfLabel()} · ${sig.length} con señal en las últimas ${st.lookback} velas · ${new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}${fail ? ` · ${fail} sin datos` : ''}`;

                    // New signals since the last scan → notice (only for automatic scans).
                    const fresh = sig.filter((r) => !seen.has(`${r.market.symbol}|${st.tf}|${r.time}|${r.side}`));
                    for (const r of sig) seen.add(`${r.market.symbol}|${st.tf}|${r.time}|${r.side}`);
                    save('scanner.seen', [...seen].slice(-500));
                    if (notify && fresh.length) {
                        const text = fresh
                            .slice(0, 6)
                            .map((r) => `${r.side === 'buy' ? 'COMPRA' : 'VENTA'} ${r.market.base}`)
                            .join(' · ');
                        ctx.toast(`Escáner ${tfLabel()}: ${text}${fresh.length > 6 ? ` y ${fresh.length - 6} más` : ''}`, 'success');
                        beep();
                        if ('Notification' in window && Notification.permission === 'granted') {
                            try {
                                new Notification(`Escáner ${tfLabel()}: ${fresh.length} señal${fresh.length > 1 ? 'es' : ''} nueva${fresh.length > 1 ? 's' : ''}`, { body: text, icon: `${import.meta.env.BASE_URL}icon-192.png` });
                            } catch {
                                /* some browsers only allow it from a service worker */
                            }
                        }
                    }
                } catch {
                    status.textContent = 'No se pudo consultar Binance. Revisa la conexión e inténtalo de nuevo.';
                } finally {
                    running = null;
                    scanBtn.disabled = false;
                    body.classList.remove('scanning');
                    (progress.firstElementChild as HTMLElement).style.width = '0%';
                    paint();
                }
            };

            // Automatic scans: 15 s after each candle of the chosen timeframe closes.
            const reschedule = (): void => {
                window.clearTimeout(autoTimer);
                if (!st.auto) return;
                const min = TF.find((t) => t[0] === st.tf)?.[3] ?? 60;
                const ms = min * 60_000;
                const wait = ms - (Date.now() % ms) + 15_000;
                autoTimer = window.setTimeout(async () => {
                    await scan(true);
                    reschedule();
                }, wait);
            };

            scanBtn.onclick = () => void scan(false);
            autoChk.addEventListener('change', async () => {
                st.auto = autoChk.checked;
                persist();
                if (st.auto && 'Notification' in window && Notification.permission === 'default') {
                    try {
                        await Notification.requestPermission();
                    } catch {
                        /* ignore */
                    }
                }
                if (st.auto) void scan(false);
                reschedule();
            });
            reschedule();
            paint();

            let offMarket: (() => void) | null = null;
            return {
                onChart(chart) {
                    offMarket?.();
                    offMarket = chart.on('market:changed', () => paint());
                },
                destroy() {
                    window.clearTimeout(autoTimer);
                    running?.abort();
                    offMarket?.();
                },
            };
        },
    });
}
