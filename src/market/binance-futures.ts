// Live candles for Binance USDⓈ-M perpetuals (`BINANCE:XXXUSDT.P`).
//
// Binance now serves its futures market streams under `wss://fstream.binance.com/market/ws/…`.
// The legacy path that Vela 0.11.3's BinanceProvider opens (`wss://fstream.binance.com/ws/…`)
// still accepts the connection, but it sends nothing anymore (checked on 2026-12-16), so the
// provider only switches to REST polling after a 15-second stall. This wrapper streams perpetual
// klines from the new path. Spot tickers, timeframes without a native kline stream, and a
// silent new path all go to the provider's own subscribe, including its polling fallback.
// Only the public DataProvider interface is used.
import type { DataProvider, OHLCV, SymbolDescriptor, SymbolInfo } from '@luxalgo/vela';
import { loadTradfi, searchText, tradfiOf, type TradfiGroup } from './tradfi';
import { isOpenInterestTicker, openInterestBars, subscribeOpenInterest } from './open-interest';

/** TradFi group → the symbol picker's tab (Acciones, ETF, Materias primas, Forex). */
const PICKER_TYPE: Record<TradfiGroup, string> = { commodities: 'commodity', etf: 'etf', us: 'stock', asia: 'stock', fx: 'forex', preipo: 'stock' };

type Unsubscribe = () => void;
type SubscribeOpts = Parameters<NonNullable<DataProvider['subscribe']>>[3];

const MARKET_WS = 'wss://fstream.binance.com/market/ws';
const STALL_MS = 15_000;
const RECONNECT_MS = 2_000;
/** Chart timeframe → Binance kline interval (the provider's own mapping). */
const INTERVAL: Record<string, string> = {
    '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h',
    '360': '6h', '480': '8h', '720': '12h', D: '1d', '1D': '1d', W: '1w', '1W': '1w', M: '1M',
};

interface KlineFrame {
    k?: { t: number; o: string; h: string; l: string; c: string; v: string };
}

function streamPerpetual(provider: DataProvider, ticker: string, tf: string, interval: string, onBar: (bar: OHLCV) => void, opts: SubscribeOpts): Unsubscribe {
    const stream = `${ticker.trim().slice(0, -2).toLowerCase()}@kline_${interval}`;
    let closed = false;
    let ws: WebSocket | null = null;
    let stall = 0;
    let reconnect = 0;
    let fallback: Unsubscribe | null = null;

    const useProvider = (): void => {
        if (closed || fallback) return;
        window.clearTimeout(stall);
        window.clearTimeout(reconnect);
        const old = ws;
        ws = null;
        old?.close();
        console.warn(`[Outliners] Binance futuros: ${ticker} ${tf} sin datos en ${MARKET_WS}; se usa el método del proveedor.`);
        fallback = provider.subscribe!(ticker, tf, onBar, opts);
    };

    const open = (): void => {
        if (closed || fallback) return;
        const sock = new WebSocket(`${MARKET_WS}/${stream}`);
        ws = sock;
        window.clearTimeout(stall);
        stall = window.setTimeout(useProvider, STALL_MS); // until the first candle arrives
        sock.onmessage = (ev) => {
            if (closed || fallback || ws !== sock) return;
            let frame: KlineFrame;
            try {
                frame = JSON.parse(String(ev.data)) as KlineFrame;
            } catch {
                return; // malformed frame
            }
            const k = frame.k;
            if (!k) return;
            window.clearTimeout(stall);
            onBar({ time: Number(k.t), open: Number(k.o), high: Number(k.h), low: Number(k.l), close: Number(k.c), volume: Number(k.v) });
        };
        sock.onclose = () => {
            if (closed || fallback || ws !== sock) return;
            ws = null;
            reconnect = window.setTimeout(open, RECONNECT_MS);
        };
        sock.onerror = () => sock.close();
    };

    open();
    return () => {
        closed = true;
        window.clearTimeout(stall);
        window.clearTimeout(reconnect);
        fallback?.();
        const old = ws;
        ws = null;
        old?.close();
    };
}

