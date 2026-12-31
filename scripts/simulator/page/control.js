import { act, byId, clock, el, follow, nowLine, timeAt } from './shared.js';

const STATUS = { done: 'DONE', now: 'NOW', later: '', missing: 'NOT BUILT YET', todo: 'NOT SHOWN YET' };
let drawnDay = '';
let drawnScreens = '';
let drawnLines = '';
let shownPart = '';

document.addEventListener('click', async (e) => {
  const button = e.target.closest('button[data-action]');
  if (!button) return;
  const { action, value } = button.dataset;
  byId('said').textContent = await act(action, action === 'speed' ? Number(value) : value);
});

function drawDay(s) {
  const at = s.parts.findIndex((p) => p.id === s.part);
  const key = JSON.stringify([s.part, s.finished, s.pace.jumpTo, s.steps.map((x) => x.status), s.incidents.map((x) => x.done)]);
  if (key === drawnDay) return;
  drawnDay = key;
  byId('day').replaceChildren(
    ...s.parts.map((p, i) => {
      const head = el('div', { className: 'part' }, el('b', {}, p.title));
      if (s.pace.jumpTo === p.id) head.append(el('span', { className: 'tag' }, 'GOING THERE'));
      else if (i > at && !s.finished) {
        const go = el('button', { type: 'button' }, 'Jump here');
        Object.assign(go.dataset, { action: 'jump', value: p.id });
        go.setAttribute('aria-label', `Jump to ${p.title}`);
        head.append(go);
      }
      const rows = s.steps.filter((x) => x.part === p.id).map((x) => el('li', { className: x.status }, el('span', {}, x.title), el('span', { className: 'tag' }, STATUS[x.status])));
      const extra = p.id === 'morning' ? s.incidents.map((x) => el('li', { className: `extra ${x.done ? 'done' : 'later'}` }, el('span', {}, `Match ${x.nth}: ${x.title}`), el('span', { className: 'tag' }, x.done ? 'DONE' : ''))) : [];
      return el('li', { className: i === at && !s.finished ? 'here' : '' }, head, el('ul', {}, ...rows, ...extra));
    }),
  );
  if (s.part !== shownPart) byId('day').children[at]?.scrollIntoView({ block: 'nearest' });
  shownPart = s.part;
}

function drawScreens(s) {
  const key = s.screens.map((x) => x.url).join();
  if (key === drawnScreens) return;
  drawnScreens = key;
  byId('screens').replaceChildren(...s.screens.map((x) => el('li', {}, el('a', { href: x.url, target: '_blank', rel: 'noopener' }, x.label))));
}

function drawLines(s) {
  const key = `${s.lines.length}:${s.lines.at(-1)?.at}:${s.lines.at(-1)?.text}`;
  if (key === drawnLines) return;
  drawnLines = key;
  byId('lines').replaceChildren(
    ...[...s.lines].reverse().map((l) => el('li', { className: l.who === 'ERROR' ? 'error' : '' }, el('time', {}, timeAt(l.at, s.timeZone, 8)), el('b', {}, l.who), el('span', {}, l.text))),
  );
}

follow((s) => {
  byId('name').textContent = s.name.replace(/^SIMULATION /, '');
  byId('part').textContent = s.finished ? 'The day is over' : (s.parts.find((p) => p.id === s.part)?.title ?? 'Starting');
  byId('step').textContent = s.step?.title ?? '';
  const left = s.pace.waiting?.secondsLeft;
  byId('wait').textContent = s.finished ? '' : `${s.pace.paused && !s.live ? 'PAUSED. ' : ''}${s.live ? '' : nowLine(s)}${left ? `, ${clock(left)} left` : ''}`;
  byId('live').hidden = !s.live;
  if (s.live) {
    byId('live-title').textContent = `${s.live.title}${s.live.hurried ? ', cut short' : ''}`;
    byId('live-clock').textContent = clock(s.live.second);
    byId('live-bar').value = s.live.second / s.live.length;
  }
  for (const b of document.querySelectorAll('[data-action="speed"]')) b.setAttribute('aria-pressed', String(Number(b.dataset.value) === s.pace.speed));
  const pause = byId('pause');
  pause.dataset.action = s.pace.paused ? 'go' : 'pause';
  pause.textContent = s.pace.paused ? 'Go on' : 'Pause';
  pause.setAttribute('aria-pressed', String(s.pace.paused));
  const facts = [
    ['Event clock', timeAt(s.pace.eventTime, s.timeZone, 5)],
    ['Matches played', s.counts.matches],
    ['Stops', s.counts.stops],
    ['Replays', s.counts.replays],
    ['Fun matches', s.counts.fun],
    ['Errors', s.errorCount],
    ['Seed', s.seed],
    ...(s.champion ? [['Champion', `Alliance ${s.champion.alliance}: ${s.champion.teams.join(', ')}`]] : []),
  ];
  byId('facts').replaceChildren(...facts.map(([k, v]) => el('div', { className: k === 'Errors' && v > 0 ? 'error' : '' }, el('dt', {}, k), el('dd', {}, String(v)))));
  drawDay(s);
  drawScreens(s);
  drawLines(s);
});
