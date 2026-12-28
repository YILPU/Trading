// Favorites side panel: the starred symbols with live price and 24 h change. Add the current
// chart or any symbol from the search box, remove with ✕, reorder with ↑ ↓, click to chart.
// Same favorites as the stars in the watchlist panel.
import { registerSidePanel } from '@luxalgo/vela/plugin';
import { btn, editToggle, h, icon } from '../app/ui';
import { normalizeSymbol, quoteChanged, quotes, type Quote } from '../market/feed';
import { tradfiReady } from '../market/tradfi';
import * as store from './store';
import { formatPrice, guessSymbol, STALE_MS, symbolIndex, symbolParts } from './panel';

export function registerFavoritesPanel(): void {
    registerSidePanel({
        id: 'oc.favorites',
        title: 'Favoritos',
        icon: 'oc-star-fill',
        order: 9,
        width: 300,
        resizable: true,
        minWidth: 240,
        maxWidth: 520,
        mount(ctx, body) {
            body.classList.add('oc-panel', 'oc-watch', 'oc-favs');

            const current = (): string => normalizeSymbol(ctx.symbol);
            const isFav = (sym: string): boolean => store.favoriteList().some((f) => normalizeSymbol(f) === sym);

            const toggleCurrent = h('button.oc-btn.oc-fav-current', { type: 'button', 'data-testid': 'fav-current' });
            toggleCurrent.onclick = () => {
                const sym = current();
                const existing = store.favoriteList().find((f) => normalizeSymbol(f) === sym);
                if (existing) {
                    store.removeFavorite(existing);
                    ctx.toast(`${symbolParts(sym).name} quitado de favoritos`, 'info');
                } else {
                    store.addFavorite(sym);
                    ctx.toast(`${symbolParts(sym).name} agregado a favoritos`, 'success');
                }
            };

            const addInput = h('input.oc-input', { type: 'search', placeholder: 'Agregar cripto (BTC, SOL, PEPE…)', 'aria-label': 'Agregar a favoritos', 'data-testid': 'fav-add' });
            const suggest = h('div.oc-suggest', { role: 'listbox' });
            const pick = (symbol: string): void => {
                if (store.addFavorite(symbol)) ctx.toast(`${symbolParts(symbol).name} agregado a favoritos`, 'success');
                else ctx.toast('Ya está en favoritos', 'info');
                addInput.value = '';
                suggest.replaceChildren();
            };
            addInput.addEventListener('input', () => {
                const q = addInput.value.trim().toLowerCase();
                suggest.replaceChildren();
                if (q.length < 1) return;
                const found = symbolIndex(ctx)
                    .filter((s) => s.text.includes(q))
                    .sort((a, b) => Number(!a.text.startsWith(q)) - Number(!b.text.startsWith(q)) || a.text.length - b.text.length)
                    .slice(0, 30);
                if (!found.length) {
                    // Nothing listed yet (lists still loading or no match): offer the typed ticker.
                    const guess = guessSymbol(addInput.value);
                    if (guess) {
                        const parts = symbolParts(guess);
                        const item = h('button.oc-suggest-item', { type: 'button', role: 'option' }, h('b', { text: `Agregar ${parts.name}` }), h('span.oc-muted', { text: parts.venue }));
                        item.onclick = () => pick(guess);
                        suggest.append(item);
                    }
                    if (!symbolIndex(ctx).length) suggest.append(h('div.oc-muted.oc-suggest-note', { text: 'Cargando mercados…' }));
                }
                for (const s of found) {
                    const parts = symbolParts(s.symbol);
                    const fav = isFav(normalizeSymbol(s.symbol));
                    const item = h('button.oc-suggest-item', { type: 'button', role: 'option' }, h('b', { text: parts.name }), h('span.oc-muted', { text: fav ? `${parts.venue} · ★` : parts.venue }));
                    item.onclick = () => pick(s.symbol);
                    suggest.append(item);
                }
            });
            addInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') suggest.querySelector<HTMLButtonElement>('.oc-suggest-item')?.click();
                else if (e.key === 'Escape') suggest.replaceChildren();
            });

            const tools = h('div.oc-panel-tools', {}, h('div.oc-row.oc-fav-top', {}, toggleCurrent, editToggle(body)), h('div.oc-row.oc-suggest-wrap', {}, addInput, suggest));
            const head = h('div.oc-watch-head', {}, h('span', { text: 'Símbolo' }), h('span', { text: 'Último' }), h('span', { text: '24 h' }));
            const rows = h('div.oc-list.oc-watch-rows', { 'data-testid': 'fav-rows' });
            body.append(tools, head, rows);

            const rowEls = new Map<string, { price: HTMLElement; chg: HTMLElement; dot: HTMLElement }>();

            const paintQuote = (sym: string, q: Quote | undefined): void => {
                const el = rowEls.get(sym);
                if (!el) return;
                if (!q) {
                    el.price.textContent = '—';
                    el.chg.textContent = '';
                    el.dot.className = 'oc-dot';
                    return;
                }
                const prev = Number(el.price.dataset.v);
                el.price.textContent = formatPrice(q.price);
                el.price.dataset.v = String(q.price);
                if (Number.isFinite(prev) && prev !== q.price) {
                    el.price.classList.remove('tick-up', 'tick-down');
                    void el.price.offsetWidth;
                    el.price.classList.add(q.price > prev ? 'tick-up' : 'tick-down');
                }
                el.chg.textContent = q.changePct === null ? '' : `${q.changePct >= 0 ? '+' : ''}${q.changePct.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
                el.chg.className = 'oc-chg ' + (q.changePct === null ? '' : q.changePct >= 0 ? 'up' : 'down');
                const stale = Date.now() - q.time > STALE_MS;
                el.dot.className = 'oc-dot ' + (stale ? 'stale' : 'live');
                el.dot.title = stale ? 'Dato retrasado' : 'En vivo';
            };

            const paint = (): void => {
                const cur = current();
                const curFav = isFav(cur);
                toggleCurrent.replaceChildren(
                    icon(curFav ? 'oc-star-fill' : 'oc-star'),
                    h('span', { text: `${curFav ? 'Quitar' : 'Agregar'} ${symbolParts(cur).name} ${curFav ? 'de' : 'a'} favoritos` }),
                );
                toggleCurrent.classList.toggle('on', curFav);

                const favs = store.favoriteList();
                rows.replaceChildren();
                rowEls.clear();
                if (!favs.length) rows.append(h('div.oc-empty', { text: 'Sin favoritos. Agrega el gráfico actual con el botón de arriba o busca una cripto.' }));
                favs.forEach((sym, i) => {
                    const parts = symbolParts(sym);
                    const price = h('span.oc-price', { text: '—' });
                    const chg = h('span.oc-chg');
                    const dot = h('span.oc-dot');
                    const actions = h(
                        'span.oc-row-actions',
                        {},
                        i > 0 ? btn('Subir', { text: '↑', onClick: (e) => (e.stopPropagation(), store.moveFavorite(sym, -1)) }) : null,
                        i < favs.length - 1 ? btn('Bajar', { text: '↓', onClick: (e) => (e.stopPropagation(), store.moveFavorite(sym, 1)) }) : null,
                        btn('Quitar de favoritos', { icon: 'oc-close', onClick: (e) => (e.stopPropagation(), store.removeFavorite(sym)) }),
                    );
                    const row = h(
                        'div.oc-watch-row',
                        { role: 'button', tabindex: 0, 'data-testid': 'fav-row', 'data-symbol': sym, title: `Abrir ${parts.name} en el gráfico` },
                        h('span.oc-watch-sym', {}, dot, h('span.oc-watch-name', {}, h('b', { text: parts.name }), h('small', { text: parts.venue }))),
                        price,
                        chg,
                        actions,
                    );
                    if (normalizeSymbol(sym) === cur) row.classList.add('active');
                    row.onclick = () => ctx.setSymbol(sym);
                    row.onkeydown = (e) => {
                        if (e.key === 'Enter') ctx.setSymbol(sym);
                    };
                    rows.append(row);
                    rowEls.set(sym, { price, chg, dot });
                    paintQuote(sym, quotes.get(sym));
                });
            };

            const offQuote = quoteChanged.on((q) => paintQuote(q.symbol, q));
            const offWatch = store.watchChanged.on(paint);
            const offTradfi = tradfiReady.on(paint);
            const staleTimer = window.setInterval(() => {
                for (const sym of rowEls.keys()) paintQuote(sym, quotes.get(sym));
            }, 15_000);
            let offMarket: (() => void) | null = null;
            paint();
            return {
                onChart(chart) {
                    offMarket?.();
                    offMarket = chart.on('market:changed', () => paint());
                    paint();
                },
                onOpen: paint,
                destroy() {
                    offQuote();
                    offWatch();
                    offTradfi();
                    offMarket?.();
                    window.clearInterval(staleTimer);
                },
            };
        },
    });
}
