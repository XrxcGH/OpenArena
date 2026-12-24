import { act, byId, el, follow, nowLine } from './shared.js';

const LABEL = 30;
const GAP = 8;
let drawn = '';
let tiles = [];

document.addEventListener('click', async (e) => {
  const button = e.target.closest('button[data-action]');
  if (button) byId('now').textContent = (await act(button.dataset.action)) || byId('now').textContent;
});

/** The number of columns that gives the tiles the most room. The first tile takes four places. */
function fit() {
  const main = byId('tiles');
  const { clientWidth: w, clientHeight: h } = main;
  const places = tiles.reduce((n, t) => n + (t.big ? 4 : 1), 0);
  let best = { area: 0, columns: 2, rows: 2 };
  for (let columns = 2; columns <= places; columns += 1) {
    const rows = Math.max(2, Math.ceil(places / columns));
    const cw = (w - GAP * (columns + 1)) / columns;
    const ch = (h - GAP * (rows + 1)) / rows - LABEL;
    const shown = Math.min(cw, (ch * 16) / 9);
    if (shown > best.area) best = { area: shown, columns, rows };
  }
  main.style.gridTemplateColumns = `repeat(${best.columns}, minmax(0, 1fr))`;
  main.style.gridTemplateRows = `repeat(${best.rows}, minmax(0, 1fr))`;
  for (const t of tiles) {
    const box = t.box.getBoundingClientRect();
    const [fw, fh] = t.size;
    const scale = Math.min(box.width / fw, box.height / fh);
    Object.assign(t.frame.style, { width: `${fw}px`, height: `${fh}px`, transform: `translate(${(box.width - fw * scale) / 2}px, ${(box.height - fh * scale) / 2}px) scale(${scale})` });
  }
}

/** Only new screens are added, so the open ones never load again. */
function draw(screens) {
  const key = screens.map((s) => s.url).join();
  if (key === drawn) return;
  drawn = key;
  for (const s of screens) {
    if (tiles.some((t) => t.url === s.url)) continue;
    const frame = el('iframe', { src: s.url, title: s.label });
    const box = el('div', { className: 'box' }, frame);
    byId('tiles').append(el('section', { className: s.big ? 'big' : '' }, el('h2', {}, el('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.label)), box));
    tiles.push({ url: s.url, big: s.big, size: s.size, box, frame });
  }
  fit();
}

addEventListener('resize', fit);
follow((s) => {
  byId('name').textContent = s.name.replace(/^SIMULATION /, '');
  byId('now').textContent = `${s.pace.paused && !s.live ? 'PAUSED. ' : ''}${nowLine(s)}`;
  // The tablets need their stations, so the wall fills once the crew is signed in.
  if (s.steps.find((x) => x.id === 'crew')?.status === 'done' || s.finished) draw(s.screens.filter((x) => x.wall !== false));
});
