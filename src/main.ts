import { bootNotice } from './app/boot';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { CoinbaseProvider } from '@luxalgo/vela/providers/coinbase';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { withThreeDay } from './market/three-day';
import { withFuturesStream } from './market/binance-futures';
import { MacroProvider } from './market/macro';
import { BingXProvider } from './market/bingx';
import { APP_FORMATTERS } from './app/number-format';
import { registerHistoryAutoload } from './market/history';
import { registerLocale } from '@luxalgo/vela/plugin';
import es from '@luxalgo/vela/locales/es';
import { ES_EXTRA } from './app/locale-es-extra';
import { PineWorkerEngine } from '@luxalgo/vela-pinets';
import { setWorkspace } from './app/app';
import { registerBackup } from './app/backup';
import { startUpdater } from './app/updater';
import { registerAppIcons } from './app/icons';
import { registerStatus } from './app/status';
import { WORKSPACE_KEY } from './app/storage';
import { THEME_IDS, registerThemeActions, registerThemes, themeMode } from './app/theme';
import { registerWatermarkLogo } from './app/watermark';
import { installTouchMenuFix } from './app/touch-menus';
import { installPixelSnap } from './app/pixel-snap';
import { registerAlerts } from './alerts/alerts';
import { registerIndicatorPicker } from './indicators/picker';
import { registerEditor } from './pine/editor';
import { registerLibraryPanel } from './pine/library-panel';
import { createSandboxedWorker } from './pine/sandbox';
import { PooledEngine } from './pine/pool-engine';
import { onRestoreNotice, registerScriptPersistence } from './pine/scripts';
import { registerReplay } from './replay/replay';
import { registerStrategyTester } from './strategy/tester';
import { registerWatchlistPanel } from './watchlist/panel';
import { registerTradfiPanel } from './watchlist/tradfi-panel';
import { registerFavoritesPanel } from './watchlist/favorites-panel';
import { registerRiskPanel } from './risk/panel';
import { registerScannerPanel } from './scanner/panel';
import '@fontsource-variable/montserrat'; // brandbook typeface, bundled locally (OFL-1.1)
import './styles/app.css';

// Contributions register at import time, before the shell is built (Vela SDK rule).
registerLocale(es);
registerLocale(ES_EXTRA);
registerAppIcons();
registerThemes();
registerThemeActions();
registerScriptPersistence();
registerIndicatorPicker();
registerEditor();
registerLibraryPanel();
registerWatchlistPanel();
registerFavoritesPanel();
registerRiskPanel();
registerTradfiPanel();
registerScannerPanel();
registerAlerts();
registerReplay();
registerStrategyTester();
registerStatus();
registerBackup();
registerHistoryAutoload();
registerWatermarkLogo();
installTouchMenuFix();
installPixelSnap();

const mode = themeMode();
document.documentElement.dataset.ocTheme = mode;

const ws = new VelaWorkspace('#app', {
    layout: '1',
    symbol: 'BINANCE:BTCUSDT',
    timeframe: '240',
    bars: 3000,
    live: true,
    theme: THEME_IDS[mode],
    locale: 'es',
    // Huge values (e.g. a global M2 sum) read compact on the fixed-width price axis.
    formatters: APP_FORMATTERS,
    autofocus: true,
    providers: {
        binance: () => withThreeDay(withFuturesStream(new BinanceProvider())),
        coinbase: () => withThreeDay(new CoinbaseProvider()),
        hyperliquid: () => withThreeDay(new HyperliquidProvider()),
        bingx: () => new BingXProvider(),
        // Official M2 and exchange-rate series, as in TradingView's ECONOMICS:/FX:/FX_IDC:
        // symbols, downloaded by the local server (server/macro.ts).
        economics: () => new MacroProvider('economics'),
        fx: () => new MacroProvider('fx'),
        fx_idc: () => new MacroProvider('fx_idc'),
    },
    // Both modes use the official, unmodified PineWorkerEngine; its worker is started inside
    // a sandboxed iframe (src/pine/sandbox.ts). One unit per language, so stopping a stuck
    // JavaScript script never takes the Pine scripts down with it.
    engines: {
        // One worker per indicator (pool of up to 4): the scripts run in parallel instead of
        // one after another on a single core (src/pine/pool-engine.ts).
        pine: () => new PooledEngine(() => new PineWorkerEngine({ props: 'strategy', createWorker: () => createSandboxedWorker('pine') })) as unknown as PineWorkerEngine,
        'pinets-js': () => new PooledEngine(() => new PineWorkerEngine({ props: 'strategy', createWorker: () => createSandboxedWorker('pinets-js') })) as unknown as PineWorkerEngine,
    },
    defaultLanguage: 'pine',
    timeframes: ['1', '3', '5', '15', '30', '60', '120', '240', '360', '480', '720', 'D', '3D', 'W', 'M'],
    topbar: {
        left: ['oc.brand', 'symbol', 'compare', 'timeframes', 'style', 'indicators', 'oc.editor', 'oc.replay', 'layout', 'undo-redo'],
        right: ['oc.status', 'actions', 'alerts', 'oc.theme', 'oc.backup', 'screenshot', 'fullscreen'],
    },
    sidebar: { top: ['oc.favorites', 'oc.watchlist', 'oc.tradfi', 'oc.scanner', 'oc.risk', 'oc.alerts', 'oc.library', 'oc.tester', '|', 'objects', 'dataWindow'] },
    persist: WORKSPACE_KEY,
});
setWorkspace(ws);
onRestoreNotice((msg) => ws.toast(msg, 'info', 6000));
if (bootNotice) ws.toast(bootNotice.message, bootNotice.kind, 6000);

void ws.chart.ready().then(() => document.getElementById('oc-splash')?.remove());

(window as unknown as { __ws: VelaWorkspace }).__ws = ws;

// One-click timeframes: Vela shows starred timeframes as chips next to the dropdown. Star
// 15m · 1h · 4h · 1D once for users who have none (they can star or unstar any in the menu).
try {
    const w = ws as unknown as { tfFavs?: string[]; setTimeframeFavorite?: (tf: string, on: boolean) => void };
    if (!localStorage.getItem('oc.tfChipsSeeded')) {
        if (!w.tfFavs?.length) for (const tf of ['D', '240', '60', '15']) w.setTimeframeFavorite?.(tf, true);
        localStorage.setItem('oc.tfChipsSeeded', '1');
    }
} catch {
    /* storage unavailable: the dropdown still works */
}
startUpdater();
