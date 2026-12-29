// Risk & position-size calculator (side panel «Riesgo»).
//
// From capital, % risked, entry and stop it gives the position that loses exactly that amount
// at the stop, commissions included, rounded to the contract's quantity step on Binance
// USDⓈ-M. It also shows the margin for the chosen leverage, an approximate liquidation price
// (isolated margin) with a warning when it would liquidate before the stop, and the result at
// the target. Nothing is sent anywhere: no orders, no keys.
import { registerSidePanel, type WidgetContext } from '@luxalgo/vela/plugin';
import { copyText, load, save } from '../app/storage';
import { h } from '../app/ui';
import { normalizeSymbol, quotes } from '../market/feed';

interface Settings {
    capital: number;
    riskPct: number;
    feePct: number; // per side, taker
    leverage: number;
    rr: number;
    mmrPct: number; // maintenance margin rate used for the liquidation estimate
}

const DEFAULTS: Settings = { capital: 1000, riskPct: 1, feePct: 0.05, leverage: 10, rr: 2, mmrPct: 0.5 };

interface Filters {
    step: number;
    minQty: number;
    minNotional: number;
    tick: number;
}

let filtersLoad: Promise<Map<string, Filters>> | null = null;
function binanceFilters(): Promise<Map<string, Filters>> {
    filtersLoad ??= fetch('https://fapi.binance.com/fapi/v1/exchangeInfo')
        .then((r) => r.json())
        .then((info: { symbols?: Array<{ symbol: string; filters: Array<Record<string, string>> }> }) => {
            const map = new Map<string, Filters>();
            for (const s of info.symbols ?? []) {
                const f = (t: string) => s.filters.find((x) => x.filterType === t) ?? {};
                const lot = f('MARKET_LOT_SIZE').stepSize ? f('MARKET_LOT_SIZE') : f('LOT_SIZE');
                map.set(s.symbol, {
                    step: Number(lot.stepSize) || 0,
                    minQty: Number(lot.minQty) || 0,
                    minNotional: Number(f('MIN_NOTIONAL').notional) || 5,
                    tick: Number(f('PRICE_FILTER').tickSize) || 0,
                });
            }
            return map;
        })
        .catch(() => {
            filtersLoad = null;
            return new Map<string, Filters>();
        });
    return filtersLoad;
}

