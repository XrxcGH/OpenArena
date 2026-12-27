import { useCallback, useLayoutEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';

/** How long a question waits after it comes up: the second half of a double tap never answers it. */
export const SETTLE_MS = 600;

const now = () => performance.now();

/** True for `ms` after the first draw and after each change of `key`. An event counts from when the finger came down. */
export function useSettling(key: unknown, ms = SETTLE_MS): (e?: { timeStamp: number }) => boolean {
  const from = useRef({ key, at: now() });
  if (from.current.key !== key) from.current = { key, at: now() };
  // A slow draw shows the question later than it was made.
  useLayoutEffect(() => {
    from.current.at = now();
  }, [key]);
  return useCallback((e) => (e?.timeStamp || now()) - from.current.at < ms, [ms]);
}

/** Drops a press while the question settles. A stop is never dropped. */
export function dropPress(e: SyntheticEvent): void {
  if ((e.target as Element).closest?.('.btn.stop')) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Around every question that is not a dialog. `on` says which question it is: a new one waits again. */
export function Settle({ on, children }: { on: unknown; children: ReactNode }) {
  const settling = useSettling(on);
  return (
    <div className="settle" onClickCapture={(e) => settling(e) && dropPress(e)}>
      {children}
    </div>
  );
}

/** Where the last press came down, and when. */
let lastPress: { x: number; y: number; at: number } | null = null;
if (typeof window !== 'undefined')
  window.addEventListener?.('pointerdown', (e) => (lastPress = { x: e.clientX, y: e.clientY, at: now() }), { capture: true });

const CLEAR = 24;
/** How far a dialog moves up or down so that no answer is under the finger that opened it. */
export function moveClear(press: { x: number; y: number }, answers: ReadonlyArray<{ left: number; right: number; top: number; bottom: number }>, box: { top: number; bottom: number }, screen: { top: number; bottom: number }): number {
  const under = answers.filter((r) => press.x > r.left - CLEAR && press.x < r.right + CLEAR && press.y > r.top - CLEAR && press.y < r.bottom + CLEAR);
  if (under.length === 0) return 0;
  const up = press.y - CLEAR - Math.max(...under.map((r) => r.bottom));
  const down = press.y + CLEAR - Math.min(...under.map((r) => r.top));
  const fits = [up, down].filter((d) => box.top + d >= screen.top && box.bottom + d <= screen.bottom);
  return fits.sort((a, b) => Math.abs(a) - Math.abs(b))[0] ?? 0;
}

/** True for a press that is where another one was. */
export const nearPress = (press: { x: number; y: number } | null, e: { clientX: number; clientY: number }): boolean => press !== null && Math.abs(e.clientX - press.x) < CLEAR && Math.abs(e.clientY - press.y) < CLEAR;

/** The press that opened the question on the screen now, if there was one. */
export const openingPress = () => (lastPress && now() - lastPress.at < 5000 ? lastPress : null);
