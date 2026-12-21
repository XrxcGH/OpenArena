import { COLOR_THEMES, MODES, setColors, setMode, useAppearance } from './appearance.js';
import { Card, Segmented } from './pageKit.js';

/** Settings, Appearance: the color theme and the mode for this computer. The View menu has the same choices. */
export function AppearanceCard() {
  const { colors, mode } = useAppearance();
  return (
    <Card title="Appearance">
      <p className="hint">Iris is purple with a soft glow behind the page. Graphite is neutral gray and flat. Saved on this computer only; the venue screens keep the event's own theme.</p>
      <div className="form-grid">
        <span className="label" id="appearance-theme">
          Theme
        </span>
        <Segmented label="Theme" value={colors} onChange={setColors} options={[...COLOR_THEMES]} />
        <span className="label" id="appearance-mode">
          Mode
        </span>
        <Segmented label="Mode" value={mode} onChange={setMode} options={[...MODES]} />
      </div>
    </Card>
  );
}
