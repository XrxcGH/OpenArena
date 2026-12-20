// @ts-check
/**
 * Match timer screen with sound cues. The clock and every cue come from the
 * season pack's periods and sounds; nothing about a game is written here.
 * Add ?field=2 for another field. Browsers play sound only after a tap.
 */
import { SAYS, connect, restartOnError, showEmergency, showStandby } from '../shared/client.js';
import { cuesBetween, formatClock, readClock } from '../shared/clock.js';

restartOnError();

const fieldId = new URLSearchParams(location.search).get('field');
const standby = /** @type {HTMLElement} */ (document.getElementById('standby'));
const timer = /** @type {HTMLElement} */ (document.getElementById('timer'));
const emergency = /** @type {HTMLElement} */ (document.getElementById('emergency'));
const keyEl = /** @type {HTMLElement} */ (document.getElementById('match-key'));
const clockEl = /** @type {HTMLElement} */ (document.getElementById('clock'));
const periodEl = /** @type {HTMLElement} */ (document.getElementById('period'));
const subEl = /** @type {HTMLElement} */ (document.getElementById('sub'));
const soundBtn = /** @type {HTMLButtonElement} */ (document.getElementById('sound'));

/** @type {import('../shared/clock.js').ClockPack | null} */
let pack = null;
/** @type {any} */
let state = null;
/** Server time minus this device's time, in ms. */
let offsetMs = 0;
/** Local start time for a start seen live, by match key. */
const liveStart = new Map();
/** @type {number | null} */
let lastSec = null;
/** @type {string | null} */
let lastKey = null;
/** @type {AudioContext | null} */
let audio = null;

async function loadPack() {
  try {
    const res = await fetch('/api/pack', { cache: 'no-store' });
    const date = res.headers.get('date');
    if (date) offsetMs = Date.parse(date) - Date.now();
    const body = await res.json();
    pack = body.pack ?? null;
  } catch {
    pack = null;
  }
}

/**
 * A short tone pattern. Start and end are distinct; everything else is a double beep.
 * @param {'start' | 'end' | 'abort' | 'cue'} kind
 */
function tone(kind) {
  if (!audio) return;
  const patterns = {
    start: [[880, 0, 0.6]],
    end: [[440, 0, 1.2]],
    abort: [[330, 0, 0.2], [330, 0.3, 0.2], [330, 0.6, 0.2]],
    cue: [[660, 0, 0.18], [660, 0.25, 0.18]],
  };
  const t0 = audio.currentTime + 0.02;
  for (const [freq, at, dur] of patterns[kind]) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'square';
    osc.frequency.value = Number(freq);
    gain.gain.setValueAtTime(0.0001, t0 + Number(at));
    gain.gain.exponentialRampToValueAtTime(0.3, t0 + Number(at) + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + Number(at) + Number(dur));
    osc.connect(gain).connect(audio.destination);
    osc.start(t0 + Number(at));
    osc.stop(t0 + Number(at) + Number(dur) + 0.05);
  }
}

soundBtn.addEventListener('click', () => {
  if (audio) {
    void audio.close();
    audio = null;
    soundBtn.textContent = 'Turn on sound';
    return;
  }
  audio = new AudioContext();
  soundBtn.textContent = 'Sound is on. Tap to turn off.';
  tone('cue');
});

function currentMatch() {
  if (!state) return null;
  const onField = state.matches.onField ?? {};
  const key = fieldId ? onField[fieldId] : Object.values(onField).find(Boolean);
  return key ? (state.matches.byKey[key] ?? null) : null;
}

function frame() {
  requestAnimationFrame(frame);
  showEmergency(emergency, state?.alerts?.emergency ?? null);
  const m = currentMatch();
  if (!state || !pack) return;
  if (!m) {
    timer.classList.add('fs-hidden');
    showStandby(standby, SAYS.noMatch);
    lastSec = null;
    return;
  }
  standby.classList.add('fs-hidden');
  timer.classList.remove('fs-hidden');
  const key = m.match.matchKey;
  keyEl.textContent = `Match ${key}`;
  if (key !== lastKey) {
    lastKey = key;
    lastSec = null;
  }
  if (m.state !== 'running' || !m.startedAt) {
    const length = pack.clockAxis.direction === 'down' ? pack.clockAxis.playSeconds : 0;
    clockEl.textContent = m.state === 'loaded' || m.state === 'scheduled' ? formatClock(length) : '0:00';
    periodEl.textContent = m.state === 'loaded' ? 'Ready' : m.state === 'aborted' ? 'Match stopped' : 'Match over';
    subEl.textContent = '';
    lastSec = null;
    return;
  }
  const start = liveStart.get(key) ?? Date.parse(m.startedAt) - offsetMs;
  const reading = readClock(pack, Date.now() - start);
  clockEl.textContent = formatClock(reading.displaySec);
  periodEl.textContent = reading.period?.label ?? '';
  subEl.textContent = reading.held ? formatClock(reading.periodRemainingSec) : '';
  // Cues play only as their moment passes here, never in a burst on reload.
  if (lastSec !== null && reading.elapsedSec - lastSec < 2) {
    const cues = cuesBetween(pack, lastSec, reading.elapsedSec);
    const end = pack.periods.reduce((x, p) => Math.max(x, p.endSec), 0);
    for (const c of cues) tone(c.atSec === 0 ? 'start' : c.atSec === end ? 'end' : 'cue');
  }
  lastSec = reading.elapsedSec;
}

connect({
  onState: (s) => {
    const packId = s.event?.seasonPackId ?? null;
    const changed = packId !== (state?.event?.seasonPackId ?? null);
    state = s;
    if (changed || !pack) void loadPack();
  },
  onEvent: (ev) => {
    const key = /** @type {string | undefined} */ (ev.data.matchKey);
    if (ev.type === 'match.started' && key) {
      liveStart.set(key, Date.now());
      // The start cue at 0 s plays from the frame loop; mark the clock as already at the start.
      lastSec = -0.001;
      lastKey = key;
    }
    if (ev.type === 'match.aborted') tone('abort');
  },
  onStatus: (st) => {
    if (st === 'reconnecting' && !state) showStandby(standby, SAYS.reconnecting);
  },
});
requestAnimationFrame(frame);
