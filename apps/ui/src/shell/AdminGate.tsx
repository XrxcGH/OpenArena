import { useState, type ReactNode } from 'react';
import { post, useDesk } from '../desk.js';
import { Problems } from './Modal.js';

/**
 * Setup pages change event settings, so they need an admin session. When this
 * computer has none (sessions end at local midnight), the page shows a sign-in
 * panel instead of its controls. The code goes only in a POST body.
 */
export function AdminGate({ children, what }: { children: ReactNode; what: string }) {
  const { desk, refresh } = useDesk();
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (desk.session?.role === 'admin') return <>{children}</>;
  const signIn = async () => {
    setBusy(true);
    const r = await post('/api/session', { role: 'admin', code });
    setBusy(false);
    setCode('');
    if (!r.ok) return setProblem(r.says);
    setProblem(null);
    await refresh();
  };
  return (
    <div className="panel" style={{ maxWidth: 520 }}>
      <div className="panel-head">Admin sign-in</div>
      <p>Sign in with the admin code to {what}. Sessions end at midnight.</p>
      {problem ? <Problems items={[problem]} /> : null}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void signIn();
        }}
      >
        <input className="input" type="password" autoComplete="current-password" aria-label="Admin code" value={code} onChange={(e) => setCode(e.target.value)} style={{ flex: 1 }} />
        <button type="submit" className="btn primary" disabled={busy || code.length === 0}>
          Sign in
        </button>
      </form>
    </div>
  );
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
