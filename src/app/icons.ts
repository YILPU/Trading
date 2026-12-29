// App icons, registered in Vela's icon registry (16px stroke icons, `currentColor`).
import { registerIcon, svg16 } from '@luxalgo/vela/ui';
// Outliners isotipo from the 2025 brandbook, filled with `currentColor`: white on the dark theme,
// black on the light one (the brandbook's negative/positive versions).
import ISOTIPO from '../brand/isotipo.svg?raw';

const ICONS: Record<string, string> = {
    'oc-watchlist': '<path d="M2.5 4h7M2.5 8h7M2.5 12h7"/><path d="M12 3.2l.7 1.4 1.5.2-1.1 1 .3 1.6-1.4-.8-1.4.8.3-1.6-1.1-1 1.5-.2z"/>',
    'oc-alert': '<path d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11v1h11v-1L12 8.5V6a4 4 0 0 0-4-4z"/><path d="M6.5 13.5a1.5 1.5 0 0 0 3 0"/><path d="M12.5 1.8l1.2 1.2"/>',
    'oc-library': '<path d="M3 2.5h3v11H3zM7 2.5h3v11H7z"/><path d="m11 3.2 2.6-.7 2 10.6-2.6.6z" transform="translate(-1.2 0)"/>',
    'oc-code': '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3 7 13"/>',
    'oc-tester': '<path d="M2 13.5h12"/><path d="M3 11l3-3.5 2.5 2L13 4"/><path d="M10.5 4H13v2.5"/>',
    'oc-replay': '<path d="M3 3v4h4"/><path d="M3.3 7A5 5 0 1 1 4.5 11.5"/><path d="m7.5 6 3 2-3 2z"/>',
    'oc-sun': '<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>',
    'oc-moon': '<path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z"/>',
    'oc-backup': '<path d="M8 2v8M5 7l3 3 3-3"/><path d="M2.5 11v2.5h11V11"/>',
    'oc-play': '<path d="m5 3.5 7 4.5-7 4.5z"/>',
    'oc-pause': '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
    'oc-step': '<path d="m4 3.5 6 4.5-6 4.5z"/><path d="M12 3.5v9"/>',
    'oc-stop': '<rect x="4" y="4" width="8" height="8" rx="1"/>',
    'oc-star': '<path d="m8 2 1.8 3.7 4 .6-2.9 2.8.7 4L8 11.2 4.4 13.1l.7-4L2.2 6.3l4-.6z"/>',
    'oc-star-fill': '<path d="m8 2 1.8 3.7 4 .6-2.9 2.8.7 4L8 11.2 4.4 13.1l.7-4L2.2 6.3l4-.6z" fill="currentColor"/>',
    'oc-plus': '<path d="M8 3v10M3 8h10"/>',
    'oc-edit': '<path d="M10.6 2.6l2.8 2.8L6 12.8H3.2V10z"/><path d="M9.2 4l2.8 2.8"/>',
    'oc-trash':'<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 9h5.8l.6-9"/>',
    'oc-eye': '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
    'oc-eye-off': '<path d="M2 2l12 12"/><path d="M6.6 4A6.6 6.6 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a12 12 0 0 1-2 2.6M9.9 12.2a6 6 0 0 1-1.9.3C4 12.5 1.5 8 1.5 8a12 12 0 0 1 2.5-3"/>',
    'oc-ai': '<path d="M8 1.8 9.3 5.6 13.2 7 9.3 8.4 8 12.2 6.7 8.4 2.8 7 6.7 5.6z"/><path d="M12.6 11.2l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z"/>',
    'oc-status': '<circle cx="8" cy="8" r="3" fill="currentColor"/>',
    'oc-tradfi': '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.8 1.7 2.6 3.7 2.6 6S9.8 12.3 8 14M8 2C6.2 3.7 5.4 5.7 5.4 8S6.2 12.3 8 14"/>',
    'oc-scan': '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/><path d="M4.8 7.6 6.2 6l1.4 1.8L9.2 5.6"/>',
    'oc-calc': '<rect x="3.5" y="1.5" width="9" height="13" rx="1.5"/><path d="M5.5 4.5h5M5.5 8h1M7.5 8h1M9.5 8h1M5.5 10.5h1M7.5 10.5h1M9.5 10.5h1M5.5 12.8h1M7.5 12.8h3"/>',
    'oc-close': '<path d="M4 4l8 8M12 4l-8 8"/>',
    'oc-check': '<path d="m3.5 8.5 3 3 6-7"/>',
    'oc-indicators': '<path d="M1.5 11.5c1.6 0 2.2-7 4.2-7s2.4 7 4.4 7 2.6-4 4.4-4"/>',
};

export function registerAppIcons(): void {
    for (const [id, body] of Object.entries(ICONS)) registerIcon(id, svg16(body));
    registerIcon('oc-logo', ISOTIPO.trim());
}
