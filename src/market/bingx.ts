// BingX USDT-M perpetual futures, from BingX's public market API (no API key).
//
//  REST  https://open-api.bingx.com/openApi/swap/...   contracts, klines (≤1000 per call), 24 h tickers
//  WS    wss://open-api-swap.bingx.com/swap-market      `{symbol}@kline_{interval}`, GZIP frames,
//                                                       text "Ping" answered with "Pong"
//
// Tickers follow the Binance perpetual spelling the rest of the app uses: `BINGX:BTCUSDT.P`
// is BingX's `BTC-USDT`. BingX symbols always contain a dash; the exact pair comes from the
// contract list, with a "<base>-<quote>" guess while that list is still loading.
//
// When the browser cannot read BingX directly (the API may not send CORS headers), REST calls
// go through `<base>api/bingx/...`, a pass-through for these public GET endpoints that the
// local Windows server and the Vite dev server provide. The WebSocket is not subject to CORS.
import type { BarRange, DataProvider, OHLCV, ProviderInfo, SymbolDescriptor, SymbolInfo } from '@luxalgo/vela';

type Unsubscribe = () => void;

const DIRECT = 'https://open-api.bingx.com';
const PROXY = `${import.meta.env.BASE_URL}api/bingx`;
const WS_URL = 'wss://open-api-swap.bingx.com/swap-market';
const PAGE = 1000;
const MAX_BARS = 5000;
/** BingX documents a low per-IP request rate for market data: requests are spaced out. */
const GAP_MS = 400;

const INTERVAL: Record<string, string> = {
    '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m',
    '60': '1h', '120': '2h', '240': '4h', '360': '6h', '480': '8h', '720': '12h',
    D: '1d', '1D': '1d', '3D': '3d', W: '1w', '1W': '1w', M: '1M', '1M': '1M',
};
const intervalOf = (tf: string): string | undefined => INTERVAL[tf.trim().toUpperCase()] ?? INTERVAL[tf.trim()];

// ── REST ──────────────────────────────────────────────────────────────────────────────────

let route: 'direct' | 'proxy' | null = null;
let queue: Promise<unknown> = Promise.resolve();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class BingxUnreachable extends Error {}

async function fetchJson(url: string): Promise<{ code: number; msg?: string; data: unknown }> {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.status === 429) return { code: 429, data: null };
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return (await res.json()) as { code: number; msg?: string; data: unknown };
}

/** One public GET, paced, with the direct → local pass-through fallback and backoff on rate limits. */
function api<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    const qs = Object.entries(params)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
        .join('&');
    const tail = `${path}${qs ? '?' + qs : ''}`;
    const run = async (): Promise<T> => {
        for (let attempt = 0; attempt < 5; attempt++) {
            let body: { code: number; msg?: string; data: unknown };
            if (route !== 'proxy') {
                try {
                    body = await fetchJson(DIRECT + tail);
                    route = 'direct';
                } catch (e) {
                    // A TypeError is what the browser throws for a CORS refusal or a blocked host.
                    if (!(e instanceof TypeError) || route === 'direct') throw e;
                    route = 'proxy';
                    continue;
                }
            } else {
                try {
                    body = await fetchJson(PROXY + tail);
                } catch (e) {
                    if (e instanceof TypeError || (e as { status?: number }).status === 404) {
                        throw new BingxUnreachable('BingX no permite leer sus datos directamente desde esta página. Ábrela desde la app de Windows (Outliners Charts), que trae el acceso a BingX.');
                    }
                    throw e;
                }
            }
            if (body.code === 0) return body.data as T;
            if (body.code === 429 || body.code === 100410) {
                await sleep(1500 * 2 ** attempt);
                continue;
            }
            throw new Error(`BingX: ${body.msg || 'error ' + body.code}`);
        }
        throw new Error('BingX: demasiadas solicitudes, intenta en un minuto');
    };
    const next = queue.then(run, run);
    queue = next.then(() => sleep(GAP_MS), () => sleep(GAP_MS));
    return next;
}

// ── Contracts ─────────────────────────────────────────────────────────────────────────────

interface Contract {
    symbol: string;
    asset?: string;
    currency?: string;
    pricePrecision?: number;
    status?: number;
}

const bySymbol = new Map<string, Contract>(); // ticker (BTCUSDT.P) → contract
let contractsLoad: Promise<Contract[]> | null = null;

const tickerOf = (symbol: string): string => `${symbol.replace(/-/g, '').toUpperCase()}.P`;

