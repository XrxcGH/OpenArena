import { Component, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { stopAll } from '../pages/robotApi.js';

/**
 * Keeps a fault in one part from taking the whole window, and the Stop button with it.
 * React removes everything up to the nearest one of these when a part throws.
 */
export class Fault extends Component<{ fallback: (again: () => void) => ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(err: unknown): void {
    console.error('A part of the desk failed.', err);
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}

/** In place of a page that failed. The event bar above it goes on working. */
export function PageFault({ again }: { again: () => void }) {
  return (
    <div className="standby" role="alert">
      <h1>This page stopped working.</h1>
      <p>The match, the scores, and the screens go on. Check here whether your last change was saved.</p>
      <button type="button" className="btn primary" onClick={again}>
        Open this page again
      </button>
    </div>
  );
}

/** In place of a dialog that failed: it closes, and a message says so. */
export function DialogFault({ onClose }: { onClose: () => void }) {
  return (
    <div className="desk-status-card" role="alert">
      <span className="badge warn">!</span>
      <span>A dialog stopped working. Check whether your last change was saved.</span>
      <button type="button" className="btn small" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/** Around a dialog: one that fails takes nothing else away, and `onClose` closes it. */
export function OwnFault({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <Fault
      fallback={(again) =>
        // At the end of the window, also for a dialog that a button in a bar opened.
        createPortal(
          <DialogFault
            onClose={() => {
              onClose();
              again();
            }}
          />,
          document.querySelector('.shell') ?? document.body,
        )
      }
    >
      {children}
    </Fault>
  );
}

/** In place of the whole window, when even the event bar failed. Stop All stays, and uses no other part of the desk. */
export function WindowFault() {
  const [says, setSays] = useState('');
  const stop = () => {
    setSays('Stop All sent. Waiting for the answer.');
    void stopAll().then((r) => setSays([...r.refused, r.says].filter(Boolean).join(' ')));
  };
  return (
    <div className="shell">
      <div className="connbar" aria-label="Event bar">
        <div className="connbar-fit" />
        <div className="connbar-group connbar-stop-slot" data-slot="stop-all">
          <button type="button" className="btn stop connbar-stop-all" onClick={stop}>
            <span aria-hidden="true">✕</span> Stop All
          </button>
        </div>
      </div>
      <div className="standby" role="alert">
        {says ? <h1>{says}</h1> : null}
        <h1>This window stopped working.</h1>
        <p>The match, the scores, and the screens go on. Load the window again to go on here, also to raise Emergency.</p>
        <button type="button" className="btn primary" onClick={() => window.location.reload()}>
          Load the window again
        </button>
      </div>
    </div>
  );
}
