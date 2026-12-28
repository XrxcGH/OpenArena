import { useState } from 'react';
import { Modal, Problems } from '../shell/Modal.js';

type Program = { programId: string; displayName: string };

const SPEEDS = [
  { speed: 1, title: 'Real time', why: 'Every match and every wait takes as long as at an event.' },
  { speed: 4, title: 'Waiting 4 times as short', why: 'A match still takes its real time.' },
  { speed: 0, title: 'No waiting', why: 'The whole day in 5 to 10 minutes. Matches are cut short.' },
];

/** The desktop app's simulator, or undefined in a browser. */
const simulator = () => (typeof window === 'undefined' ? undefined : window.openarena?.desktop?.simulation);

/** Opens the dialog, or brings the simulation that runs to the front. Only the desktop app has it. */
export function SimulateButton() {
  const [programs, setPrograms] = useState<Program[] | null>(null);
  const bridge = simulator();
  if (!bridge) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => void bridge.programs().then(setPrograms)}>
        Simulate an event
      </button>
      {programs ? <SimulateDialog programs={programs} onClose={() => setPrograms(null)} /> : null}
    </>
  );
}

export function SimulateDialog({ programs, onClose }: { programs: Program[]; onClose: () => void }) {
  const [program, setProgram] = useState(programs[0]?.programId ?? '');
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(programs.length > 0 ? null : 'The simulator is missing from this OpenArena. Install OpenArena again.');

  const start = async () => {
    setBusy(true);
    setProblem(null);
    const r = await simulator()!.start(program, speed);
    if (r.ok) return onClose();
    setBusy(false);
    setProblem(r.says ?? 'The simulation did not start.');
  };

  return (
    <Modal
      title="Simulate an event"
      onClose={onClose}
      busy={busy}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => void start()} disabled={busy || !program}>
            {busy ? 'Starting' : 'Start simulation'}
          </button>
        </>
      }
    >
      {problem ? <Problems items={[problem]} /> : null}
      <p>OpenArena plays a made-up event with test teams, so you can see every screen in use. It runs in its own windows and never touches your events. It is deleted when it ends.</p>
      <div className="field-row">
        <label htmlFor="sim-program">Program</label>
        <select id="sim-program" className="select" value={program} onChange={(e) => setProgram(e.target.value)} disabled={busy}>
          {programs.map((p) => (
            <option key={p.programId} value={p.programId}>
              {p.displayName}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="field-row question">
        <legend>Speed</legend>
        <div className="choice-list">
          {SPEEDS.map((s) => (
            <label key={s.speed} className={`choice${speed === s.speed ? ' selected' : ''}`}>
              <input type="radio" name="sim-speed" checked={speed === s.speed} onChange={() => setSpeed(s.speed)} disabled={busy} />
              <span>
                <strong>{s.title}</strong>
                <span className="why">{s.why}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="hint">You can change the speed at any time. A real event cannot be open at the same time.</p>
    </Modal>
  );
}
