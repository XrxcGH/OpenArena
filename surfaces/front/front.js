// @ts-check
import { SAYS, connect, restartOnError } from '../shared/client.js';

restartOnError();
const status = /** @type {HTMLElement} */ (document.getElementById('status'));

connect({
  onState: (state) => {
    status.textContent = state.meta.eventKey ? `Event: ${state.meta.eventKey}` : 'No event is set up on this computer yet.';
  },
  onStatus: (s) => {
    if (s === 'reconnecting') status.textContent = SAYS.reconnecting.what;
  },
});
