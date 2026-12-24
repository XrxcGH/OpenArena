/** The Matches page by itself, or the Crew page, for matches-fit.test.ts: the real page and styles, with the state and the core's replies the test puts on `window`. */
import { createRoot } from 'react-dom/client';
import '@brand/fonts.css';
import '@brand/tokens.css';
import '../../src/styles/kit.css';
import '../../src/styles/app.css';
import { DeskContext, type DeskContextValue } from '../../src/desk.js';
import { CrewPage } from '../../src/pages/Crew.js';
import { MatchesPage } from '../../src/pages/Matches.js';

const { state, desk, replies, crewPage } = (window as unknown as { given: { state: Parameters<typeof MatchesPage>[0]['state']; desk: DeskContextValue['desk']; replies: Record<string, unknown>; crewPage?: boolean } }).given;
const Page = crewPage ? CrewPage : MatchesPage;
/** What the page sent. */
const posts: Array<{ path: string; body: unknown }> = ((window as unknown as { posts: unknown }).posts = []);
window.fetch = async (path, init) => {
  if (init?.method === 'POST') posts.push({ path: String(path), body: JSON.parse(String(init.body ?? '{}')) });
  return new Response(JSON.stringify(replies[String(path).split('?')[0]!] ?? { ok: true }));
};

const root = createRoot(document.getElementById('root')!);
/** Draws the page for a newer state, as the poll does. The test calls it too. */
const show = (now: typeof state) => root.render(
  <DeskContext.Provider value={{ desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false }}>
    <div className="nav" />
    <div className="page-wrap">
      <main className="page">
        <Page state={now} />
      </main>
    </div>
  </DeskContext.Provider>,
);
(window as unknown as { show: typeof show }).show = show;
show(state);
