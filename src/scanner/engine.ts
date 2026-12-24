// The RSI PRO+ X «ADX + Squeeze Momentum» signal, computed in TypeScript so the scanner can run
// it over hundreds of markets without the Pine engine. It follows the Panel script line by
// line (same inputs, same defaults, same Pine semantics: RMA seeded with an SMA, EMA seeded
// with an SMA, `ta.barssince`, `ta.linreg`, the one-signal-per-momentum-turn rule) and only
// looks at CLOSED candles, like the script's «Solo señales con vela cerrada».

export interface Bar {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export interface SignalParams {
    rsiLen: number;
    obLvl: number;
    osLvl: number;
    diLen: number;
    adxSmooth: number;
    adxTh: number;
    sqzLen: number;
    /** «Hacia abajo (agotamiento)» = false, «Cualquier giro» = true. */
    adxAnyTurn: boolean;
    adxTurnMin: number;
    sigWin: number;
    adxPeakWin: number;
    emaFilt: boolean;
    emaFiltLen: number;
    obosFilt: boolean;
    obosWin: number;
    obosMargin: number;
    reqDIq: boolean;
}

/** The Panel script's defaults. */
export const DEFAULT_PARAMS: SignalParams = {
    rsiLen: 14,
    obLvl: 70,
    osLvl: 30,
    diLen: 14,
    adxSmooth: 14,
    adxTh: 25,
    sqzLen: 20,
    adxAnyTurn: false,
    adxTurnMin: 20,
    sigWin: 6,
    adxPeakWin: 12,
    emaFilt: true,
    emaFiltLen: 10,
    obosFilt: true,
    obosWin: 15,
    obosMargin: 0,
    reqDIq: true,
};

export interface SignalSeries {
    buy: boolean[];
    sell: boolean[];
    rsi: number[];
    adx: number[];
    diPlus: number[];
    diMinus: number[];
    sqz: number[];
}

const NaN_ = Number.NaN;
const isNum = (x: number): boolean => !Number.isNaN(x);

/** Pine `ta.rma`: SMA of the first `len` valid values, then Wilder smoothing. */
function rma(src: number[], len: number): number[] {
    const out = new Array<number>(src.length).fill(NaN_);
    let sum = 0;
    let count = 0;
    let prev = NaN_;
    for (let i = 0; i < src.length; i++) {
        const v = src[i]!;
        if (!isNum(v)) continue;
        if (!isNum(prev)) {
            sum += v;
            count++;
            if (count === len) {
                prev = sum / len;
                out[i] = prev;
            }
        } else {
            prev = (prev * (len - 1) + v) / len;
            out[i] = prev;
        }
    }
    return out;
}

/** Pine `ta.ema`: SMA seed, then alpha = 2 / (len + 1). */
function ema(src: number[], len: number): number[] {
    const out = new Array<number>(src.length).fill(NaN_);
    const a = 2 / (len + 1);
    let sum = 0;
    let count = 0;
    let prev = NaN_;
    for (let i = 0; i < src.length; i++) {
        const v = src[i]!;
        if (!isNum(v)) continue;
        if (!isNum(prev)) {
            sum += v;
            count++;
            if (count === len) {
                prev = sum / len;
                out[i] = prev;
            }
        } else {
            prev = a * v + (1 - a) * prev;
            out[i] = prev;
        }
    }
    return out;
}

function sma(src: number[], len: number): number[] {
    const out = new Array<number>(src.length).fill(NaN_);
    for (let i = len - 1; i < src.length; i++) {
        let s = 0;
        for (let j = i - len + 1; j <= i; j++) s += src[j]!;
        out[i] = s / len;
    }
    return out;
}

function windowExtreme(src: number[], len: number, max: boolean): number[] {
    const out = new Array<number>(src.length).fill(NaN_);
    for (let i = len - 1; i < src.length; i++) {
        let m = src[i]!;
        for (let j = i - len + 1; j <= i; j++) {
            const v = src[j]!;
            if (!isNum(v)) {
                m = NaN_;
                break;
            }
            m = max ? Math.max(m, v) : Math.min(m, v);
        }
        out[i] = m;
    }
    return out;
}

/** Pine `ta.linreg(src, len, 0)`: least-squares line over the last `len` values, at the newest. */
function linreg(src: number[], len: number): number[] {
    const out = new Array<number>(src.length).fill(NaN_);
    for (let i = len - 1; i < src.length; i++) {
        let sx = 0;
        let sy = 0;
        let sxy = 0;
        let sxx = 0;
        let ok = true;
        for (let k = 0; k < len; k++) {
            const y = src[i - len + 1 + k]!;
            if (!isNum(y)) {
                ok = false;
                break;
            }
            sx += k;
            sy += y;
            sxy += k * y;
            sxx += k * k;
        }
        if (!ok) continue;
        const slope = (len * sxy - sx * sy) / (len * sxx - sx * sx);
        const intercept = sy / len - (slope * sx) / len;
        out[i] = intercept + slope * (len - 1);
    }
    return out;
}

/** Pine `ta.rsi(close, len)`. */
function rsiOf(close: number[], len: number): number[] {
    const up: number[] = [NaN_];
    const dn: number[] = [NaN_];
    for (let i = 1; i < close.length; i++) {
        const ch = close[i]! - close[i - 1]!;
        up.push(Math.max(ch, 0));
        dn.push(Math.max(-ch, 0));
    }
    const u = rma(up, len);
    const d = rma(dn, len);
    return u.map((uu, i) => {
        const dd = d[i]!;
        if (!isNum(uu) || !isNum(dd)) return NaN_;
        if (dd === 0) return 100;
        if (uu === 0) return 0;
        return 100 - 100 / (1 + uu / dd);
    });
}

/** The Panel's `f_dmi` (Wilder's DMI, as `ta.dmi`). */
function dmi(bars: Bar[], len: number, smooth: number): { p: number[]; m: number[]; adx: number[] } {
    const n = bars.length;
    const plusDM: number[] = [];
    const minusDM: number[] = [];
    const tr: number[] = [];
    for (let i = 0; i < n; i++) {
        const b = bars[i]!;
        if (i === 0) {
            plusDM.push(0);
            minusDM.push(0);
            tr.push(b.high - b.low); // ta.tr(true) on the first bar
            continue;
        }
        const pb = bars[i - 1]!;
        const upM = b.high - pb.high;
        const dnM = pb.low - b.low;
        plusDM.push(upM > dnM && upM > 0 ? upM : 0);
        minusDM.push(dnM > upM && dnM > 0 ? dnM : 0);
        tr.push(Math.max(b.high - b.low, Math.abs(b.high - pb.close), Math.abs(b.low - pb.close)));
    }
    const trR = rma(tr, len);
    const rp = rma(plusDM, len);
    const rm = rma(minusDM, len);
    const p = trR.map((t, i) => (isNum(t) && t > 0 ? (100 * rp[i]!) / t : 0));
    const m = trR.map((t, i) => (isNum(t) && t > 0 ? (100 * rm[i]!) / t : 0));
    const dx = p.map((pp, i) => {
        const s = pp + m[i]!;
        return Math.abs(pp - m[i]!) / (s === 0 ? 1 : s);
    });
    const adx = rma(dx, smooth).map((v) => 100 * v);
    return { p, m, adx };
}

/** `nz(ta.barssince(cond), 999)` for every bar. */
function barsSince(cond: boolean[]): number[] {
    const out: number[] = [];
    let last = -1;
    for (let i = 0; i < cond.length; i++) {
        if (cond[i]) last = i;
        out.push(last < 0 ? 999 : i - last);
    }
    return out;
}

/** Comparisons with na are false in Pine. */
const gt = (a: number, b: number): boolean => isNum(a) && isNum(b) && a > b;
const lt = (a: number, b: number): boolean => isNum(a) && isNum(b) && a < b;
const ge = (a: number, b: number): boolean => isNum(a) && isNum(b) && a >= b;
const le = (a: number, b: number): boolean => isNum(a) && isNum(b) && a <= b;

/** Run the signal over closed bars (oldest first). */
export function computeSignals(bars: Bar[], prm: SignalParams = DEFAULT_PARAMS): SignalSeries {
    const n = bars.length;
    const close = bars.map((b) => b.close);
    const high = bars.map((b) => b.high);
    const low = bars.map((b) => b.low);

    const rsi = rsiOf(close, prm.rsiLen);
    const { p: diPlus, m: diMinus, adx } = dmi(bars, prm.diLen, prm.adxSmooth);

    const hh = windowExtreme(high, prm.sqzLen, true);
    const ll = windowExtreme(low, prm.sqzLen, false);
    const sm = sma(close, prm.sqzLen);
    const base = close.map((c, i) => c - ((hh[i]! + ll[i]!) / 2 + sm[i]!) / 2);
    const sqz = linreg(base, prm.sqzLen);

    const momRise = sqz.map((v, i) => i > 0 && gt(v, sqz[i - 1]!));
    const momUpStart = sqz.map((v, i) => lt(v, 0) && momRise[i]! && !(i > 0 && momRise[i - 1]!));
    const momDnStart = sqz.map((v, i) => gt(v, 0) && !momRise[i]! && i > 0 && momRise[i - 1]!);

    const a1 = (i: number): number => (i >= 1 ? adx[i - 1]! : NaN_);
    const a2 = (i: number): number => (i >= 2 ? adx[i - 2]! : NaN_);
    const adxPeak = adx.map((v, i) => lt(v, a1(i)) && ge(a1(i), a2(i)) && ge(a1(i), prm.adxTurnMin));
    const adxValley = adx.map((v, i) => gt(v, a1(i)) && le(a1(i), a2(i)) && ge(a1(i), prm.adxTurnMin));
    const bsPeak = barsSince(adxPeak);
    const bsValley = barsSince(adxValley);
    const bsUp = barsSince(momUpStart);
    const bsDn = barsSince(momDnStart);

    const emaF = ema(close, prm.emaFiltLen);
    const lowRsi = windowExtreme(rsi, prm.obosWin, false);
    const highRsi = windowExtreme(rsi, prm.obosWin, true);

    const buy: boolean[] = [];
    const sell: boolean[] = [];
    let firedUp = false;
    let firedDn = false;
    for (let i = 0; i < n; i++) {
        const adxDownOk = lt(adx[i]!, a1(i)) && bsPeak[i]! <= prm.adxPeakWin;
        const adxUpOk = prm.adxAnyTurn && gt(adx[i]!, a1(i)) && bsValley[i]! <= prm.adxPeakWin;
        const adxOkQ = adxDownOk || adxUpOk;
        const idxT = Math.min((adxDownOk ? bsPeak[i]! : bsValley[i]!) + 1, 500);
        const j = i - idxT;
        const dm = j >= 0 ? diMinus[j]! : NaN_;
        const dp = j >= 0 ? diPlus[j]! : NaN_;

        const upPhase = lt(sqz[i]!, 0) && momRise[i]! && bsUp[i]! <= prm.sigWin;
        const dnPhase = gt(sqz[i]!, 0) && !momRise[i]! && bsDn[i]! <= prm.sigWin;
        const wasOS = le(lowRsi[i]!, prm.osLvl + prm.obosMargin);
        const wasOB = ge(highRsi[i]!, prm.obLvl - prm.obosMargin);

        const buyRaw = upPhase && (!prm.obosFilt || wasOS) && adxOkQ && (!prm.reqDIq || gt(dm, dp)) && (!prm.emaFilt || gt(close[i]!, emaF[i]!));
        const sellRaw = dnPhase && (!prm.obosFilt || wasOB) && adxOkQ && (!prm.reqDIq || gt(dp, dm)) && (!prm.emaFilt || lt(close[i]!, emaF[i]!));

        if (momUpStart[i]) firedUp = false;
        if (momDnStart[i]) firedDn = false;
        const b = buyRaw && !firedUp;
        const s = sellRaw && !firedDn;
        if (b) firedUp = true;
        if (s) firedDn = true;
        buy.push(b);
        sell.push(s);
    }
    return { buy, sell, rsi, adx, diPlus, diMinus, sqz };
}

export interface ScanHit {
    side: 'buy' | 'sell';
    /** 0 = the last closed candle. */
    barsAgo: number;
    time: number;
    price: number;
}

/** The most recent signal within the last `lookback` closed candles, if any. */
export function latestSignal(bars: Bar[], s: SignalSeries, lookback: number): ScanHit | null {
    const n = bars.length;
    for (let k = 0; k < Math.min(lookback, n); k++) {
        const i = n - 1 - k;
        if (s.buy[i]) return { side: 'buy', barsAgo: k, time: bars[i]!.time, price: bars[i]!.close };
        if (s.sell[i]) return { side: 'sell', barsAgo: k, time: bars[i]!.time, price: bars[i]!.close };
    }
    return null;
}
