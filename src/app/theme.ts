// Visual identity: Outliners dark/light themes (Vela's theme registry), the brand button and
// the theme toggle in the topbar, and the "Acerca de" dialog with versions and attributions.
import { createTheme, registerTheme } from '@luxalgo/vela';
import { registerWidgetAction, type WidgetContext } from '@luxalgo/vela/plugin';
import { Dialog } from '@luxalgo/vela/ui';
import { workspace, VERSIONS } from './app';
import { load, save } from './storage';

export type ThemeMode = 'dark' | 'light';
export const THEME_IDS: Record<ThemeMode, string> = { dark: 'outliners-dark', light: 'outliners-light' };

/** Outliners brandbook 2025: color palette (dark to light) and the gradient's mint end. */
export const BRAND = {
    ink: '#041111',
    ink2: '#0D1916',
    deep: '#042320',
    pine: '#02403B',
    teal: '#027268',
    green: '#25A091',
    mint: '#51DFC5',
} as const;

/** Montserrat is the brandbook's text face. It styles the app's chrome only: the chart canvas
 *  keeps the narrower system sans so prices still fit the fixed-width price axis. */
export const BRAND_FONT = "'Montserrat Variable', Montserrat, 'Segoe UI', system-ui, sans-serif";

/** macOS dark (Sonoma/Sequoia): system font, neutral graphite surfaces, hairline separators
 *  and the system blue accent. The chart keeps the narrower system sans for prices. */
export const MAC_FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', 'Helvetica Neue', 'Segoe UI Variable', 'Segoe UI', Inter, system-ui, sans-serif";
export const MAC = {
    bg: '#161618',
    surface: '#1C1C1E',
    elev: '#2C2C2E',
    sunken: '#121214',
    text: '#F5F5F7',
    muted: '#98989D',
    faint: '#636366',
    blue: '#0A84FF',
    green: '#30D158',
    red: '#FF453A',
} as const;

export function registerThemes(): void {
    registerTheme({
        id: THEME_IDS.dark,
        label: 'Oscuro (estilo Mac)',
        theme: createTheme({
            base: 'dark',
            accent: MAC.blue,
            radius: 'lg',
            colors: { background: MAC.bg, text: MAC.text, grid: '#1F1F22', border: '#2A2A2D', up: MAC.green, down: MAC.red, accent: MAC.blue },
            tokens: {
                font: MAC_FONT,
                fg: MAC.text,
                'fg-muted': MAC.muted,
                'fg-faint': MAC.faint,
                'fg-bright': '#FFFFFF',
                surface: MAC.surface,
                'surface-elev': MAC.elev,
                'surface-overlay': MAC.elev,
                'surface-sunken': MAC.sunken,
                border: 'rgba(255, 255, 255, 0.09)',
                'border-strong': 'rgba(255, 255, 255, 0.16)',
                'border-soft': 'rgba(255, 255, 255, 0.06)',
                'border-faint': 'rgba(255, 255, 255, 0.04)',
                hover: 'rgba(255, 255, 255, 0.06)',
                active: 'rgba(255, 255, 255, 0.10)',
                'hover-strong': 'rgba(255, 255, 255, 0.12)',
                focus: 'rgba(10, 132, 255, 0.65)',
                'focus-soft': 'rgba(10, 132, 255, 0.28)',
                'accent-bright': '#409CFF',
                highlight: 'rgba(10, 132, 255, 0.18)',
                'selected-bg': 'rgba(10, 132, 255, 0.24)',
                'selected-fg': '#FFFFFF',
                'fg-on-fill': '#FFFFFF',
                up: MAC.green,
                down: MAC.red,
                profit: MAC.green,
                loss: MAC.red,
                danger: MAC.red,
                scroll: 'rgba(255, 255, 255, 0.18)',
                shadow: '0 10px 30px rgba(0, 0, 0, 0.45), 0 0 0 0.5px rgba(255, 255, 255, 0.10)',
                'shadow-dialog': '0 24px 70px rgba(0, 0, 0, 0.6), 0 0 0 0.5px rgba(255, 255, 255, 0.14)',
                backdrop: 'rgba(0, 0, 0, 0.40)',
            },
        }),
    });
    registerTheme({
        id: THEME_IDS.light,
        label: 'Claro (estilo Mac)',
        theme: createTheme({
            base: 'light',
            accent: '#007AFF',
            radius: 'lg',
            colors: { background: '#FFFFFF', grid: '#F0F0F2', border: '#E3E3E6', up: '#28A745', down: '#FF3B30', accent: '#007AFF' },
            tokens: { font: MAC_FONT, 'accent-bright': '#0A84FF', 'fg-on-fill': '#FFFFFF' },
        }),
    });
}

export const themeMode = (): ThemeMode => load<ThemeMode>('theme', 'dark');

export function applyThemeMode(mode: ThemeMode): void {
    save('theme', mode);
    document.documentElement.dataset.ocTheme = mode;
    workspace()?.setTheme(THEME_IDS[mode]);
}

function aboutDialog(ctx: WidgetContext): void {
    const body = document.createElement('div');
    body.className = 'oc-about';
    body.innerHTML = `
      <div class="oc-about-head"><span class="oc-about-logo"></span><div><b>Outliners Charts</b><small>v${VERSIONS.app} · uso personal, no comercial</small></div></div>
      <p>Plataforma personal de análisis técnico. Datos de mercado públicos de Binance, Coinbase y Hyperliquid (sin claves de API).</p>
      <table class="oc-kv">
        <tr><td>Motor de gráficos</td><td>Vela™ ${VERSIONS.vela} (LuxAlgo, Apache-2.0)</td></tr>
        <tr><td>Motor de scripts</td><td>PineTS ${VERSIONS.pinets} (LuxAlgo, AGPL-3.0)</td></tr>
        <tr><td>Puente Vela–PineTS</td><td>vela-pinets ${VERSIONS.velaPinets} (LuxAlgo, AGPL-3.0)</td></tr>
        <tr><td>Editor de código</td><td>Monaco Editor ${VERSIONS.monaco} (Microsoft, MIT)</td></tr>
      </table>
      <p class="oc-muted">Gráficos con tecnología <a href="https://velacharts.dev" target="_blank" rel="noopener noreferrer">Vela™</a>.
      Pine Script® es una marca de TradingView, Inc.; esta aplicación no está afiliada a TradingView ni a LuxAlgo.
      Las señales de los indicadores de ejemplo son ejemplos técnicos, no recomendaciones de inversión.</p>`;
    const dlg = new Dialog({ title: 'Acerca de Outliners Charts', content: body, host: ctx.host, closeOnBackdrop: true, onOpenChange: (o) => !o && setTimeout(() => dlg.destroy(), 300) });
    dlg.show();
}

export function registerThemeActions(): void {
    registerWidgetAction({
        id: 'oc.brand',
        target: 'topbar',
        align: 'left',
        order: -1000,
        icon: 'oc-logo',
        label: 'Outliners Charts',
        run: (ctx) => aboutDialog(ctx),
    });
    registerWidgetAction({
        id: 'oc.theme',
        target: 'topbar',
        icon: 'oc-sun',
        iconOnly: true,
        label: 'Cambiar tema claro/oscuro',
        run: () => applyThemeMode(themeMode() === 'dark' ? 'light' : 'dark'),
    });
}
