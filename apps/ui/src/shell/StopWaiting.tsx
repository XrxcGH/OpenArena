/** The bar at the top of every screen while a Stop All has no answer. A message that goes away by itself would be missed. */

import { useEffect, useState } from 'react';
import { STOP_ALL_WAITING } from '../../../desktop/src/stopLoop.js';
import { ownPresses, stopsWaiting } from '../lib/stopSend.js';
import { useStore } from '../lib/store.js';
import { notify } from './toast.js';

export function StopWaitingBar({ waiting }: { waiting: boolean }) {
  return waiting ? (
    <div className="desk-emergency" role="alert">
      <span className="kind">Stop All</span>
      <span>{STOP_ALL_WAITING}</span>
    </div>
  ) : null;
}

let lastSaid: string | null = null;

/** Also shows what the desktop app knows: a press from before this page loaded, and its answer. */
export function StopWaiting() {
  const own = useStore(stopsWaiting) > 0;
  const [app, setApp] = useState(false);
  useEffect(() => {
    const bridge = window.openarena?.desktop?.stopAll;
    if (!bridge) return;
    const hear = (n: OpenArenaStopNews) => {
      setApp(n.waiting);
      if (!n.said || n.said.id === lastSaid || ownPresses.has(n.said.id)) return;
      lastSaid = n.said.id;
      notify(n.said.says, n.said.ok ? 'info' : 'err');
    };
    const off = bridge.onNews(hear);
    void bridge.get().then(hear, () => undefined);
    return off;
  }, []);
  return <StopWaitingBar waiting={own || app} />;
}
