import { createServer } from 'node:net';
import { RESERVED_PORTS } from '@openarena/domain';

/** The next free port after `from` that is not one of the ports systems at events use. */
export async function nextFreePort(from: number, host: string, tries = 50): Promise<number | null> {
  for (let p = from + 1; p < from + 1 + tries && p <= 65535; p += 1) {
    if (RESERVED_PORTS.includes(p)) continue;
    const free = await new Promise<boolean>((resolve) => {
      const s = createServer();
      s.once('error', () => resolve(false));
      s.listen(p, host, () => s.close(() => resolve(true)));
    });
    if (free) return p;
  }
  return null;
}
