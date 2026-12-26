/** What only the OpenArena computer does. A second desk gets one sentence in its place, and the core refuses it there too. */

import type { ReactNode } from 'react';
import { MAIN_ONLY_SAYS } from '@openarena/domain';
import { useDesk } from '../desk.js';

/** True on the desk of a second computer. */
export const useSecondDesk = (): boolean => Boolean(useDesk().desk.secondDesk?.here);

export function MainOnly({ children }: { children: ReactNode }) {
  return useSecondDesk() ? <p className="muted">{MAIN_ONLY_SAYS}</p> : <>{children}</>;
}
