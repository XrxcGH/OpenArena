/** The Matches page by itself, for matches-fit.test.ts: the real page and styles, with the state and the core's replies the test puts on `window`. */
import { createRoot } from 'react-dom/client';
import '@brand/fonts.css';
import '@brand/tokens.css';
import '../../src/styles/kit.css';
import '../../src/styles/app.css';
import { DeskContext, type DeskContextValue } from '../../src/desk.js';
import { MatchesPage } from '../../src/pages/Matches.js';

const { state, desk, replies } = (window as unknown as { given: { state: Parameters<typeof MatchesPage>[0]['state']; desk: DeskContextValue['desk']; replies: Record<string, unknown> } }).given;
window.fetch = async (path) => new Response(JSON.stringify(replies[String(path).split('?')[0]!] ?? { ok: true }));

createRoot(document.getElementById('root')!).render(
  <DeskContext.Provider value={{ desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false }}>
    <div className="nav" />
    <div className="page-wrap">
      <main className="page">
        <MatchesPage state={state} />
      </main>
    </div>
  </DeskContext.Provider>,
);