function loadContracts(): Promise<Contract[]> {
    contractsLoad ??= api<Contract[]>('/openApi/swap/v2/quote/contracts').then(
        (list) => {
            for (const c of list) if (c.symbol) bySymbol.set(tickerOf(c.symbol), c);
            return list;
        },
        (e) => {
            contractsLoad = null;
            throw e;
        },
    );
    return contractsLoad;
}

/** `BTCUSDT.P` → `BTC-USDT` (from the contract list, else by splitting off the quote). */
export function bingxPair(ticker: string): string {
    const t = ticker.trim().toUpperCase();
    const known = bySymbol.get(t.endsWith('.P') ? t : `${t}.P`);
    if (known) return known.symbol;
    const bare = t.replace(/\.P$/, '');
    if (bare.includes('-')) return bare;
    const m = /^(.+?)(USDT|USDC|USD)$/.exec(bare);
    return m ? `${m[1]}-${m[2]}` : bare;
}

// ── Klines ────────────────────────────────────────────────────────────────────────────────

interface RestKline {
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
    time: number;
}

const toBar = (k: RestKline): OHLCV => ({ time: Number(k.time), open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume });

async function klines(ticker: string, timeframe: string, range: BarRange, onBatch?: (bars: OHLCV[]) => void): Promise<OHLCV[]> {
    const interval = intervalOf(timeframe);
    if (!interval) throw new Error(`BingX no ofrece la temporalidad ${timeframe}`);
    await loadContracts().catch(() => undefined);
    const symbol = bingxPair(ticker);
    const want = Math.min(range.limit ?? (range.from ? MAX_BARS : PAGE), MAX_BARS);
    const byTime = new Map<number, OHLCV>();
    let endTime = range.to;
    while (byTime.size < want) {
        const limit = Math.min(PAGE, want - byTime.size);
        const page = await api<RestKline[]>('/openApi/swap/v3/quote/klines', { symbol, interval, limit, endTime, startTime: range.from });
        if (!Array.isArray(page) || page.length === 0) break;
        let oldest = Infinity;
        for (const k of page) {
            const bar = toBar(k);
            if (!Number.isFinite(bar.time)) continue;
            byTime.set(bar.time, bar);
            oldest = Math.min(oldest, bar.time);
        }
        if (onBatch) onBatch([...byTime.values()].sort((a, b) => a.time - b.time));
        if (page.length < limit || !Number.isFinite(oldest) || (range.from !== undefined && oldest <= range.from)) break;
        endTime = oldest - 1;
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
}

// ── Live stream ───────────────────────────────────────────────────────────────────────────

interface WsKline {
    o: string;
    h: string;
    l: string;
    c: string;
    v: string;
    T: number;
}

class KlineStream {
    private ws: WebSocket | null = null;
    private readonly subs = new Map<string, Set<(bar: OHLCV) => void>>();
    private failures = 0;
    private timer: number | undefined;
    private chain: Promise<void> = Promise.resolve();

    static supported(): boolean {
        return typeof WebSocket !== 'undefined' && typeof DecompressionStream !== 'undefined';
    }

    add(dataType: string, cb: (bar: OHLCV) => void): Unsubscribe {
        let set = this.subs.get(dataType);
        if (!set) {
            set = new Set();
            this.subs.set(dataType, set);
            this.send('sub', dataType);
        }
        set.add(cb);
        this.ensure();
        return () => {
            const s = this.subs.get(dataType);
            if (!s) return;
            s.delete(cb);
            if (s.size === 0) {
                this.subs.delete(dataType);
                this.send('unsub', dataType);
            }
            if (this.subs.size === 0) this.close();
        };
    }

    private send(reqType: 'sub' | 'unsub', dataType: string): void {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ id: `${reqType}-${dataType}-${Date.now()}`, reqType, dataType }));
    }

    private ensure(): void {
        if (this.ws || this.timer !== undefined) return;
        const ws = new WebSocket(WS_URL);
        ws.binaryType = 'arraybuffer';
        this.ws = ws;
        ws.onopen = () => {
            this.failures = 0;
            for (const dt of this.subs.keys()) this.send('sub', dt);
        };
        ws.onmessage = (ev) => {
            const raw = ev.data as ArrayBuffer | string;
            // Frames decompress asynchronously; a chain keeps them in arrival order.
            this.chain = this.chain.then(() => this.handle(raw)).catch(() => undefined);
        };
        ws.onclose = () => {
            if (this.ws !== ws) return;
            this.ws = null;
            if (this.subs.size === 0) return;
            this.failures++;
            this.timer = window.setTimeout(() => {
                this.timer = undefined;
                this.ensure();
            }, Math.min(30_000, 1000 * 2 ** this.failures));
        };
        ws.onerror = () => ws.close();
    }

    private async handle(raw: ArrayBuffer | string): Promise<void> {
        const text = typeof raw === 'string' ? raw : await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        if (text === 'Ping') {
            this.ws?.send('Pong');
            return;
        }
        if (text[0] !== '{') return;
        const msg = JSON.parse(text) as { dataType?: string; data?: WsKline[] | WsKline };
        if (!msg.dataType || !msg.data) return;
        const set = this.subs.get(msg.dataType);
        if (!set) return;
        for (const k of Array.isArray(msg.data) ? msg.data : [msg.data]) {
            const bar: OHLCV = { time: Number(k.T), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v };
            if (!Number.isFinite(bar.time) || !Number.isFinite(bar.close)) continue;
            for (const cb of set) cb(bar);
        }
    }

    private close(): void {
        if (this.timer !== undefined) window.clearTimeout(this.timer);
        this.timer = undefined;
        const ws = this.ws;
        this.ws = null;
        ws?.close();
    }
}

