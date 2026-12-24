// Open interest of Binance USDⓈ-M perpetuals as a series, the way TradingView names it:
// `BINANCE:BTCUSDT.P_OI` (open, high, low and close all equal the open interest in contracts,
// i.e. in coins / shares / ounces; volume carries the value in USD). Pine scripts read it with
// `request.security("BINANCE:BTCUSDT.P_OI", timeframe.period, close)` — the RSI PRO+ X liquidation
// column does — and it can also be opened on the chart.
//
// Source: Binance's public `futures/data/openInterestHist` (no key). Binance keeps only the
// last 30 days of it, at 5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h and 1d: older bars and other
// timeframes have no value (na in Pine), exactly what the scripts already handle.
import type { OHLCV } from '@luxalgo/vela';

const BASE = 'https://fapi.binance.com';
const PAGE = 500;
const KEEP_MS = 30 * 24 * 3600_000;
const POLL_MS = 60_000;

/** Chart timeframe → Binance period. */
const PERIOD: Record<string, [string, number]> = {
    '5': ['5m', 5],
    '15': ['15m', 15],
    '30': ['30m', 30],
    '60': ['1h', 60],
    '120': ['2h', 120],
    '240': ['4h', 240],
    '360': ['6h', 360],
    '720': ['12h', 720],
    D: ['1d', 1440],
    '1D': ['1d', 1440],
};

export const isOpenInterestTicker = (ticker: string): boolean => /\.P_OI$/i.test(ticker.trim());
/** `BTCUSDT.P_OI` → `BTCUSDT`. */
const apiSymbol = (ticker: string): string => ticker.trim().toUpperCase().replace(/\.P_OI$/, '');

interface OiRow {
    timestamp: number;
    sumOpenInterest: string;
    sumOpenInterestValue: string;
}

const toBar = (r: OiRow, periodMs: number): OHLCV => {
    const v = Number(r.sumOpenInterest);
    // Binance stamps each row at the END of its period; bars are keyed by their open time.
    const time = Math.floor(r.timestamp / periodMs) * periodMs - periodMs;
    return { time, open: v, high: v, low: v, close: v, volume: Number(r.sumOpenInterestValue) };
};

async function page(symbol: string, period: string, endTime?: number): Promise<OiRow[]> {
    const q = new URLSearchParams({ symbol, period, limit: String(PAGE) });
    if (endTime) q.set('endTime', String(endTime));
    const r = await fetch(`${BASE}/futures/data/openInterestHist?${q}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = (await r.json()) as OiRow[];
    return Array.isArray(rows) ? rows : [];
}

/** Open-interest bars (oldest first) for the range asked, within Binance's last 30 days. */
export async function openInterestBars(ticker: string, timeframe: string, range: { from?: number; to?: number; limit?: number }): Promise<OHLCV[]> {
    const p = PERIOD[timeframe.trim()];
    if (!p) return []; // Binance has no open-interest history at this timeframe
    const [period, minutes] = p;
    const periodMs = minutes * 60_000;
    const symbol = apiSymbol(ticker);
    const oldest = Math.max(range.from ?? 0, Date.now() - KEEP_MS);
    const want = range.limit ?? 1000;
    const byTime = new Map<number, OHLCV>();
    let end: number | undefined = range.to;
    try {
        for (let guard = 0; guard < 20; guard++) {
            const rows = await page(symbol, period, end);
            if (!rows.length) break;
            for (const r of rows) {
                const b = toBar(r, periodMs);
                if (b.time >= oldest - periodMs) byTime.set(b.time, b);
            }
            const first = rows[0]!.timestamp;
            if (rows.length < PAGE || first <= oldest || byTime.size >= want) break;
            end = first - 1;
        }
    } catch (e) {
        console.warn(`[Outliners] Interés abierto ${symbol} ${period}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
    return bars.length > want ? bars.slice(-want) : bars;
}

/** Live value: the current open interest every minute, on the current period's bar. */
export function subscribeOpenInterest(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void): () => void {
    const p = PERIOD[timeframe.trim()];
    if (!p) return () => undefined;
    const periodMs = p[1] * 60_000;
    const symbol = apiSymbol(ticker);
    let stopped = false;
    let timer = 0;
    const poll = async (): Promise<void> => {
        try {
            const r = await fetch(`${BASE}/fapi/v1/openInterest?symbol=${symbol}`);
            if (r.ok) {
                const j = (await r.json()) as { openInterest: string; time: number };
                const v = Number(j.openInterest);
                if (!stopped && Number.isFinite(v)) onBar({ time: Math.floor(j.time / periodMs) * periodMs, open: v, high: v, low: v, close: v, volume: 0 });
            }
        } catch {
            /* next poll */
        }
        if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
        stopped = true;
        window.clearTimeout(timer);
    };
}
