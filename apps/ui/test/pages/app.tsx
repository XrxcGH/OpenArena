/** The whole desk for desk-app.test.ts: the real window and styles, with the core's replies the test puts on `window`. */
import { createRoot } from 'react-dom/client';
import '@brand/fonts.css';
import '@brand/tokens.css';
import '../../src/styles/kit.css';
import '../../src/styles/titlebar.css';
import '../../src/styles/app.css';
import { App } from '../../src/App.js';

type Given = { state: unknown; desk: unknown; replies: Record<string, unknown>; hang?: boolean; /** One path the core never answers. */ deaf?: string; /** How far the core's clock is ahead of this computer's, in ms. */ ahead?: number };
const w = window as unknown as { given: Given; posts: Array<{ path: string; body: unknown }>; asked: number; /** What the core changes with a post it answers. */ after?: Record<string, () => void> };
w.posts = [];
/** Questions the core has not answered. */
w.asked = 0;
window.fetch = async (to, init) => {
  const path = String(to).split('?')[0]!;
  if (init?.method === 'POST') w.posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) });
  if (w.given.hang || w.given.deaf === path) {
    w.asked += 1;
    return new Promise((_, fail) => init?.signal?.addEventListener('abort', () => ((w.asked -= 1), fail(new Error('aborted')))));
  }
  if (init?.method === 'POST') w.after?.[path]?.();
  const now = Date.now() + (w.given.ahead ?? 0);
  const replies: Record<string, unknown> = { '/api/time': { now }, '/api/state': w.given.state, '/api/desk': w.given.desk, ...w.given.replies };
  return new Response(JSON.stringify(replies[path] ?? { ok: true }), { headers: { date: new Date(now).toUTCString() } });
};
createRoot(document.getElementById('root')!).render(<App />);
