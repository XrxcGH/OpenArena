/** One-off: every page of the desk and its parts, at two sizes, from top to foot. Two fields, both programs. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { PROGRAMS, crowdStand, wait } from './crowd-stand.js';

const TABS = '.evs-tabs button, .day-tabs button, .ps-tabs button, [role=tab]';
describe.each(PROGRAMS.map((p) => [p[0], p] as const))('%s', (id, program) => {
  const stand = crowdStand();
  it('takes pictures', { timeout: 900_000 }, async () => {
    await stand.open({ name: `pages-${id}`, program, fields: 2, startsInMin: 60 });
    await stand.openDesk();
    await wait(1500);
    const { desk } = stand;
    const dir = process.env.LAYOUT_SHOTS!;
    mkdirSync(dir, { recursive: true });
    const names = await desk.run<string[]>(`[...document.querySelectorAll('.nav-item')].map((e) => e.textContent.trim())`);
    for (const size of [{ width: 1366, height: 768 }, { width: 1024, height: 768 }]) {
      await desk.resize(size);
      for (const [i, name] of names.entries()) {
        await desk.run(`void document.querySelectorAll('.nav-item')[${i}].click()`);
        await wait(1200);
        const tabs = await desk.run<number>(`document.querySelector('main').querySelectorAll('${TABS}').length`);
        for (let tab = 0; tab < Math.max(1, tabs); tab += 1) {
          if (tab > 0) await desk.run(`void document.querySelector('main').querySelectorAll('${TABS}')[${tab}]?.click()`), await wait(700);
          for (let part = 0; part < 4; part += 1) {
            const more = await desk.run<boolean>(`(() => { const m = document.querySelector('main'); m.scrollTop = ${part} * (m.clientHeight - 60); return m.scrollTop + m.clientHeight < m.scrollHeight - 4; })()`);
            await wait(200);
            writeFileSync(join(dir, `page-${id}-${size.width}-${name.replace(/\W+/g, '-')}-${tab}-${part + 1}.png`), await desk.screenshot());
            if (!more) break;
          }
        }
      }
    }
  });
});
