// Macro symbols through the script engine.
//
// PineTS (pinets 0.13, `request.security`) strips a requested symbol's exchange by keeping
// only the text between its first and second ':' — "ECONOMICS:USM2" becomes "USM2" and
// "ECONOMICS:EUM2*FX:EURUSD" becomes "EUM2*FX", so an operation between macro symbols (as
// TradingView writes them) never reaches the data provider whole. The script unit's relay
// (src/pine/sandbox.ts) therefore hands the worker every macro symbol string with '~' in place
// of ':' (PineTS passes it through untouched) and gives the worker's data requests their ':'
// back before they reach Vela, whose `economics` / `fx` / `fx_idc` providers then receive the
// full expression. Neither PineTS nor vela-pinets is modified: this only rewrites messages.

/** A whole macro symbol or operation as written in a script, e.g. `ECONOMICS:EUM2*FX:EURUSD`. */
const MACRO_TEXT = /^(?:ECONOMICS|FX|FX_IDC):[A-Za-z0-9_:.*/+\-() ]+$/i;
/** The same, in its worker form. */
const ALIASED = /^(?:ECONOMICS|FX|FX_IDC)~[A-Za-z0-9_~.*/+\-() ]+$/i;

const toWorker = (text: string): string => (MACRO_TEXT.test(text) ? text.replace(/:/g, '~') : text);
const fromWorker = (text: string): string => (ALIASED.test(text) ? text.replace(/~/g, ':') : text);

/** The script with every macro symbol string literal in its worker form (comments untouched). */
export function aliasMacroLiterals(source: string): string {
    if (!/(?:ECONOMICS|FX|FX_IDC):/i.test(source)) return source;
    let out = '';
    let i = 0;
    while (i < source.length) {
        const c = source[i]!;
        if (c === '/' && (source[i + 1] === '/' || source[i + 1] === '*')) {
            const end = source[i + 1] === '/' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2);
            const j = end < 0 ? source.length : source[i + 1] === '/' ? end : end + 2;
            out += source.slice(i, j);
            i = j;
        } else if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < source.length && source[j] !== c && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
            const closed = source[j] === c;
            const body = source.slice(i + 1, Math.min(j, source.length));
            out += c + (closed ? toWorker(body) + c : body);
            i = closed ? j + 1 : j;
        } else if (c === '`') {
            // JavaScript template literal: copied as is.
            let j = i + 1;
            while (j < source.length && source[j] !== '`') j += source[j] === '\\' ? 2 : 1;
            out += source.slice(i, j + 1);
            i = j + 1;
        } else {
            out += c;
            i++;
        }
    }
    return out;
}

function deep(value: unknown, map: (s: string) => string): unknown {
    if (typeof value === 'string') return map(value);
    if (Array.isArray(value)) return value.map((v) => deep(v, map));
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = deep(v, map);
        return out;
    }
    return value;
}

type Message = { kind?: string; source?: unknown; inputs?: unknown; symbol?: unknown; prepared?: unknown };

/** A message on its way to the worker. */
export function toWorkerMessage(message: unknown): unknown {
    const m = message as Message;
    if (!m || typeof m !== 'object') return message;
    if (m.kind === 'prepare' && typeof m.source === 'string') return { ...m, source: aliasMacroLiterals(m.source) };
    // Symbol inputs the user typed in the settings (input.symbol): same form as the literals.
    if (m.kind === 'execute' && m.inputs && typeof m.inputs === 'object') return { ...m, inputs: deep(m.inputs, toWorker) };
    return message;
}

/** Open interest (`BTCUSDT.P_OI`, src/market/open-interest.ts) is served by the Binance
 *  provider, but PineTS hands over the symbol without its exchange and no symbol index lists
 *  it, so the request would resolve nowhere: give it back its `BINANCE:` prefix. */
const withOiExchange = (symbol: string): string => (/^[A-Za-z0-9]+\.P_OI$/i.test(symbol) ? `BINANCE:${symbol}` : symbol);

/** A message from the worker, before the engine reads it. */
export function fromWorkerMessage(message: unknown): unknown {
    const m = message as Message;
    if (!m || typeof m !== 'object') return message;
    if ((m.kind === 'fetchSeries' || m.kind === 'fetchFootprints') && typeof m.symbol === 'string') return { ...m, symbol: withOiExchange(fromWorker(m.symbol)) };
    // The settings dialog shows input defaults as written in the script. The prepared script's
    // opaque token keeps the worker form: it goes back to the worker on every run.
    if (m.kind === 'prepared' && m.prepared && typeof m.prepared === 'object') {
        const p = m.prepared as { inputs?: unknown; props?: unknown };
        return { ...m, prepared: { ...p, inputs: deep(p.inputs, fromWorker), ...(p.props !== undefined ? { props: deep(p.props, fromWorker) } : {}) } };
    }
    return message;
}