const stream = new KlineStream();

/** Without WebSocket + gzip support: poll the newest two candles. */
function pollKlines(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void): Unsubscribe {
    let stopped = false;
    const tick = async (): Promise<void> => {
        if (stopped) return;
        try {
            for (const bar of await klines(ticker, timeframe, { limit: 2 })) onBar(bar);
        } catch {
            /* next round */
        }
        if (!stopped) window.setTimeout(() => void tick(), 5000);
    };
    window.setTimeout(() => void tick(), 5000);
    return () => {
        stopped = true;
    };
}

// ── Provider ──────────────────────────────────────────────────────────────────────────────

export class BingXProvider implements DataProvider {
    info(): ProviderInfo {
        return {
            name: 'bingx',
            displayName: 'BingX',
            supportedTimeframes: ['1', '3', '5', '15', '30', '60', '120', '240', '360', '480', '720', '1D', '3D', 'W', '1M'],
            capabilities: { enumerate: true, stream: true, symbolInfo: true },
        };
    }

    async listSymbols(): Promise<SymbolDescriptor[]> {
        const list = await loadContracts();
        return list
            .filter((c) => c.status === undefined || c.status === 1)
            .map((c) => ({
                ticker: tickerOf(c.symbol),
                description: `${c.asset ?? c.symbol.split('-')[0]} / ${c.currency ?? c.symbol.split('-')[1] ?? 'USDT'} · BingX perpetuo`,
                type: 'crypto',
            }));
    }

    async getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
        await loadContracts().catch(() => undefined);
        const pair = bingxPair(ticker);
        const c = bySymbol.get(tickerOf(pair));
        const digits = Number.isInteger(c?.pricePrecision) ? c!.pricePrecision! : 4;
        const [base, quote] = pair.split('-');
        return {
            ticker,
            tickerid: `BINGX:${ticker}`,
            prefix: 'BINGX',
            description: `${c?.asset ?? base} / ${c?.currency ?? quote ?? 'USDT'} · BingX perpetuo`,
            type: 'crypto',
            timezone: 'Etc/UTC',
            session: '24x7',
            currency_code: c?.currency ?? quote,
            mintick: 10 ** -digits,
            pricescale: 10 ** digits,
        } as SymbolInfo;
    }

    getBars(ticker: string, timeframe: string, range: BarRange): Promise<OHLCV[]> {
        return klines(ticker, timeframe, range);
    }

    getBarsProgressive(ticker: string, timeframe: string, range: BarRange, onBatch: (bars: OHLCV[]) => void): Promise<OHLCV[]> {
        return klines(ticker, timeframe, range, onBatch);
    }

    subscribe(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void): Unsubscribe {
        const interval = intervalOf(timeframe);
        if (!interval || !KlineStream.supported()) return pollKlines(ticker, timeframe, onBar);
        return stream.add(`${bingxPair(ticker)}@kline_${interval}`, onBar);
    }
}

// ── 24 h tickers (watchlist and alerts) ───────────────────────────────────────────────────

export interface BingxTicker {
    symbol: string;
    lastPrice: string;
    priceChangePercent: string;
    quoteVolume?: string;
}

/** Every BingX perpetual's 24 h ticker in one request. */
export const bingxTickers = (): Promise<BingxTicker[]> => api<BingxTicker[]>('/openApi/swap/v2/quote/ticker');
