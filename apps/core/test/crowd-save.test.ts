/** A press that ends a mark is saved behind the change that is being saved, on what that one left. */

import { expect, it } from 'vitest';
import { crowdRoutes } from '../src/desk/crowdRoutes.js';
import type { DeskKit } from '../src/desk/kit.js';
import { Line } from '../src/folder.js';

it('SHOW MATCH in a ceremony never writes an event setting back', async () => {
  const routes = new Map<string, (ctx: any) => unknown>();
  const events = { event: { name: 'Before' } as any, saveEvent: async (next: any) => ((events.event = next), []) };
  const crowd = { showMatch: () => ({ ok: true, save: true }), base: () => ({}), view: () => ({}) };
  const kit = { deps: { crowd, events }, on: (method: string, path: string, run: (ctx: any) => unknown) => routes.set(`${method} ${path}`, run), needDesk: () => true, noEventOpen: () => false, configChanged: () => undefined, setupChanged: () => undefined };
  const line = new Line();
  crowdRoutes(kit as unknown as DeskKit, line);
  let saved = () => {};
  void line.add(() => new Promise<void>((done) => (saved = done)).then(() => void (events.event = { name: 'After' })));
  const res = { writeHead: () => res, setHeader: () => res, end: () => res };
  await routes.get('POST /api/crowd/match')!({ body: {}, res, session: null });
  await new Promise((done) => setTimeout(done, 20));
  expect(events.event).toEqual({ name: 'Before' });
  saved();
  await line.empty();
  expect(events.event).toEqual({ name: 'After', crowd: {} });
});
