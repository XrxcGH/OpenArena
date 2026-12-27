/**
 * What a second desk shows while the core does not let it in: not signed in, signed out by the main desk, or turned
 * off. The page behind it stays as it was, so nothing typed is lost. Stop All and Emergency stand on the bar above it
 * for as long as the core still takes them.
 */

import { useState } from 'react';
import { message } from '@openarena/domain';
import { post } from '../desk.js';
import { answerSignInAsk } from '../lib/signInAsk.js';
import { readLS, writeLS } from '../lib/store.js';
import { Problems } from './Modal.js';

const NAME_KEY = 'openarena.secondDeskName';

export function SecondDoor({ why, mayStop, kept }: { why: 'signIn' | 'off'; mayStop: boolean; kept: boolean }) {
  const [name, setName] = useState(() => readLS(NAME_KEY) ?? '');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = message(why === 'off' ? 'second.off' : 'second.signIn');
  const signIn = async () => {
    setBusy(true);
    const r = await post('/api/session', { role: 'desk', code, secondDesk: true, name });
    setBusy(false);
    setCode('');
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    writeLS(NAME_KEY, name);
    // The state poll opens the page. What waited for a desk sign-in goes on.
    answerSignInAsk('desk', true);
  };
  return (
    <div className="standby" role="status">
      <h1>{why === 'off' ? text.what : 'Second desk'}</h1>
      <p>{why === 'off' ? text.todo : `${text.what} ${text.todo}`}</p>
      <p>{mayStop ? 'Stop All and Emergency still go through.' : 'This page cannot stop a robot now. If one must stop, stop it by hand.'}</p>
      {kept ? <p>What you typed is still here.</p> : null}
      {why === 'off' ? null : (
        <form
          className="second-door"
          onSubmit={(e) => {
            e.preventDefault();
            void signIn();
          }}
        >
          {problem ? <Problems items={[problem]} /> : null}
          <div className="field-row">
            <label htmlFor="second-name">Name of this desk</label>
            <input id="second-name" className="input" maxLength={30} placeholder="Second desk" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field-row">
            <label htmlFor="second-code">Admin code</label>
            <input id="second-code" className="input" type="password" autoComplete="current-password" value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <button type="submit" className="btn primary" disabled={busy || code.length === 0}>
            Sign in
          </button>
        </form>
      )}
    </div>
  );
}
