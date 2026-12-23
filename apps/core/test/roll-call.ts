import { rollCallView, type OpenArenaState } from '@openarena/domain';
import type { Device } from './device.js';

/** Alliance selection starts only after roll call: marks every team that has not answered as HERE. */
export async function everyoneHere(desk: Device, state: () => OpenArenaState): Promise<void> {
  for (const team of rollCallView(state()).missing) {
    const r = await desk.post('/api/playoffs/roll-call', { team, state: 'here' });
    if (r.status !== 200) throw new Error(`${team}: ${JSON.stringify(r.body)}`);
  }
}
