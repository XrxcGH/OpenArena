import { stopAll } from '../pages/robotApi.js';
import { notify } from './toast.js';

/** One press of the stop button: each refusal shows as its own error, else one line says what happened (`done` for the number of matches it stopped, or the core's own). */
export function pressStopAll(done?: (stopped: number | null) => string): void {
  void stopAll().then((r) => {
    if (r.refused.length > 0) for (const why of r.refused) notify(why, 'err');
    else notify(done?.(r.stopped ?? null) ?? r.says, 'info');
  });
}
