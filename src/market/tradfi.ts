// Binance TradFi perpetuals: USDⓈ-M futures that follow traditional assets (gold, silver, oil,
// US and Asian stocks, ETFs, FX and pre-IPO companies). Binance lists them with
// `contractType: "TRADIFI_PERPETUAL"` (checked on 2026-12-23: 274 contracts), and Vela's
// BinanceProvider only enumerates `PERPETUAL`, so they never reached the symbol search.
// They trade 24/7 on Binance, also while the underlying market is closed: their price is the
// perpetual contract's, not the official quote of the stock, index or commodity.
//
// Charting needs nothing new: klines, the symbol info and the live stream are the same
// endpoints as any other perpetual (`BINANCE:XAUUSDT.P`). This module only builds the catalog.
import { Emitter } from '../app/storage';

export type TradfiGroup = 'commodities' | 'etf' | 'us' | 'asia' | 'fx' | 'preipo';

export interface TradfiMarket {
    /** App symbol: `BINANCE:XAUUSDT.P`. */
    symbol: string;
    /** Provider ticker: `XAUUSDT.P`. */
    ticker: string;
    /** Exchange symbol: `XAUUSDT`. */
    apiSymbol: string;
    base: string;
    quote: string;
    group: TradfiGroup;
    /** Spanish name when known (`Oro`, `Tesla`), else the base ticker. */
    label: string;
}

export const GROUP_LABEL: Record<TradfiGroup, string> = {
    commodities: 'Materias primas',
    etf: 'Índices y ETF',
    us: 'Acciones EE. UU.',
    asia: 'Asia',
    fx: 'Divisas',
    preipo: 'Pre-IPO',
};
export const GROUP_ORDER: TradfiGroup[] = ['commodities', 'etf', 'us', 'asia', 'fx', 'preipo'];

/** Names for the best-known contracts. Anything else shows its ticker. */
const NAMES: Record<string, string> = {
    XAU: 'Oro', XAG: 'Plata', XPT: 'Platino', XPD: 'Paladio', COPPER: 'Cobre',
    CL: 'Petróleo WTI', BZ: 'Petróleo Brent', NATGAS: 'Gas natural',
    SPY: 'S&P 500 (SPY)', IVV: 'S&P 500 (IVV)', QQQ: 'Nasdaq 100 (QQQ)', IWM: 'Russell 2000 (IWM)',
    TQQQ: 'Nasdaq 100 ×3', SQQQ: 'Nasdaq 100 ×−3', SOXL: 'Semiconductores ×3', SOXS: 'Semiconductores ×−3',
    SOXX: 'Semiconductores (SOXX)', SMH: 'Semiconductores (SMH)', XLE: 'Energía (XLE)', XBI: 'Biotecnología (XBI)',
    GDX: 'Mineras de oro (GDX)', UVXY: 'Volatilidad VIX ×1,5', IBIT: 'Bitcoin ETF (IBIT)', BITO: 'Bitcoin futuros (BITO)',
    EWZ: 'Brasil (EWZ)', EWJ: 'Japón (EWJ)', EWY: 'Corea (EWY)', EWT: 'Taiwán (EWT)', IGV: 'Software (IGV)',
    TSLA: 'Tesla', AAPL: 'Apple', NVDA: 'NVIDIA', MSFT: 'Microsoft', AMZN: 'Amazon', GOOGL: 'Alphabet (Google)',
    META: 'Meta', NFLX: 'Netflix', AMD: 'AMD', INTC: 'Intel', AVGO: 'Broadcom', ORCL: 'Oracle', TSM: 'TSMC (ADR)',
    MU: 'Micron', QCOM: 'Qualcomm', ASML: 'ASML', ARM: 'Arm', SMCI: 'Supermicro', DELL: 'Dell', IBM: 'IBM',
    MSTR: 'Strategy', COIN: 'Coinbase', HOOD: 'Robinhood', CRCL: 'Circle', PLTR: 'Palantir', MARA: 'MARA Holdings',
    JPM: 'JPMorgan', GS: 'Goldman Sachs', BAC: 'Bank of America', V: 'Visa', PYPL: 'PayPal', BRKB: 'Berkshire Hathaway B',
    WMT: 'Walmart', COST: 'Costco', MCD: "McDonald's", KO: 'Coca-Cola', NKE: 'Nike', DIS: 'Disney', UBER: 'Uber',
    LLY: 'Eli Lilly', NVO: 'Novo Nordisk', PFE: 'Pfizer', JNJ: 'Johnson & Johnson', MRNA: 'Moderna', UNH: 'UnitedHealth',
    XOM: 'ExxonMobil', BABA: 'Alibaba', PDD: 'PDD (Temu)', NIO: 'NIO', JD: 'JD.com', MELI: 'MercadoLibre',
    GME: 'GameStop', AMC: 'AMC', RDDT: 'Reddit', SHOP: 'Shopify', SNOW: 'Snowflake', CRM: 'Salesforce', ADBE: 'Adobe',
    TENCENT: 'Tencent', XIAOMI: 'Xiaomi', BYD: 'BYD', MEITUAN: 'Meituan', SAMSUNG: 'Samsung', SKHYNIX: 'SK hynix',
    HYUNDAI: 'Hyundai', TSMC: 'TSMC (Taiwán)', MEDIATEK: 'MediaTek', FOXCONN: 'Foxconn', SONY: 'Sony',
    OPENAI: 'OpenAI', EURUSD: 'EUR/USD', GBPUSD: 'GBP/USD', USDJPY: 'USD/JPY', USDBRL: 'USD/BRL',
};

