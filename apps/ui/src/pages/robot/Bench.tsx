import { useState } from 'react';
import { BENCH_NOTES_MAX, BENCH_RULES, BENCH_TESTS, ROLE_LABELS, benchFields, benchTest, benchVariant, framesToMs, type BenchField, type Role } from '@openarena/domain';
import { Callout } from '../../shell/pageKit.js';
import { BENCH_MARK_WORDS, BENCH_STATUS_WORDS, benchAction, formatFor, type BenchMark, type BenchPanel, type BenchGatePanel, type BenchRunPanel, type BenchValue } from '../robotApi.js';
import { Icon } from '../../shell/icons.js';

type Act = (action: string, body?: Record<string, unknown>) => Promise<string | null>;

/**
 * Bench tests B0 to B7 on one Groundwork hub: the hub, the bench rules, the
 * gate for practice matches, each test with its steps, the run card, the
 * result form, and the report. Stop test and the stop presses never ask to
 * confirm or sign in.
 */
export function BenchView({ bench, gate, fieldLead }: { bench: BenchPanel; gate: BenchGatePanel | null | undefined; fieldLead: boolean }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [pick, setPick] = useState<{ test: string; variant: string } | null>(null);
  const act: Act = async (action, body = {}) => {
    const r = await benchAction(action, body);
    setProblem(r.says);
    if (r.report) saveFile(r.report);
    return r.says;
  };
  if (!bench.available) {
    return (
      <Callout kind="info">
        Bench tests run when robot control is Mode D on one hub with the purpose set to bench tests, or on the simulator. Change it in Settings.
      </Callout>
    );
  }
  const run = bench.run;
  return (
    <div className="bench-view">
      {problem ? (
        <Callout kind="err" role="alert" className="robot-reply">
          {problem}
        </Callout>
      ) : null}
      {run ? <RunCard run={run} act={act} /> : null}
      <HubCard bench={bench} act={act} fieldLead={fieldLead} />
      {bench.sim ? null : <RulesCard bench={bench} act={act} fieldLead={fieldLead} />}
      <GateCard bench={bench} gate={gate} />
      <section className="card bench" aria-label="Bench tests">
        <div className="card-head">
          <h2 className="card-title truncate">Bench tests</h2>
          <span className="spacer" />
          <button type="button" className="btn" disabled={!fieldLead || !bench.hub} onClick={() => void act('bench-report', { format: 'md' })}>
            Download report
          </button>
          <button type="button" className="btn" disabled={!fieldLead || !bench.hub} onClick={() => void act('bench-report', { format: 'json' })}>
            Report as JSON
          </button>
        </div>
        <div className="card-body">
          <table className="table bench-table">
            <thead>
              <tr>
                <th>Test</th>
                <th>Result</th>
                <th>When</th>
                <th aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {bench.tests.map((t) => {
                const def = benchTest(t.test);
                const v = def ? benchVariant(def, t.variant) : undefined;
                const open = pick?.test === t.test && pick.variant === t.variant;
                return (
                  <tr key={`${t.test}${t.variant}`} className={open ? 'picked' : undefined}>
                    <td>
                      {def?.title ?? t.test}
                      {v?.id ? <span className="hint">, {v.label}</span> : null}
                    </td>
                    <td>
                      <span className={`badge ${t.status === 'pass' ? 'ok' : t.status === 'fail' ? 'err' : t.status === 'stale' ? 'warn' : 'off'}`}>{BENCH_STATUS_WORDS[t.status]}</span>
                    </td>
                    <td className="mono">{t.at ? t.at.slice(0, 10) : ''}</td>
                    <td>
                      <button
                        type="button"
                        className="btn"
                        aria-label={`${open ? 'Close' : 'Open'} ${def?.title ?? t.test}${v?.id ? `, ${v.label}` : ''}`}
                        aria-expanded={open}
                        onClick={() => setPick(open ? null : { test: t.test, variant: t.variant })}
                      >
                        {open ? 'Close' : 'Open'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {pick ? <TestDetail key={`${pick.test}${pick.variant}`} bench={bench} test={pick.test} variant={pick.variant} act={act} fieldLead={fieldLead} /> : null}
    </div>
  );
}

const UNIT_PLURAL = { Trial: 'trials', Cycle: 'cycles', Run: 'runs', Pairing: 'pairings', Match: 'matches' } as const;

/** A time on this computer's wall clock, as people in the shop read it. */
function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function saveFile(report: { name: string; mime: string; text: string }): void {
  const url = URL.createObjectURL(new Blob([report.text], { type: report.mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = report.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function markWords(run: BenchRunPanel, mark: BenchMark): string {
  if (mark === 'silence' && run.test === 'B6' && run.variant === 'a') return 'Go silent now';
  return BENCH_MARK_WORDS[mark];
}

function RunCard({ run, act }: { run: BenchRunPanel; act: Act }) {
  return (
    <section className="card bench bench-run" aria-label="Bench test running">
      <div className="card-head">
        <h2 className="card-title truncate">
          {run.title}
          {run.variant ? `, variant ${run.variant}` : ''}: {run.label}
        </h2>
        <span className="spacer" />
        <span className="hint">{formatFor(run.elapsedMs)}</span>
      </div>
      <div className="card-body">
        {run.prompt ? <p className="bench-prompt">{run.prompt}</p> : null}
        <div className="row">
          {run.waitingFor ? (
            <button type="button" className={`btn ${run.waitingFor === 'stop' ? 'stop' : run.waitingFor === 'go' ? 'go' : 'primary'}`} onClick={() => void act('bench-mark', { mark: run.waitingFor })}>
              {markWords(run, run.waitingFor)}
            </button>
          ) : null}
          <button type="button" className="btn stop" onClick={() => void act('bench-abort')}>
            Stop test
          </button>
        </div>
        {run.aborted ? <Callout kind={run.stopConfirmed ? 'ok' : 'warn'}>{run.stopConfirmed ? 'Stopped. The hub reported the stop OpMode.' : 'STOP sent. Waiting for the hub to report the stop OpMode. Watch the robot.'}</Callout> : null}
        {run.counts.length > 0 ? (
          <ul className="says">
            {run.counts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        ) : null}
        {run.notes.length > 0 ? (
          <ul className="says">
            {run.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

function HubCard({ bench, act, fieldLead }: { bench: BenchPanel; act: Act; fieldLead: boolean }) {
  const hub = bench.hub;
  const [label, setLabel] = useState(hub?.label ?? '');
  const [serial, setSerial] = useState(hub?.serial ?? '');
  const [rcApp, setRcApp] = useState(hub?.rcAppVersion ?? '');
  const [dsApp, setDsApp] = useState(hub?.dsAppVersion ?? '');
  const [typed, setTyped] = useState('');
  const wifi = bench.wifi;
  return (
    <section className="card bench" aria-label="Hub under test">
      <div className="card-head">
        <h2 className="card-title truncate">Hub under test</h2>
      </div>
      <div className="card-body">
        {bench.sim ? (
          <p>The simulator. Its results never unlock a real hub.</p>
        ) : (
          <>
            {hub ? (
              <dl className="kv facts">
                <dt>Hub</dt>
                <dd>{hub.label}</dd>
                <dt>Serial number</dt>
                <dd className="mono">{hub.serial}</dd>
                <dt>Hardware address</dt>
                <dd className="mono">
                  {hub.bssid ?? 'Not read'}
                  {hub.bssidTyped ? ' (typed)' : ''}
                </dd>
                <dt>Robot Controller app</dt>
                <dd>{hub.rcAppVersion ?? 'Not entered'}</dd>
                <dt>FTC SDK</dt>
                <dd>{hub.sdk ?? 'B2 reads it'}</dd>
                <dt>Robocol</dt>
                <dd className="mono">{hub.robocolVersion ?? 'B2 reads it'}</dd>
              </dl>
            ) : (
              <p>Save the hub under test. Records stay on this computer, outside every event.</p>
            )}
            {bench.hubs.length > 1 ? (
              <label>
                Saved hubs{' '}
                <select className="select" value={hub?.hubKey ?? ''} disabled={!fieldLead} onChange={(e) => void act('bench-hub', { select: e.target.value })}>
                  {bench.hubs.map((h) => (
                    <option key={h.hubKey} value={h.hubKey}>
                      {h.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <p>
              Wi-Fi on this computer:{' '}
              {wifi ? (wifi.hidden ? 'Windows hides the details. Turn on location access for desktop apps, or type the hardware address.' : `${wifi.ssid ?? 'no network'}, ${wifi.bssid ?? 'no hardware address'}${wifi.band ? `, ${wifi.band} GHz` : ''}${wifi.channel ? `, channel ${wifi.channel}` : ''}`) : 'not read yet'}
              {bench.wifiError ? ` ${bench.wifiError}` : ''}{' '}
              <button type="button" className="btn" onClick={() => void act('bench-wifi')}>
                Read Wi-Fi again
              </button>
            </p>
            {fieldLead ? (
              <form
                className="bench-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act('bench-hub', { label, serial, rcAppVersion: rcApp, dsAppVersion: dsApp, ...(typed ? { bssidTyped: typed } : {}) });
                }}
              >
                <label>
                  Hub name <input className="input" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder="GW hub 1" />
                </label>
                <label>
                  Serial number <input className="input mono" value={serial} maxLength={40} onChange={(e) => setSerial(e.target.value)} />
                </label>
                <label>
                  Robot Controller app version <input className="input" value={rcApp} maxLength={40} onChange={(e) => setRcApp(e.target.value)} />
                </label>
                <label>
                  Driver Station app version <input className="input" value={dsApp} maxLength={40} onChange={(e) => setDsApp(e.target.value)} />
                </label>
                <label>
                  Hardware address, if Windows hides it <input className="input mono" value={typed} maxLength={20} onChange={(e) => setTyped(e.target.value)} placeholder="aa:bb:cc:dd:ee:ff" />
                </label>
                <button type="submit" className="btn primary">
                  Save hub
                </button>
              </form>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function RulesCard({ bench, act, fieldLead }: { bench: BenchPanel; act: Act; fieldLead: boolean }) {
  const [ticked, setTicked] = useState<string[]>([]);
  const rules = bench.rules;
  return (
    <section className="card bench" aria-label="Bench rules">
      <div className="card-head">
        <h2 className="card-title truncate">Bench rules</h2>
      </div>
      <div className="card-body">
        {rules?.valid ? (
          <Callout kind="ok">
            {`Confirmed by ${ROLE_LABELS[rules.byRole as Role] ?? rules.byRole} at ${clockTime(rules.at)}. They hold until ${clockTime(rules.until)}.`}
          </Callout>
        ) : (
          <p>Tick every rule before a bench test sends anything. They hold for 2 hours.</p>
        )}
        <ul className="bench-rules">
          {BENCH_RULES.map((r) => (
            <li key={r.id}>
              <label>
                <input type="checkbox" checked={ticked.includes(r.id)} disabled={!fieldLead} onChange={(e) => setTicked(e.target.checked ? [...ticked, r.id] : ticked.filter((t) => t !== r.id))} /> {r.text}
              </label>
            </li>
          ))}
        </ul>
        <button type="button" className="btn primary" disabled={!fieldLead || !bench.hub || ticked.length !== BENCH_RULES.length} onClick={() => void act('bench-rules', { items: ticked }).then((says) => (says ? undefined : setTicked([])))}>
          Confirm the bench rules
        </button>
      </div>
    </section>
  );
}

function GateCard({ bench, gate }: { bench: BenchPanel; gate: BenchGatePanel | null | undefined }) {
  if (bench.sim || !gate) return null;
  return (
    <section className="card bench" aria-label="Practice matches with this hub">
      <div className="card-head">
        <h2 className="card-title truncate">Practice matches with this hub</h2>
        <span className="spacer" />
        <span className={`badge ${gate.open ? 'ok' : 'off'}`}>{gate.open ? <><Icon name="check" size={14} /> Allowed</> : 'Locked'}</span>
      </div>
      <div className="card-body">
        {gate.open ? (
          <p>Mode D practice on this hub only, one robot, adults only. B8 to B16 have not run. Choose practice matches in Settings.</p>
        ) : (
          <ul className="says">
            {gate.says.slice(0, 6).map((s) => (
              <li key={s}>{s}</li>
            ))}
            {gate.says.length > 6 ? <li>{gate.says.length - 6} more in the report.</li> : null}
          </ul>
        )}
        <p className="hint">OpenArena build {bench.openArenaVersion}. A new build locks every hub again.</p>
      </div>
    </section>
  );
}

function TestDetail({ bench, test, variant, act, fieldLead }: { bench: BenchPanel; test: string; variant: string; act: Act; fieldLead: boolean }) {
  const def = BENCH_TESTS.find((t) => t.id === test);
  const v = def ? benchVariant(def, variant) : undefined;
  const [trials, setTrials] = useState(v?.plan ?? 1);
  const [values, setValues] = useState<Record<string, BenchValue>>({});
  const [result, setResult] = useState<'pass' | 'fail' | 'notRun'>('fail');
  const [notes, setNotes] = useState('');
  const [handTrials, setHandTrials] = useState('');
  if (!def || !v) return null;
  const last = bench.lastRun && bench.lastRun.test === test && bench.lastRun.variant === variant ? bench.lastRun : null;
  const fromRun = last !== null && v.automated && !last.aborted;
  const fields = benchFields(def, variant);
  const running = bench.run !== null;
  return (
    <section className="card bench" aria-label={`${def.title} detail`}>
      <div className="card-head">
        <h2 className="card-title truncate">
          {def.title}
          {v.id ? `, ${v.label}` : ''}
        </h2>
      </div>
      <div className="card-body">
        <p>{def.checks}</p>
        <p>
          Plan: {v.plan} {v.plan === 1 ? v.unit.toLowerCase() : UNIT_PLURAL[v.unit]}.{v.planNote ? ` ${v.planNote}` : ''} {v.automated ? 'OpenArena runs it and measures what it can.' : 'You run it and enter the results.'}
        </p>
        <h3>Before</h3>
        <ul>
          {def.before.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
        <h3>Steps</h3>
        <ol>
          {def.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <h3>Passes when</h3>
        <ul>
          {def.passWhen.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
        {fieldLead && test !== 'B0' ? (
          <div className="row">
            <label>
              Trials <input className="input mono" type="number" min={1} max={200} value={trials} onChange={(e) => setTrials(Number(e.target.value))} size={4} />
            </label>
            <button type="button" className="btn primary" disabled={running} onClick={() => void act('bench-start', { test, variant, trials })}>
              Start {test}
              {variant}
            </button>
            {trials < v.plan ? <span className="hint">Fewer than {v.plan} trials can only be saved as Fail or Not run.</span> : null}
          </div>
        ) : null}
        {last?.autoProblems.length ? (
          <Callout kind="warn">
            OpenArena's numbers block Pass: {last.autoProblems.join(' ')}
          </Callout>
        ) : null}
        {fieldLead ? (
          <form
            className="bench-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act('bench-result', {
                test,
                variant,
                result,
                notes,
                measured: values,
                ...(fromRun ? { runId: last.runId } : { trials: handTrials === '' ? null : Number(handTrials) }),
              });
            }}
          >
            <h3>Result</h3>
            {fromRun ? <p className="hint">From run {last.runId}, {last.trial} of {v.plan} trials.</p> : null}
            {fromRun ? null : (
              <label>
                Trials done <input className="input mono" type="number" min={0} value={handTrials} onChange={(e) => setHandTrials(e.target.value)} size={4} />
              </label>
            )}
            {fields.map((f) =>
              fromRun && f.source === 'auto' ? (
                <p key={f.key}>
                  {f.label}: <span className="mono">{showValue(last.measured[f.key] ?? null, f)}</span>
                </p>
              ) : (
                <FieldInput key={f.key} f={f} value={values[f.key] ?? null} onChange={(val) => setValues({ ...values, [f.key]: val })} />
              ),
            )}
            <fieldset className="row">
              <legend>Result</legend>
              {(['pass', 'fail', 'notRun'] as const).map((r) => (
                <label key={r}>
                  <input type="radio" name="bench-result" checked={result === r} onChange={() => setResult(r)} /> {r === 'pass' ? 'Pass' : r === 'fail' ? 'Fail' : 'Not run'}
                </label>
              ))}
            </fieldset>
            <label>
              Notes{' '}
              <textarea className="input" value={notes} maxLength={BENCH_NOTES_MAX} rows={3} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <button type="submit" className="btn primary" disabled={running}>
              Save result
            </button>
          </form>
        ) : null}
      </div>
    </section>
  );
}

function showValue(v: BenchValue, f: BenchField): string {
  if (v === null || v === '') return 'not measured';
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (f.kind === 'frames' && typeof v === 'number') return `${v} frames (${framesToMs(v)} ms)`;
  if (f.kind === 'ms' && typeof v === 'number') return `${v} ms`;
  return String(v);
}

function FieldInput({ f, value, onChange }: { f: BenchField; value: BenchValue; onChange: (v: BenchValue) => void }) {
  if (f.kind === 'yesNo') {
    return (
      <label>
        {f.label}{' '}
        <select className="select" value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => onChange(e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null)}>
          <option value="">Not entered</option>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
    );
  }
  if (f.kind === 'text') {
    return (
      <label>
        {f.label} <input className="input" value={typeof value === 'string' ? value : ''} maxLength={120} onChange={(e) => onChange(e.target.value || null)} />
      </label>
    );
  }
  return (
    <label>
      {f.label}{' '}
      <input className="input mono" type="number" min={0} value={typeof value === 'number' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} size={6} />
      {f.kind === 'frames' && typeof value === 'number' ? <span className="hint"> = {framesToMs(value)} ms</span> : null}
      {f.hint ? <span className="hint"> {f.hint}</span> : null}
    </label>
  );
}
