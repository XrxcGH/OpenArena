/**
 * The side menu's collapsed preference (the nav-foot toggle and View > Collapse
 * the side menu share it; remembered on this computer), and the narrow-window
 * test: below 1200 CSS px the menu becomes a rail that opens over the page.
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean).
 */

import { useEffect, useState } from 'react';
import { createStore, readLS, useStore, writeLS } from '../lib/store.js';
import { useUiScale } from '../lib/uiScale.js';

export const NARROW_BELOW = 1200;
const KEY = 'openarena.navCollapsed';

const collapsedStore = createStore<boolean>(readLS(KEY) === '1');

export function setNavCollapsed(on: boolean): void {
  writeLS(KEY, on ? '1' : '0');
  collapsedStore.set(on);
}

export function useNavCollapsed(): boolean {
  return useStore(collapsedStore);
}

export function useNarrowWindow(): boolean {
  const scale = useUiScale();
  const measure = () => typeof window !== 'undefined' && window.innerWidth / (scale || 1) < NARROW_BELOW;
  const [narrow, setNarrow] = useState(measure);
  useEffect(() => {
    const on = () => setNarrow(measure());
    on();
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [scale]); // eslint-disable-line react-hooks/exhaustive-deps
  return narrow;
}
