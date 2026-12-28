import { useLayoutEffect } from 'react';

/** Across the top of every page of a made-up event, above the menus and never under a dialog. The core says it is one, so a real event never has it. */
export function SimulationBand({ on }: { on: boolean }) {
  // Dialogs and menus start below it (titlebar.css, --titlebar-offset).
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('simulation', on);
    return () => document.documentElement.classList.remove('simulation');
  }, [on]);
  if (!on) return null;
  return (
    <div className="sim-band" role="note">
      <b>SIMULATION</b>
      <span>Every button here reaches only the made-up event. A real match stops only from the main OpenArena window.</span>
    </div>
  );
}
