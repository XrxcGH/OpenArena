// @ts-check
/**
 * Display shell. Shows the match on the field with team numbers only, the
 * emergency banner, and a says-why line whenever there is nothing to show.
 * The display lane builds the full surface on this shell.
 */
import { SAYS, connect, restartOnError, showEmergency, showStandby } from '../shared/client.js';

restartOnError();
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const fieldId = new URLSearchParams(location.search).get('field');

/** @param {any} state */
function render(state) {
  showEmergency($('emergency'), state.alerts.emergency);
  const onField = /** @type {Record<string, string | null>} */ (state.matches.onField);
  const key = fieldId ? onField[fieldId] : Object.values(onField).find(Boolean);
  const record = key ? state.matches.byKey[key] : null;
  if (!record) {
    $('match').classList.add('fs-hidden');
    showStandby($('standby'), SAYS.noMatch);
    return;
  }
  $('standby').classList.add('fs-hidden');
  $('match').classList.remove('fs-hidden');
  $('match-key').textContent = record.match.matchKey;
  const sides = $('sides');
  sides.replaceChildren();
  for (const side of record.match.sides) {
    const box = document.createElement('div');
    box.className = `side ${side.id}`;
    for (const team of side.teams) {
      const t = document.createElement('span');
      t.className = 'team';
      t.textContent = team;
      box.append(t);
    }
    sides.append(box);
  }
}

connect({
  onState: render,
  onStatus: (s) => {
    if (s === 'connecting') showStandby($('standby'), SAYS.connecting);
  },
});