/** Funds and leveraged products that the exchange files under EQUITY. */
const ETF = new Set([
    'SPY', 'IVV', 'QQQ', 'IWM', 'TQQQ', 'SQQQ', 'SOXL', 'SOXS', 'SOXX', 'SMH', 'XLE', 'XBI', 'GDX', 'UVXY', 'IBIT', 'BITO',
    'EWZ', 'EWZS', 'EWJ', 'EWY', 'EWT', 'EIDO', 'IGV', 'URNM', 'TZA', 'TMF', 'TBT', 'NVDL', 'TSLL', 'AMDL', 'MSTU', 'KORU',
    'CRML', 'NVD', 'DAMD', 'ANDD', 'ANUU', 'MUU', 'SKUU', 'SKDD', 'TSLL', 'ARTY', 'KODEX200',
]);

const COMMODITY_ORDER = ['XAU', 'XAG', 'XPT', 'XPD', 'COPPER', 'CL', 'BZ', 'NATGAS'];

interface ExchangeSymbol {
    symbol: string;
    contractType?: string;
    status?: string;
    baseAsset?: string;
    quoteAsset?: string;
    underlyingType?: string;
}

function groupOf(underlying: string, base: string): TradfiGroup {
    if (underlying === 'COMMODITY') return 'commodities';
    if (underlying === 'FX') return 'fx';
    if (underlying === 'PREMARKET') return 'preipo';
    if (/^(HK|KR|TW|CN|JP)_EQUITY$/.test(underlying)) return 'asia';
    return ETF.has(base) ? 'etf' : 'us';
}

const byTicker = new Map<string, TradfiMarket>();
/** Fires once the catalog is known (names for the watchlist rows). */
export const tradfiReady = new Emitter<void>();
let catalog: Promise<TradfiMarket[]> | null = null;
const INFO_URL = 'https://fapi.binance.com/fapi/v1/exchangeInfo';

/** Parse the futures exchangeInfo into the TradFi catalog (and remember each contract). */
export function parseTradfi(info: { symbols?: ExchangeSymbol[] } | null | undefined): TradfiMarket[] {
    const out: TradfiMarket[] = [];
    for (const s of info?.symbols ?? []) {
        if (s.contractType !== 'TRADIFI_PERPETUAL' || s.status !== 'TRADING') continue;
        const base = s.baseAsset ?? s.symbol;
        const quote = s.quoteAsset ?? '';
        const m: TradfiMarket = {
            symbol: `BINANCE:${s.symbol}.P`,
            ticker: `${s.symbol}.P`,
            apiSymbol: s.symbol,
            base,
            quote,
            group: groupOf(s.underlyingType ?? '', base),
            label: NAMES[base] ?? base,
        };
        out.push(m);
        byTicker.set(m.ticker, m);
    }
    const ci = (b: string): number => (COMMODITY_ORDER.includes(b) ? COMMODITY_ORDER.indexOf(b) : 99);
    out.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || ci(a.base) - ci(b.base) || a.base.localeCompare(b.base) || a.quote.localeCompare(b.quote));
    return out;
}

/** The catalog, loaded once. `info` lets the Binance provider share its own exchangeInfo request. */
export function loadTradfi(info?: () => Promise<unknown>): Promise<TradfiMarket[]> {
    if (!catalog) {
        const source = info ? info() : fetch(INFO_URL).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))));
        catalog = Promise.resolve(source)
            .then((data) => {
                const list = parseTradfi(data as { symbols?: ExchangeSymbol[] });
                tradfiReady.emit();
                return list;
            })
            .catch((err: unknown) => {
                catalog = null; // try again next time
                throw err;
            });
    }
    return catalog;
}

/** The TradFi contract behind an app symbol or ticker (`BINANCE:XAUUSDT.P`, `XAUUSDT.P`), once loaded. */
export function tradfiOf(symbolOrTicker: string): TradfiMarket | undefined {
    const t = symbolOrTicker.trim().replace(/^BINANCE:/i, '').toUpperCase();
    return byTicker.get(t);
}

/** Best guess before the catalog loads: a known TradFi base with a USDT/USDC perpetual. */
export function tradfiNameGuess(symbol: string): string | undefined {
    const m = /^BINANCE:([A-Z0-9]+?)(USDT|USDC)\.P$/i.exec(symbol.trim());
    return m ? NAMES[m[1]!.toUpperCase()] : undefined;
}

/** Text the symbol search matches on: name, group and «tradfi». */
export function searchText(m: TradfiMarket): string {
    return `${m.label} · ${GROUP_LABEL[m.group]} · TradFi`;
}