const decimalsOf = (step: number): number => {
    if (!step || step >= 1) return 0;
    const s = step.toString();
    return s.includes('e-') ? Number(s.split('e-')[1]) : (s.split('.')[1] ?? '').replace(/0+$/, '').length;
};
const floorTo = (x: number, step: number): number => (step > 0 ? Math.floor(x / step + 1e-9) * step : x);
const num = (v: string): number => Number(String(v).replace(/\s/g, '').replace(',', '.'));
const fmt = (x: number, d = 2): string => (Number.isFinite(x) ? x.toLocaleString('es', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const fmtPx = (x: number): string => {
    const a = Math.abs(x);
    return fmt(x, a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8);
};

function binanceSymbolOf(symbol: string): string | null {
    const m = /^BINANCE:([A-Z0-9]+)\.P$/i.exec(symbol);
    return m ? m[1]!.toUpperCase() : null;
}

export function registerRiskPanel(): void {
    registerSidePanel({
        id: 'oc.risk',
        title: 'Riesgo',
        icon: 'oc-calc',
        order: 12,
        width: 320,
        resizable: true,
        minWidth: 280,
        maxWidth: 520,
        mount(ctx: WidgetContext, body: HTMLElement) {
            body.classList.add('oc-panel', 'oc-risk');
            const st: Settings = { ...DEFAULTS, ...load<Partial<Settings>>('risk', {}) };
            const persist = (): void => save('risk', st);

            const field = (label: string, input: HTMLInputElement, extra?: Node, hint?: string): HTMLElement =>
                h('label.oc-risk-field', { title: hint ?? '' }, h('span.oc-risk-label', { text: label }), h('span.oc-risk-input', {}, input, extra ?? null));
            const inp = (value: string, attrs: Record<string, string> = {}): HTMLInputElement =>
                h('input.oc-input', { type: 'text', inputmode: 'decimal', value, autocomplete: 'off', ...attrs }) as HTMLInputElement;

            const capital = inp(String(st.capital), { 'data-testid': 'risk-capital' });
            const riskPct = inp(String(st.riskPct), { 'data-testid': 'risk-pct' });
            const entry = inp('', { placeholder: 'precio', 'data-testid': 'risk-entry' });
            const stop = inp('', { placeholder: 'precio', 'data-testid': 'risk-stop' });
            const target = inp('', { placeholder: `vacío = ${st.rr} R`, 'data-testid': 'risk-target' });
            const leverage = inp(String(st.leverage), { 'data-testid': 'risk-lev' });
            const rr = inp(String(st.rr));
            const fee = inp(String(st.feePct));
            const mmr = inp(String(st.mmrPct));

            const lastPrice = (): number => quotes.get(normalizeSymbol(ctx.symbol))?.price ?? NaN;
            const useNow = h('button.oc-btn.oc-risk-now', { type: 'button', text: 'Actual', title: 'Usar el último precio del gráfico' });
            useNow.onclick = () => {
                const p = lastPrice();
                if (Number.isFinite(p)) {
                    entry.value = String(p);
                    compute();
                } else ctx.toast('Todavía no hay precio en vivo para este símbolo', 'info');
            };

            const symLine = h('div.oc-risk-sym');
            const out = h('div.oc-risk-out', { 'data-testid': 'risk-out' });
            const warn = h('div.oc-risk-warn', { 'data-testid': 'risk-warn' });

            const advanced = h(
                'details.oc-risk-adv',
                {},
                h('summary', { text: 'Ajustes' }),
                field('Objetivo por defecto (R)', rr, undefined, 'Si dejas vacío el objetivo, se calcula a este múltiplo del riesgo.'),
                field('Comisión por lado (%)', fee, undefined, 'Binance futuros: 0,05 % taker (orden a mercado), 0,02 % maker (límite). Se cuenta al entrar y al salir.'),
                field('Margen de mantenimiento (%)', mmr, undefined, 'Para estimar la liquidación. En Binance depende del tamaño de la posición: 0,4 % a 1 % para posiciones pequeñas en la mayoría de pares.'),
            );

            const copyQty = h('button.oc-btn', { type: 'button', text: 'Copiar cantidad' });
            let lastQty = '';
            copyQty.onclick = async () => {
                if (!lastQty) return;
                ctx.toast((await copyText(lastQty)) ? `Copiado: ${lastQty}` : 'No se pudo copiar', 'success');
            };

            body.append(
                symLine,
                h(
                    'div.oc-risk-form',
                    {},
                    field('Capital (USDT)', capital),
                    field('Riesgo por operación (%)', riskPct, undefined, 'Lo que pierdes si toca el stop. Lo usual: 0,5 % a 2 %.'),
                    field('Entrada', entry, useNow),
                    field('Stop', stop),
                    field('Objetivo (TP)', target),
                    field('Apalancamiento (x)', leverage, undefined, 'Solo cambia el margen que se bloquea y el precio de liquidación, no el riesgo: el riesgo lo fija el stop.'),
                ),
                warn,
                out,
                h('div.oc-row.oc-risk-actions', {}, copyQty),
                advanced,
                h('p.oc-muted.oc-risk-note', { text: 'Cálculo para futuros perpetuos USDⓈ-M en margen aislado. La liquidación es aproximada: confírmala en Binance antes de abrir. La app no envía órdenes.' }),
            );

            let filters = new Map<string, Filters>();
            void binanceFilters().then((m) => {
                filters = m;
                compute();
            });

            const row = (label: string, value: string, cls = ''): HTMLElement => h(`div.oc-risk-row${cls ? '.' + cls : ''}`, {}, h('span', { text: label }), h('b', { text: value }));

            function compute(): void {
                st.capital = num(capital.value) || 0;
                st.riskPct = num(riskPct.value) || 0;
                st.leverage = Math.max(1, num(leverage.value) || 1);
                st.rr = num(rr.value) || DEFAULTS.rr;
                st.feePct = num(fee.value) >= 0 ? num(fee.value) : DEFAULTS.feePct;
                st.mmrPct = num(mmr.value) >= 0 ? num(mmr.value) : DEFAULTS.mmrPct;
                persist();
                target.placeholder = `vacío = ${st.rr} R`;

                const sym = normalizeSymbol(ctx.symbol);
                const bin = binanceSymbolOf(sym);
                const f = bin ? filters.get(bin) : undefined;
                symLine.textContent = `${sym.replace(/^[A-Z]+:/, '')}${f ? '' : bin ? ' · cargando reglas de Binance…' : ' · sin reglas de contrato (no es un perpetuo de Binance)'}`;

                const E = num(entry.value);
                const S = num(stop.value);
                out.replaceChildren();
                warn.replaceChildren();
                lastQty = '';
                const warnings: Array<[string, 'bad' | 'mid']> = [];
                if (!(E > 0) || !(S > 0) || E === S || !(st.capital > 0) || !(st.riskPct > 0)) {
                    out.append(h('p.oc-muted', { text: 'Escribe capital, riesgo, entrada y stop.' }));
                    return;
                }
                const long = S < E;
                const feeRate = st.feePct / 100;
                const riskUsd = (st.capital * st.riskPct) / 100;
                const lossPerUnit = Math.abs(E - S) + feeRate * (E + S);
                let qty = riskUsd / lossPerUnit;
                if (f?.step) qty = floorTo(qty, f.step);
                const qd = f ? decimalsOf(f.step) : qty >= 100 ? 0 : qty >= 1 ? 3 : 6;
                const notional = qty * E;
                const margin = notional / st.leverage;
                const lossAtStop = qty * lossPerUnit;
                let T = num(target.value);
                const autoT = !(T > 0);
                if (autoT) T = long ? E + st.rr * Math.abs(E - S) : E - st.rr * Math.abs(E - S);
                const gainAtTarget = qty * (Math.abs(T - E) - feeRate * (E + T));
                const rNet = lossAtStop > 0 ? gainAtTarget / lossAtStop : NaN;
                const mmrR = st.mmrPct / 100;
                const liq = long ? E * (1 - 1 / st.leverage + mmrR) : E * (1 + 1 / st.leverage - mmrR);
                const maxSafeLev = long ? 1 / (1 + mmrR - S / E) : 1 / (S / E - 1 + mmrR);
                const minLev = notional / st.capital;
                const stopPct = (Math.abs(E - S) / E) * 100;

                lastQty = qty.toFixed(qd);
                out.append(
                    h('div.oc-risk-dir', { 'data-dir': long ? 'long' : 'short', text: long ? 'LARGO (LONG)' : 'CORTO (SHORT)' }),
                    row('Cantidad', `${fmt(qty, qd)} ${bin ? bin.replace(/USDT$|USDC$/, '') : ''}`, 'big'),
                    row('Tamaño (nocional)', `${fmt(notional)} USDT`),
                    row(`Margen a ${fmt(st.leverage, st.leverage % 1 ? 1 : 0)}x`, `${fmt(margin)} USDT`),
                    row('Distancia al stop', `${fmt(stopPct)} %`),
                    row('Pérdida si toca el stop', `−${fmt(lossAtStop)} USDT (${fmt((lossAtStop / st.capital) * 100)} %)`, 'loss'),
                    row(`Objetivo${autoT ? ` (${fmt(st.rr, 1)} R)` : ''}`, fmtPx(T)),
                    row('Ganancia en el objetivo', `+${fmt(gainAtTarget)} USDT`, 'gain'),
                    row('Relación neta', `${fmt(rNet)} R`),
                    row('Liquidación aprox.', fmtPx(liq)),
                    row('Apalancamiento máx. seguro', Number.isFinite(maxSafeLev) && maxSafeLev > 0 ? `${fmt(Math.max(1, Math.floor(maxSafeLev * 0.8)), 0)}x` : '—'),
                );

                if (long ? liq >= S : liq <= S) warnings.push([`Con ${fmt(st.leverage, 0)}x te liquidan ANTES del stop. Baja el apalancamiento a ${fmt(Math.max(1, Math.floor(maxSafeLev * 0.8)), 0)}x o menos.`, 'bad']);
                else if (Math.abs(liq - S) / E < 0.005) warnings.push(['La liquidación queda muy cerca del stop: con deslizamiento podrías liquidarte. Baja el apalancamiento.', 'mid']);
                if (margin > st.capital) warnings.push([`El margen (${fmt(margin)} USDT) supera tu capital. Necesitas al menos ${fmt(Math.ceil(minLev), 0)}x o una posición menor.`, 'bad']);
                if (f && qty < f.minQty) warnings.push([`La cantidad es menor que el mínimo del contrato (${f.minQty}). Sube el riesgo o aleja el stop.`, 'bad']);
                if (f && notional < f.minNotional) warnings.push([`El tamaño es menor que el mínimo de Binance (${f.minNotional} USDT).`, 'bad']);
                if (st.riskPct > 2) warnings.push([`Arriesgas ${fmt(st.riskPct, 1)} % por operación: con una racha de 5 pérdidas perderías ~${fmt((1 - (1 - st.riskPct / 100) ** 5) * 100, 0)} % de la cuenta.`, 'mid']);
                if (stopPct < 0.15) warnings.push(['Stop muy ajustado: las comisiones y el ruido pesan mucho y es fácil que te saque.', 'mid']);
                if (Number.isFinite(rNet) && rNet < 1) warnings.push([`Después de comisiones ganas ${fmt(rNet)} R por cada 1 R que arriesgas.`, 'mid']);
                if ((long && T <= E) || (!long && T >= E)) warnings.push(['El objetivo está del lado del stop.', 'bad']);
                for (const [text, level] of warnings) warn.append(h(`div.oc-risk-alert.${level}`, { text }));
            }

            for (const el of [capital, riskPct, entry, stop, target, leverage, rr, fee, mmr]) el.addEventListener('input', compute);
            compute();

            let offMarket: (() => void) | null = null;
            return {
                onChart(chart) {
                    offMarket?.();
                    offMarket = chart.on('market:changed', () => {
                        entry.value = '';
                        stop.value = '';
                        target.value = '';
                        compute();
                    });
                    compute();
                },
                onOpen() {
                    if (!entry.value) {
                        const p = lastPrice();
                        if (Number.isFinite(p)) entry.value = String(p);
                    }
                    compute();
                },
                destroy() {
                    offMarket?.();
                },
            };
        },
    });
}
