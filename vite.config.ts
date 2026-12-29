import { defineConfig, type Plugin } from 'vite';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { macroData } from './server/macro.ts';

// Versions are read from the INSTALLED packages, so the UI (and the "Adaptar con IA"
// prompt) always reports what really runs, never a hard-coded guess.
const readVersion = (relPath: string): string =>
    JSON.parse(readFileSync(new URL(relPath, import.meta.url), 'utf8')).version as string;
const versionOf = (pkg: string): string => readVersion(`./node_modules/${pkg}/package.json`);

/**
 * `virtual:vela-pinets-worker` — the OFFICIAL @luxalgo/vela-pinets worker script, unmodified.
 * PineWorkerEngine keeps it as a private string constant (`worker_default`) that it would
 * start as a same-origin Blob worker; the app starts that same code inside a sandboxed
 * iframe instead (see src/pine/sandbox.ts), through the engine's `createWorker` option.
 * The string literal is read from the installed dist file and evaluated in an empty VM
 * context, so the bytes are exactly the ones the package ships.
 */
function velaPinetsWorker(): Plugin {
    const VIRTUAL = 'virtual:vela-pinets-worker';
    const RESOLVED = '\0' + VIRTUAL;
    const dist = fileURLToPath(new URL('./node_modules/@luxalgo/vela-pinets/dist/index.js', import.meta.url));
    const extract = (): string => {
        const src = readFileSync(dist, 'utf8');
        const marker = 'var worker_default = ';
        const at = src.indexOf(marker);
        if (at < 0) throw new Error(`worker_default not found in ${dist}`);
        const start = at + marker.length;
        const quote = src[start];
        if (quote !== "'" && quote !== '"' && quote !== '`') throw new Error('worker_default is not a string literal');
        let i = start + 1;
        while (i < src.length && src[i] !== quote) i += src[i] === '\\' ? 2 : 1;
        const code = runInNewContext(src.slice(start, i + 1)) as unknown;
        if (typeof code !== 'string' || code.length < 10_000) throw new Error('worker_default literal looks wrong');
        return code;
    };
    let cached: string | null = null;
    return {
        name: 'oc-vela-pinets-worker',
        resolveId(id) {
            return id === VIRTUAL ? RESOLVED : undefined;
        },
        load(id) {
            if (id !== RESOLVED) return undefined;
            cached ??= extract();
            return `export default ${JSON.stringify(cached)};`;
        },
    };
}

/** One id per build (commit + time): the app compares it with /version.json to know a newer
 *  version was published (src/app/updater.ts). */
const BUILD_ID = `${(process.env.GITHUB_SHA ?? 'local').slice(0, 7)}-${Date.now().toString(36)}`;

/** Writes version.json next to index.html in the build. */
/**
 * Chart zoom tuned for reading candles: Vela lets a bar grow to 1000 px and zooms ~50 % per
 * mouse-wheel notch, so a few notches leave two giant candles on screen. Here a candle stops
 * at 48 px wide, each notch zooms ~15 %, and a pinch zooms around the latest candle, closer
 * to TradingView.
 */
