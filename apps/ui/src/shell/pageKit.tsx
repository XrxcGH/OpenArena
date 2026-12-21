/**
 * Shared page pieces: a card with an Iris Deep head (Card), a card header with
 * an icon tile (CardHead), an empty state (EmptyState), a table box (TableBox),
 * a callout with an icon (Callout), an address and a path that break or cut in
 * the right place (UrlText, PathText), an on and off switch that always says On
 * or Off (Switch), and a segmented choice (Segmented).
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork brand.
 */

import type { ReactNode } from 'react';
import { Icon } from './icons.js';
import '../styles/pageKit.css';

/** The one section pattern on every page: a card with an Iris Deep head (its title is the section's h2), optional head actions, and a padded body. */
export function Card({ title, actions, className, children }: { title: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`card${className ? ` ${className}` : ''}`}>
      <div className="card-head">
        <h2 className="card-title truncate">{title}</h2>
        {actions ? (
          <>
            <span className="spacer" />
            {actions}
          </>
        ) : null}
      </div>
      <div className="card-body">{children}</div>
    </section>
  );
}

/** Card header: icon tile, title, optional one-line subtitle, and right-aligned pills or actions. */
export function CardHead({ icon, title, sub, level = 2, plain, children }: { icon: string; title: ReactNode; sub?: ReactNode; level?: 2 | 3; plain?: boolean; children?: ReactNode }) {
  const H = level === 2 ? 'h2' : 'h3';
  return (
    <div className={`pg-head${plain ? ' plain' : ''}`}>
      <span className="pg-head-icon" aria-hidden="true">
        <Icon name={icon} size={18} />
      </span>
      <div className="pg-head-text">
        <H title={typeof title === 'string' ? title : undefined}>{title}</H>
        {sub != null ? <span className="pg-head-sub">{sub}</span> : null}
      </div>
      {children != null ? <div className="pg-head-actions">{children}</div> : null}
    </div>
  );
}

/** The shared empty look: icon, title, one-line hint, and optional actions. */
export function EmptyState({ icon, title, children, actions, compact }: { icon: string; title: ReactNode; children?: ReactNode; actions?: ReactNode; compact?: boolean }) {
  return (
    <div className={`empty fade-in${compact ? ' pg-compact' : ''}`}>
      <div className="empty-icon" aria-hidden="true">
        <Icon name={icon} size={compact ? 18 : 24} />
      </div>
      <div className="empty-title">{title}</div>
      {children != null ? <div className="empty-hint">{children}</div> : null}
      {actions != null ? <div className="empty-actions">{actions}</div> : null}
    </div>
  );
}

/** Every table sits in a rounded box inside a card body. With `empty`, the box gives way to the compact empty state. */
export function TableBox({ empty, children }: { empty?: { icon?: string; title: ReactNode; hint?: ReactNode; actions?: ReactNode } | null; children?: ReactNode }) {
  if (empty)
    return (
      <EmptyState compact icon={empty.icon ?? 'overview'} title={empty.title} actions={empty.actions}>
        {empty.hint}
      </EmptyState>
    );
  return <div className="table-box">{children}</div>;
}

const CALLOUT_ICON: Record<'info' | 'warn' | 'ok' | 'err', string> = { info: 'info', warn: 'alert', ok: 'check', err: 'x' };

/** A note with an icon: info (Iris), warn (Gold), ok (green), or err (Ember). */
export function Callout({ kind = 'info', role, className, children }: { kind?: 'info' | 'warn' | 'ok' | 'err'; role?: 'alert' | 'status'; className?: string; children: ReactNode }) {
  return (
    <div className={`cd-callout${kind === 'info' ? '' : ` ${kind}`}${className ? ` ${className}` : ''}`} role={role}>
      <span className="cd-callout-icon" aria-hidden="true">
        <Icon name={CALLOUT_ICON[kind]} size={16} />
      </span>
      <div className="cd-callout-body">{children}</div>
    </div>
  );
}

/** An address that wraps only after the scheme or before the port, never inside the host's number. */
export function UrlText({ url }: { url: string }) {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/:]+)(.*)$/i.exec(url);
  if (!m) return <>{url}</>;
  return (
    <>
      {m[1]}
      <wbr />
      {m[2]}
      <wbr />
      {m[3]}
    </>
  );
}

/** A file or folder path on one line: the last part stays visible, the folders in front are cut first.  The tooltip shows all of it. */
export function PathText({ path, placeholder }: { path: string | null | undefined; placeholder?: ReactNode }) {
  if (!path) return <span className="pg-path pg-path-none">{placeholder ?? ''}</span>;
  const m = /^(.*[\\/])([^\\/]+)[\\/]?$/.exec(path);
  return (
    <span className="pg-path" title={path}>
      {m ? (
        <>
          <span className="pg-path-head">{m[1]}</span>
          <span className="pg-path-tail">{m[2]}</span>
        </>
      ) : (
        <span className="pg-path-tail">{path}</span>
      )}
    </span>
  );
}

/** A path in Kinetic's path well, with a button that copies all of it. */
export function CopyPath({ path, label }: { path: string; label: string }) {
  return (
    <span className="cd-path">
      <PathText path={path} />
      <button type="button" className="btn ghost icon small" aria-label={label} title={label} onClick={() => void navigator.clipboard?.writeText(path)}>
        <Icon name="clipboard" size={14} />
      </button>
    </span>
  );
}

/** On and off switch, green when on, always paired with the word On or Off. */
export function Switch({ checked, onChange, label, disabled, ariaLabel }: { checked: boolean; onChange(v: boolean): void; label?: ReactNode; disabled?: boolean; ariaLabel?: string }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={ariaLabel} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch-track" aria-hidden="true" />
      <span className="switch-word">{checked ? 'On' : 'Off'}</span>
      {label != null ? <span>{label}</span> : null}
    </label>
  );
}

/** A segmented choice (Kinetic's .seg): one active segment, a radio group to assistive tech. */
export function Segmented<T extends string>({ value, options, onChange, label, disabled }: { value: T; options: Array<{ value: T; label: string }>; onChange(v: T): void; label: string; disabled?: boolean }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'active' : undefined} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
