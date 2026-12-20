/**
 * Shared page pieces: a card header with an icon tile (CardHead), an empty
 * state (EmptyState), a callout with an icon (Callout), an on and off switch
 * that always says On or Off (Switch), and a segmented choice (Segmented).
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork product UI guide.
 */

import type { ReactNode } from 'react';
import { Icon } from './icons.js';
import '../styles/pageKit.css';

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
