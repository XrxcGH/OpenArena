import { useEffect, useRef, type ReactNode } from 'react';
import { Callout } from './pageKit.js';

/** A dialog with a sticky title and action row. Esc and the backdrop close it unless `busy`. */
export function Modal({ title, onClose, actions, children, busy = false, wide = false }: { title: string; onClose: () => void; actions: ReactNode; children: ReactNode; busy?: boolean; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.modal-x):not(.btn.stop):not([data-ack])');
    (first ?? ref.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, [busy, onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={ref} className="modal modal-sticky" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} style={wide ? { width: 'min(880px, 94vw)' } : undefined}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn ghost modal-x" aria-label="Close" onClick={onClose} disabled={busy}>
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">{actions}</div>
      </div>
    </div>
  );
}

/** Problems from a refusal, as a list the person can work through. */
export function Problems({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <Callout kind="err" role="alert" className="problems">
      <ul>
        {items.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </Callout>
  );
}
