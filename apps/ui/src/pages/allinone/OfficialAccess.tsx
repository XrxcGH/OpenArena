/**
 * The Official sign-in on the core computer, in place, where an Official-only
 * action is refused. The code goes once in a POST body to /api/session; the
 * core adds the Official role to this computer's session cookie, so the code
 * never stays in this page.
 *
 * Never used for Stop All, Emergency, Disable, or a team STOP: those are
 * never gated, confirmed, signed in, or delayed.
 */

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { post, useDesk } from '../../desk.js';
import './allinone.css';

/** Whether this computer holds the Official role now, and whether an Official code exists to sign in with. */
export function useOfficial(): { has: boolean; codeSet: boolean; expiresAt: string | null } {
  const { desk } = useDesk();
  // /api/desk sends the session's roles beside its first role; tests pass an empty DeskInfo.
  const session = desk?.session as { roles?: readonly string[]; expiresAt?: string } | null | undefined;
  return {
    has: session?.roles?.includes('official') ?? false,
    codeSet: desk?.roles?.find((r) => r.role === 'official')?.codeSet ?? true,
    expiresAt: session?.expiresAt ?? null,
  };
}

/** The inline Official sign-in: the code, then the action it was asked for. */
export function OfficialSignIn({ verb, onSignedIn, onCancel }: { verb: string; onSignedIn: () => unknown; onCancel?: () => void }) {
  const { refresh, go } = useDesk();
  const official = useOfficial();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  const cancel = onCancel ? (
    <button type="button" className="btn" onClick={onCancel}>
      Cancel
    </button>
  ) : null;

  if (!official.codeSet) {
    return (
      <div className="aio-official" role="group" aria-label="Official sign-in">
        <p className="aio-muted">No Official code is set yet. An admin sets it on Roles and access, on this computer.</p>
        <button type="button" className="btn" onClick={() => go('roles')}>
          Go to Roles and access
        </button>
        {cancel}
      </div>
    );
  }

  const submit = async () => {
    if (!code || busy) return;
    setBusy(true);
    const r = await post('/api/session', { role: 'official', code });
    setCode('');
    if (!r.ok) {
      setError(r.says);
      setBusy(false);
      return;
    }
    setError(null);
    await refresh();
    setBusy(false);
    await onSignedIn();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div className="aio-official" role="group" aria-label="Official sign-in">
      <span className="aio-official-role">Role: Official</span>
      <label className="aio-field" htmlFor={inputId}>
        <span>Official code (needed to abort a match or correct a score)</span>
        <input
          id={inputId}
          className="input"
          type="password"
          autoComplete="off"
          autoFocus
          aria-label="Official code (needed to abort a match or correct a score)"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={onKey}
        />
      </label>
      <button type="button" className="btn primary" disabled={busy || !code} onClick={() => void submit()}>
        {`Sign in and ${verb}`}
      </button>
      {cancel}
      {error ? (
        <p className="aio-sign-in-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="aio-muted">The Official stays signed in on this computer until midnight. Sign out Official when you step away.</p>
    </div>
  );
}

/**
 * A button for an Official-only action. When this computer needs the Official
 * code first, it says "(Official)" and opens the sign-in under the row; after
 * the sign-in the action runs at once.
 */
export function OfficialButton({
  label,
  verb,
  needsOfficial,
  busy,
  className = 'btn',
  title,
  icon,
  onRun,
}: {
  label: string;
  /** An icon before the label, from the desk's set. Decoration only: the label carries the meaning. */
  icon?: ReactNode;
  verb: string;
  needsOfficial: boolean;
  busy?: boolean;
  className?: string;
  title?: string;
  onRun: () => unknown;
}) {
  const [open, setOpen] = useState(false);
  const slotId = useId();
  // Focus goes back to the action's button when the sign-in closes, never to the page body.
  const trigger = useRef<HTMLButtonElement>(null);
  if (!needsOfficial) {
    return (
      <button ref={trigger} type="button" className={className} disabled={busy} title={title} onClick={() => void onRun()}>
        {icon}
        {label}
      </button>
    );
  }
  return (
    <>
      <button ref={trigger} type="button" className={className} disabled={busy} title={title} aria-expanded={open} aria-controls={slotId} onClick={() => setOpen((o) => !o)}>
        {icon}
        {`${label} (Official)`}
      </button>
      {open ? (
        <div id={slotId} className="aio-official-slot">
          <OfficialSignIn
            verb={verb}
            onSignedIn={() => {
              setOpen(false);
              setTimeout(() => trigger.current?.focus(), 0);
              return onRun();
            }}
            onCancel={() => {
              setOpen(false);
              trigger.current?.focus();
            }}
          />
        </div>
      ) : null}
    </>
  );
}

/** Shown while this computer holds the Official role, with the way to drop it. */
export function OfficialStatus() {
  const { refresh, toast } = useDesk();
  const official = useOfficial();
  const [busy, setBusy] = useState(false);
  if (!official.has) return null;
  const until = official.expiresAt ? new Date(official.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
  const signOut = async () => {
    setBusy(true);
    const r = await post('/api/session/end', { role: 'official' });
    setBusy(false);
    if (r.ok) toast(typeof r.says === 'string' ? r.says : 'Signed out as Official.', 'ok');
    else toast(r.says, 'err');
    await refresh();
  };
  return (
    <span className="aio-official-status">
      <span>{until ? `Signed in as Official on this computer until ${until}.` : 'Signed in as Official on this computer.'}</span>
      <button type="button" className="btn" disabled={busy} onClick={() => void signOut()}>
        Sign out Official
      </button>
    </span>
  );
}