function chartZoom(): Plugin {
    return {
        name: 'oc-chart-zoom',
        enforce: 'pre',
        transform(code, id) {
            if (!id.includes('@luxalgo/vela') || !code.includes('var MAX_BAR_SPACING = 1e3;')) return null;
            const out = code
                .replace('var MAX_BAR_SPACING = 1e3;', 'var MAX_BAR_SPACING = 48;')
                // Candles like TradingView: 1 px wicks, bodies ~80 % of the bar width (Vela: 70 %
                // rounded DOWN to whole CSS px, so at 4-5 px a candle was a 2 px stick), always a
                // 1 px gap, and bodies drawn down to 2 px per bar instead of 3.
                // Initial framing like TradingView: about 6.5 px per bar instead of always 200
                // bars (on a narrow pane that gave 2-3 px sticks that looked stretched).
                .replace(
                    'const visibleBars = Math.min(n, 200);',
                    'const visibleBars = Math.min(n, 200, Math.max(30, Math.floor(w / 6.5) - this.scene.style.margins.right));',
                )
                .replace('var CANDLE_BODY_MIN_SPACING = 3;', 'var CANDLE_BODY_MIN_SPACING = 2;')
                .replace('var CANDLE_WICK_W = 1.5;', 'var CANDLE_WICK_W = 1;')
                .replace(
                    'let bodyDev = Math.max(wickDev, Math.round(Math.floor(spacing * 0.7 * bodyScale) * dpr));\n  if ((bodyDev - wickDev) % 2 !== 0) bodyDev += 1;',
                    'const slotDev = Math.round(spacing * dpr);\n  const maxBodyDev = slotDev - Math.max(1, Math.round(spacing * 0.2 * dpr));\n  let bodyDev = Math.max(wickDev, Math.min(maxBodyDev, Math.round(spacing * 0.8 * bodyScale * dpr)));\n  if ((bodyDev - wickDev) % 2 !== 0) bodyDev += bodyDev + 1 <= maxBodyDev ? 1 : -1;\n  bodyDev = Math.max(wickDev, bodyDev);',
                )
                .replace('var WHEEL_ZOOM_K = 4e-3;', 'var WHEEL_ZOOM_K = 1.4e-3;')
                // Pinch (iPad): while the latest candle is on screen, zoom around the right edge like
                // the mouse wheel does, instead of around the fingers. Anchored at the fingers, a
                // pinch-out pushed the candles to the left and left half the chart empty.
                .replace(
                    'this.pinchAnchorLogical = coords.xToLogical((a.x + b.x) / 2);',
                    'this.pinchRight = coords.rightEdgeLogical >= coords.barCount - 1 - 2; this.pinchAnchorLogical = this.pinchRight ? coords.rightEdgeLogical : coords.xToLogical((a.x + b.x) / 2);',
                )
                // Empty space to the right of the latest candle: Vela allows almost the whole width
                // (only 2 candles left on screen), so a fling or pinch could leave the chart empty.
                // Keep it to at most half of the chart, so there is room to project to the right.
                .replace('const maxRo = visBars - (minVisible - 1);', 'const maxRo = Math.min(visBars - (minVisible - 1), Math.max(3, visBars * 0.5));')
                .replace('const midX = (a.x + b.x) / 2;\n    this.deps.apply({\n      barSpacing,', 'const midX = this.pinchRight ? coords.width : (a.x + b.x) / 2;\n    this.deps.apply({\n      barSpacing,');
            if (!out.includes('this.pinchRight ? coords.width') || !out.includes('visBars * 0.5') || !out.includes('const slotDev') || !out.includes('Math.floor(w / 6.5)')) this.warn('oc-chart-zoom: no se pudo ajustar el zoom de Vela');
            return out;
        },
    };
}

function buildVersion(): Plugin {
    return {
        name: 'oc-build-version',
        apply: 'build',
        generateBundle() {
            this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID, at: new Date().toISOString() }) });
        },
        // files.json: every published file with its size and hash. The Windows app's local server
        // (public/windows/servidor.ps1) reads it to update itself from GitHub Pages, downloading
        // only the files that changed.
        closeBundle() {
            const out = resolve(fileURLToPath(new URL('.', import.meta.url)), 'dist');
            if (!existsSync(out)) return;
            const files: Array<{ p: string; h: string; s: number }> = [];
            const walk = (dir: string): void => {
                for (const name of readdirSync(dir)) {
                    const full = join(dir, name);
                    if (statSync(full).isDirectory()) walk(full);
                    else {
                        const rel = relative(out, full).split(sep).join('/');
                        if (rel === 'files.json') continue;
                        const buf = readFileSync(full);
                        files.push({ p: rel, h: createHash('sha256').update(buf).digest('hex').slice(0, 16), s: buf.length });
                    }
                }
            };
            walk(out);
            files.sort((x, y) => x.p.localeCompare(y.p));
            writeFileSync(join(out, 'files.json'), JSON.stringify({ build: BUILD_ID, files }));
        },
    };
}

export default defineConfig({
    // Ruta base. '/' en local; el flujo de GitHub Pages usa OC_BASE=/<nombre-del-repo>/ (ver docs/IPAD.md).
    base: process.env.OC_BASE || '/',
    // macroData: M2 and exchange rates for ECONOMICS:/FX:/FX_IDC: symbols (server/macro.ts).
    plugins: [chartZoom(), velaPinetsWorker(), macroData(), buildVersion()],
    define: {
        __APP_VERSION__: JSON.stringify(readVersion('./package.json')),
        __BUILD_ID__: JSON.stringify(BUILD_ID),
        __PINETS_VERSION__: JSON.stringify(versionOf('pinets')),
        __VELA_VERSION__: JSON.stringify(versionOf('@luxalgo/vela')),
        __VELA_PINETS_VERSION__: JSON.stringify(versionOf('@luxalgo/vela-pinets')),
        __MONACO_VERSION__: JSON.stringify(versionOf('monaco-editor')),
    },
    // OC_HOST=0.0.0.0 (INICIAR-IPAD.bat) abre la app a la red local para usarla desde el iPad.
    server: { port: 5173, strictPort: true, host: process.env.OC_HOST || '127.0.0.1', proxy: { '/api/bingx/openApi/swap/': { target: 'https://open-api.bingx.com', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api\/bingx/, '') } } },
    preview: { port: 5173, strictPort: true, host: process.env.OC_HOST || '127.0.0.1', proxy: { '/api/bingx/openApi/swap/': { target: 'https://open-api.bingx.com', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api\/bingx/, '') } } },
    worker: { format: 'es' },
    build: { target: 'es2022', chunkSizeWarningLimit: 12000, sourcemap: false },
});
