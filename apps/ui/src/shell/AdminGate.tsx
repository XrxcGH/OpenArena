import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { says } from '@openarena/domain';
import { post, useDesk } from '../desk.js';
import { answerSignInAsk, hostSignInAsk, signInAskStore, type AskRole } from '../lib/signInAsk.js';
import { useStore } from '../lib/store.js';
import { DialogStopAll } from './FieldKeys.js';
import { Modal, Problems } from './Modal.js';
import { Card } from './pageKit.js';

/** The one field for the admin code. The code goes only in a POST body. */
function AdminCodeForm({ role, onSignedIn }: { role: AskRole; onSignedIn?: () => void }) {
  const { refresh } = useDesk();
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true);
    const r = await post('/api/session', { role, code });
    setBusy(false);
    setCode('');
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    await refresh();
    onSignedIn?.();
  };
  return (
    <>
      {problem ? <Problems items={[problem]} /> : null}
      <form
        className="row admin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void signIn();
        }}
      >
        <input className="input" type="password" autoComplete="current-password" aria-label="Admin code" value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="submit" className="btn primary" disabled={busy || code.length === 0}>
          Sign in
        </button>
      </form>
    </>
  );
}

/**
 * Whether this computer is the admin now, and whether its admin controls show.
 * Once shown they stay for as long as the page is open, so a session that ends
 * never takes away what was typed. The core still refuses every change.
 */
export function useAdmin(): { admin: boolean; shown: boolean } {
  const { desk } = useDesk();
  const admin = desk.session?.role === 'admin';
  const [opened, setOpened] = useState(admin);
  if (admin && !opened) setOpened(true);
  return { admin, shown: admin || opened };
}

/**
 * Setup pages change event settings, so they need an admin session. When this
 * computer has none, the card shows the sign-in form in place of its controls,
 * under the card's own title, or above them when the session ended while the
 * page was open. A gate that guards a whole page (`standalone`) is its own
 * "Admin sign-in" card.
 */
export function AdminGate({ children, what, standalone }: { children: ReactNode; what: string; standalone?: boolean }) {
  const { admin, shown } = useAdmin();
  const form = admin ? null : (
    <>
      <p role={shown ? 'status' : undefined}>{shown ? says('access.signInEnded') : `Sign in with the admin code to ${what}. Sessions end at midnight, or after 16 hours if that is sooner.`}</p>
      <AdminCodeForm role="admin" />
    </>
  );
  return (
    <>
      {form && standalone ? <Card title="Admin sign-in">{form}</Card> : form}
      {shown ? children : null}
    </>
  );
}

/** The sign-in for an action the core refused. After it, the action goes on by itself. */
export function SignInDialog({ role }: { role: AskRole }) {
  const cancel = useCallback(() => answerSignInAsk(role, false), [role]);
  return (
    <Modal
      title={role === 'admin' ? 'Admin sign-in' : 'Desk sign-in'}
      onClose={cancel}
      actions={
        <>
          <DialogStopAll />
          <span className="spacer" />
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
        </>
      }
    >
      <p>{says('access.signInToGoOn')}</p>
      <AdminCodeForm role={role} onSignedIn={() => answerSignInAsk(role, true)} />
    </Modal>
  );
}

/** Sits once in the shell and draws the sign-in dialog when an action needs it (lib/signInAsk.ts). */
export function SignInAsk() {
  const role = useStore(signInAskStore);
  useEffect(() => hostSignInAsk(), []);
  return role ? <SignInDialog key={role} role={role} /> : null;
}

/** A page title row in the kit's style. */
export function PageHeader({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="page-header">
      <h1>{title}</h1>
      {sub ? <div className="page-sub">{sub}</div> : null}
      {children ? <div className="toolbar">{children}</div> : null}
    </div>
  );
}
