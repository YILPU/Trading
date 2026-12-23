// «Mercados TradFi» side panel: every Binance TradFi perpetual (gold, oil, indices, US and Asian
// stocks, FX, pre-IPO), grouped, with price and 24 h change from one REST request
// (`/fapi/v1/ticker/24hr`, all contracts at once) refreshed while the panel is visible.
// Click a row to chart it; «+» adds it to the active watchlist.
import { registerSidePanel } from '@luxalgo/vela/plugin';
import { btn, h, icon } from '../app/ui';
import { GROUP_LABEL, GROUP_ORDER, loadTradfi, type TradfiGroup, type TradfiMarket } from '../market/tradfi';
import { normalizeSymbol } from '../market/feed';
import * as store from './store';
import { formatPrice } from './panel';

const TICKERS_URL = 'https://fapi.binance.com/fapi/v1/ticker/24hr';
const REFRESH_MS = 15_000;

interface Ticker {
    price: number;
    changePct: number;
    quoteVolume: number;
}

type Filter = 'all' | TradfiGroup;

async function fetchTickers(): Promise<Map<string, Ticker>> {
    const res = await fetch(TICKERS_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = (await res.json()) as Array<{ symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string }>;
    const out = new Map<string, Ticker>();
    for (const r of rows) out.set(r.symbol, { price: Number(r.lastPrice), changePct: Number(r.priceChangePercent), quoteVolume: Number(r.quoteVolume) });
    return out;
}

function fmtVolume(v: number): string {
    if (!Number.isFinite(v) || v <= 0) return '';
    if (v >= 1e9) return `${(v / 1e9).toLocaleString('es', { maximumFractionDigits: 1 })} B`;
    if (v >= 1e6) return `${(v / 1e6).toLocaleString('es', { maximumFractionDigits: 1 })} M`;
    if (v >= 1e3) return `${(v / 1e3).toLocaleString('es', { maximumFractionDigits: 0 })} K`;
    return v.toLocaleString('es', { maximumFractionDigits: 0 });
}

export function registerTradfiPanel(): void {
    registerSidePanel({
        id: 'oc.tradfi',
        title: 'Mercados TradFi',
        icon: 'oc-tradfi',
        order: 11,
        width: 340,
        resizable: true,
        minWidth: 280,
        maxWidth: 600,
        mount(ctx, body) {
            body.classList.add('oc-panel', 'oc-tradfi');
            let markets: TradfiMarket[] = [];
            let tickers = new Map<string, Ticker>();
            let filter: Filter = 'all';
            let query = '';
            let sortByVolume = true;
            let timer = 0;
            let loading = false;

            const search = h('input.oc-input', { type: 'search', placeholder: 'Buscar: oro, Tesla, NVDA, S&P…', 'aria-label': 'Buscar mercado TradFi' });
            const chips = h('div.oc-seg', { role: 'tablist', 'aria-label': 'Categoría' });
            const sortBtn = btn('Ordenar', { text: 'Volumen', cls: 'oc-seg-sort' });
            const rows = h('div.oc-list.oc-tradfi-rows');
            const foot = h(
                'div.oc-tradfi-foot',
                {},
                icon('oc-alert'),
                h('span', { text: 'Perpetuos de Binance que siguen al activo y cotizan 24/7, también con el mercado cerrado. No son la cotización oficial.' }),
            );
            const status = h('div.oc-tradfi-status');
            body.append(h('div.oc-panel-tools', {}, search, h('div.oc-row.oc-tradfi-bar', {}, chips, sortBtn)), status, rows, foot);

            const paintChips = (): void => {
                const counts = new Map<Filter, number>([['all', markets.length]]);
                for (const m of markets) counts.set(m.group, (counts.get(m.group) ?? 0) + 1);
                chips.replaceChildren(
                    ...(['all', ...GROUP_ORDER] as Filter[])
                        .filter((f) => f === 'all' || counts.get(f))
                        .map((f) => {
                            const b = h('button.oc-seg-item', { type: 'button', role: 'tab', 'aria-selected': String(f === filter), text: f === 'all' ? 'Todo' : GROUP_LABEL[f] });
                            b.onclick = () => {
                                filter = f;
                                paintChips();
                                paintRows();
                            };
                            return b;
                        }),
                );
            };

            const paintRows = (): void => {
                const q = query.trim().toLowerCase();
                let list = markets.filter((m) => (filter === 'all' || m.group === filter) && (!q || `${m.base} ${m.label} ${m.apiSymbol}`.toLowerCase().includes(q)));
                if (sortByVolume && tickers.size) list = [...list].sort((a, b) => (tickers.get(b.apiSymbol)?.quoteVolume ?? 0) - (tickers.get(a.apiSymbol)?.quoteVolume ?? 0));
                rows.replaceChildren();
                if (!markets.length) {
                    rows.append(h('div.oc-empty', { text: loading ? 'Cargando mercados TradFi…' : 'No se pudo cargar la lista de Binance. Revisa la conexión.' }));
                    return;
                }
                if (!list.length) {
                    rows.append(h('div.oc-empty', { text: 'Nada coincide con la búsqueda.' }));
                    return;
                }
                const current = normalizeSymbol(ctx.symbol);
                const inList = new Set(store.activeList().symbols);
                let lastGroup: TradfiGroup | null = null;
                for (const m of list) {
                    if (!sortByVolume && filter === 'all' && m.group !== lastGroup) {
                        rows.append(h('div.oc-tradfi-group', { text: GROUP_LABEL[m.group] }));
                        lastGroup = m.group;
                    }
                    const t = tickers.get(m.apiSymbol);
                    const chg = h('span.oc-chg', { text: t ? `${t.changePct >= 0 ? '+' : ''}${t.changePct.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %` : '' });
                    if (t) chg.classList.add(t.changePct >= 0 ? 'up' : 'down');
                    const add = btn(inList.has(m.symbol) ? 'Ya está en la lista' : `Agregar a «${store.activeList().name}»`, { icon: inList.has(m.symbol) ? 'oc-check' : 'oc-plus', cls: 'oc-tradfi-add' + (inList.has(m.symbol) ? ' on' : '') });
                    add.onclick = (e) => {
                        e.stopPropagation();
                        if (store.addSymbol(m.symbol)) ctx.toast(`${m.label} agregado a «${store.activeList().name}»`, 'success');
                    };
                    const row = h(
                        'div.oc-tradfi-row',
                        { role: 'button', tabindex: 0, title: `Abrir ${m.label} (${m.apiSymbol}) en el gráfico`, 'data-symbol': m.symbol },
                        h('span.oc-tradfi-name', {}, h('b', { text: m.base }), h('small', { text: [m.label !== m.base ? m.label : '', m.quote !== 'USDT' ? m.quote : '', t?.quoteVolume ? 'Vol ' + fmtVolume(t.quoteVolume) : ''].filter(Boolean).join(' · ') })),
                        h('span.oc-price', { text: t ? formatPrice(t.price) : '—' }),
                        chg,
                        add,
                    );
                    if (normalizeSymbol(m.symbol) === current) row.classList.add('active');
                    row.onclick = () => ctx.setSymbol(m.symbol);
                    row.onkeydown = (e) => {
                        if (e.key === 'Enter') ctx.setSymbol(m.symbol);
                    };
                    rows.append(row);
                }
            };

            const paintStatus = (text: string): void => {
                status.textContent = text;
            };

            const refresh = async (): Promise<void> => {
                window.clearTimeout(timer);
                const visible = body.isConnected && body.offsetParent !== null;
                if (visible) {
                    try {
                        tickers = await fetchTickers();
                        paintStatus(`${markets.length} mercados · actualizado ${new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
                        paintRows();
                    } catch {
                        paintStatus('Sin precios por ahora: reintentando…');
                    }
                }
                if (body.isConnected) timer = window.setTimeout(() => void refresh(), REFRESH_MS);
            };

            const load = async (): Promise<void> => {
                if (markets.length || loading) return;
                loading = true;
                paintRows();
                try {
                    markets = await loadTradfi();
                } catch {
                    markets = [];
                }
                loading = false;
                paintChips();
                paintRows();
                void refresh();
            };

            search.addEventListener('input', () => {
                query = search.value;
                paintRows();
            });
            sortBtn.onclick = () => {
                sortByVolume = !sortByVolume;
                sortBtn.querySelector('span')!.textContent = sortByVolume ? 'Volumen' : 'Categoría';
                paintRows();
            };
            const offWatch = store.watchChanged.on(() => markets.length && paintRows());
            let offMarket: (() => void) | null = null;

            return {
                onChart(chart) {
                    offMarket?.();
                    offMarket = chart.on('market:changed', () => paintRows());
                },
                onOpen() {
                    void load();
                    if (markets.length) void refresh();
                },
                destroy() {
                    window.clearTimeout(timer);
                    offWatch();
                    offMarket?.();
                },
            };
        },
    });
}
