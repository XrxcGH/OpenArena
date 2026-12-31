/** One-off: every page of the desk, at two sizes, from its top to its foot. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import { PROGRAMS, crowdStand, wait } from './crowd-stand.js';

const stand = crowdStand();
it('takes pictures', { timeout: 600_000 }, async () => {
  await stand.open({ name: 'pages', program: PROGRAMS[0]!, startsInMin: 60 });
  await stand.openDesk();
  await wait(1500);
  const { desk } = stand;
  const dir = process.env.PAGE_SHOTS!;
  mkdirSync(dir, { recursive: true });
  const names = await desk.run<string[]>(`[...document.querySelectorAll('.nav-item')].map((e) => e.textContent.trim())`);
  for (const size of [{ width: 1366, height: 768 }, { width: 1024, height: 768 }]) {
    await desk.resize(size);
    for (const [i, name] of names.entries()) {
      await desk.run(`document.querySelectorAll('.nav-item')[${i}].click()`);
      await wait(1200);
      for (let part = 0; part < 4; part += 1) {
        const more = await desk.run<boolean>(`(() => { const m = document.querySelector('main'); m.scrollTop = ${part} * (m.clientHeight - 60); return m.scrollTop + m.clientHeight < m.scrollHeight - 4; })()`);
        await wait(250);
        writeFileSync(join(dir, `${size.width}-${name.replace(/\W+/g, '-')}-${part + 1}.png`), await desk.screenshot());
        if (!more) break;
      }
    }
  }
});