/** The provider's own futures exchangeInfo request (shared, cached), when it has one. */
function sharedFuturesInfo(provider: DataProvider): (() => Promise<unknown>) | undefined {
    const fn = (provider as unknown as { futuresExchangeInfo?: () => Promise<unknown> }).futuresExchangeInfo;
    return typeof fn === 'function' ? () => fn.call(provider) : undefined;
}

/** Wrap the Binance provider so perpetuals stream from the current futures market path, and so
 *  the TradFi perpetuals (`TRADIFI_PERPETUAL`, see tradfi.ts) appear in the symbol search. */
export function withFuturesStream<T extends DataProvider>(provider: T): T {
    return new Proxy(provider, {
        get(target, prop, receiver) {
            // Open interest (`BTCUSDT.P_OI`, src/market/open-interest.ts): served here, not by Binance klines.
            if (prop === 'getBars' && typeof target.getBars === 'function') {
                return (ticker: string, tf: string, range: Parameters<DataProvider['getBars']>[2]): Promise<OHLCV[]> =>
                    isOpenInterestTicker(ticker) ? openInterestBars(ticker, tf, range) : target.getBars(ticker, tf, range);
            }
            if (prop === 'getBarsProgressive' && typeof target.getBarsProgressive === 'function') {
                return (ticker: string, tf: string, range: Parameters<DataProvider['getBars']>[2], onBatch: (bars: OHLCV[]) => void, opts?: { signal?: AbortSignal }): Promise<OHLCV[]> => {
                    if (!isOpenInterestTicker(ticker)) return target.getBarsProgressive!(ticker, tf, range, onBatch, opts);
                    return openInterestBars(ticker, tf, range).then((bars) => (onBatch(bars), bars));
                };
            }
            if (prop === 'listSymbols' && typeof target.listSymbols === 'function') {
                return async (): Promise<SymbolDescriptor[]> => {
                    const [own, tradfi] = await Promise.all([
                        target.listSymbols!(),
                        loadTradfi(sharedFuturesInfo(target)).catch(() => []),
                    ]);
                    const seen = new Set(own.map((d) => d.ticker));
                    const extra = tradfi.filter((m) => !seen.has(m.ticker)).map((m) => ({ ticker: m.ticker, description: searchText(m), type: PICKER_TYPE[m.group] }) as SymbolDescriptor);
                    return [...own, ...extra];
                };
            }
            if (prop === 'getSymbolInfo' && typeof target.getSymbolInfo === 'function') {
                return async (ticker: string): Promise<SymbolInfo | undefined> => {
                    if (isOpenInterestTicker(ticker)) {
                        const base = ticker.trim().toUpperCase().replace(/\.P_OI$/, '');
                        return { ticker, tickerid: `BINANCE:${ticker}`, prefix: 'BINANCE', description: `Interés abierto · ${base} perpetuo`, type: 'futures', mintick: 0.001, pricescale: 1000, timezone: 'Etc/UTC', session: '24x7' } as SymbolInfo;
                    }
                    const info = await target.getSymbolInfo!(ticker);
                    if (!info || !/\.P$/i.test(ticker.trim())) return info;
                    await loadTradfi(sharedFuturesInfo(target)).catch(() => []);
                    const m = tradfiOf(ticker);
                    return m ? { ...info, description: `${m.label} · TradFi perpetuo (${m.quote})` } : info;
                };
            }
            if (prop === 'subscribe' && typeof target.subscribe === 'function') {
                return (ticker: string, tf: string, onBar: (bar: OHLCV) => void, opts?: SubscribeOpts): Unsubscribe => {
                    if (isOpenInterestTicker(ticker)) return subscribeOpenInterest(ticker, tf, onBar);
                    const interval = INTERVAL[tf.trim()];
                    if (!/\.P$/i.test(ticker.trim()) || !interval || typeof WebSocket === 'undefined') return target.subscribe!(ticker, tf, onBar, opts);
                    return streamPerpetual(target, ticker, tf, interval, onBar, opts);
                };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}
