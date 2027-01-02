import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { FOUL_RECORD, crewSetupProblems, mostScorersEach, says, type CrewSetup, type CrewView, type HeadJob, type SeatView } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { useDesk } from '../desk.js';
import { crewPresets, isDeskOnly, moveOrder, moveWords, presetOf, scorersEach, seatWords, withPreset, withScorers } from '../lib/crew.js';
import { Icon } from '../shell/icons.js';
import { MainOnly } from '../shell/MainOnly.js';
import { Modal } from '../shell/Modal.js';
import { Callout, UrlText } from '../shell/pageKit.js';
import { Settle } from '../shell/Settle.js';
import { get, useAction, usePoll, type Reply } from './allinone/client.js';
import { ReplyLine } from './allinone/parts.js';
import { QrCode } from './Displays.js';
import type { PageProps } from './index.js';
import './Crew.css';

type Field = CrewView['fields'][number];

/** One choice of a few, as big buttons. The picked one is dark. */
function Pick<T extends string>({ label, value, options, disabled, onPick }: { label: string; value: T | null; options: ReadonlyArray<{ id: T; label: string; off?: string }>; disabled?: boolean; onPick: (id: T) => void }) {
  return (
    <div className="crew-pick" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" className="btn" aria-pressed={value === o.id} disabled={disabled || Boolean(o.off)} title={o.off} onClick={() => value !== o.id && onPick(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Row({ title, sub, locked, children }: { title: string; sub?: string; locked?: boolean; children: ReactNode }) {
  return (
    <div className="crew-row" data-locked={locked ? '' : undefined}>
      <div>
        <h3>{title}</h3>
        {sub ? (
          <small>
            {locked ? <Icon name="lock" size={13} /> : null} {sub}
          </small>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** Who judges and counts, on which tablets, and how the head referee signs in. Every press saves at once. */
export function CrewPage({ state }: PageProps) {
  const polled = usePoll('/api/crew', 2000);
  const act = useAction();
  const [saved, setSaved] = useState<{ view: CrewView; at: number } | null>(null);
  /** `after`: what this page saved. Undo is there only while the crew is still that. */
  const [undo, setUndo] = useState<{ words: string; setup: CrewSetup; after: CrewSetup } | null>(null);
  const [starting, setStarting] = useState(false);
  const [pack, setPack] = useState<SeasonPack | null>(null);
  const [pin, setPin] = useState(false);
  const settings = state.event.settings;
  const packId = settings?.seasonPackId ?? null;
  useEffect(() => {
    void get('/api/pack').then((r) => setPack(r.ok ? ((r.pack as SeasonPack | null) ?? null) : null));
  }, [packId, state.event.rulesSeq]);
  // The answer to a save is newer than a poll that was asked before it.
  useEffect(() => setSaved((s) => (s && polled && (polled.askedAt as number) < s.at ? s : null)), [polled]);
  const show = (next: CrewView) => setSaved({ view: next, at: performance.now() });
  const closePin = useCallback(() => setPin(false), []);
  const view = saved?.view ?? (polled?.ok ? (polled as unknown as CrewView) : null);

  if (!settings) return <Callout>{says('aio.eventNotSetUp')}</Callout>;
  if (!view) return polled ? <ReplyLine reply={polled} /> : <h1 className="sr-only">Crew</h1>;

  const save = async (setup: CrewSetup, words: string | null, names?: { names: Record<string, string>; namesFrom: Record<string, string> }) => {
    const before = view.setup;
    const r = await act.run('/api/crew/setup', { setup, from: before, ...names });
    if (!r.ok) return r;
    const next = r as unknown as CrewView;
    show(next);
    if (!names) setUndo(before && words && next.setup && r.changed !== false ? { words, setup: before, after: next.setup } : null);
    act.clear();
    return r;
  };

  // An event setting: the Event page has the same one, under Scoring.
  const saveFoulRecord = async (value: CrewView['foulRecord']) => {
    const r = await act.run('/api/event/rules', { changes: [{ key: FOUL_RECORD, value, from: view.foulRecord }] });
    if (!r.ok) return;
    show({ ...view, foulRecord: value });
    setUndo(null);
    act.clear();
  };

  const setup = view.setup;
  if (!setup)
    return (
      <div className="crew">
        <h1 className="sr-only">Crew</h1>
        <section className="crew-none">
          <Icon name="teams" size={72} />
          <h2>No crew is set up</h2>
          <p>Scoring works as before. With a crew, each referee has a tablet, and the head referee sends each result to the desk.</p>
          <button type="button" className="btn primary" disabled={act.busy} onClick={() => setStarting(true)}>
            Start with the full crew
          </button>
        </section>
        {starting ? (
          <Modal
            title="Start with the full crew?"
            onClose={() => setStarting(false)}
            actions={
              <>
                <button type="button" className="btn" onClick={() => setStarting(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    setStarting(false);
                    void save(view.starting, null);
                  }}
                >
                  Yes, set up the crew
                </button>
              </>
            }
          >
            <p>This cannot be undone. The event then has a crew for good.</p>
            <p>You can still change the places, and move the head referee job to the desk.</p>
          </Modal>
        ) : null}
        <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} onRetry={act.retry} />
      </div>
    );

  const fieldIds = settings.fields.map((f) => f.fieldId);
  const sideIds = pack ? [...new Set(view.starting.fields.flatMap((f) => [...f.places, ...f.scorers].flatMap((p) => p.sides)).filter((s) => s !== 'field'))] : [];
  const check = (s: CrewSetup) => (pack ? crewSetupProblems(s, { programId: settings.programId ?? '', pack, sideIds, fieldIds }) : []);
  const presets = pack ? crewPresets(settings.programId ?? '', pack, sideIds, fieldIds) : [];
  const preset = presetOf(setup, presets);
  const deskOnly = isDeskOnly(setup);
  const { countOnlyAllowed } = view;
  const each = mostScorersEach(settings.programId ?? '') > 1 ? scorersEach(setup) : null;
  const change = (next: CrewSetup, words: string) => void save(next, words);

  return (
    <div className="crew">
      <h1 className="sr-only">Crew</h1>
      <div className="crew-rows">
        <Row title="Crew" sub={deskOnly ? 'One person, no tablets' : 'Referees and scorers on each field'}>
          <Pick label="Crew" value={preset} options={presets} disabled={act.busy} onPick={(id) => change(withPreset(setup, presets.find((p) => p.id === id)!), `Crew ${presets.find((p) => p.id === preset)?.label ?? 'as it was'}`)} />
        </Row>
        {each ? (
          <Row title="Scorers for each alliance" sub={each === 2 ? 'The head referee picks where the two differ' : 'With 2, OpenArena shows where they differ'}>
            <Pick
              label="Scorers for each alliance"
              value={String(each) as '1' | '2'}
              disabled={act.busy}
              options={[{ id: '1', label: '1' }, { id: '2', label: '2' }]}
              onPick={(n) => change({ ...setup, fields: withScorers(setup.fields, n === '2' ? 2 : 1) }, n === '2' ? '1 scorer each' : '2 scorers each')}
            />
          </Row>
        ) : null}
        <Row title="Head referee" locked={deskOnly} sub={deskOnly ? 'Set by desk only' : undefined}>
          <Pick
            label="Head referee"
            value={setup.headReferee}
            disabled={act.busy || deskOnly}
            options={[{ id: 'tablet', label: 'On a tablet' }, { id: 'desk', label: 'At the desk' }]}
            onPick={(headReferee) => change({ ...setup, headReferee }, headReferee === 'desk' ? 'Head referee on a tablet' : 'Head referee at the desk')}
          />
        </Row>
        <Row title="Counting" sub="No counter is set up">
          <Pick label="Counting" value={setup.counting} options={[{ id: 'byHand', label: 'By hand' }, { id: 'automatic', label: 'Automatic', off: 'No counter is set up.' }]} disabled={act.busy} onPick={() => {}} />
        </Row>
        {deskOnly ? (
          <Row title="Tablets" locked sub="Set by desk only">
            <b className="crew-word">None needed</b>
          </Row>
        ) : (
          <Row title="A tablet is missing">
            <Pick
              label="A tablet is missing"
              value={setup.missingTablet}
              disabled={act.busy}
              options={[{ id: 'doNotStart', label: 'Do not start' }, { id: 'askDesk', label: 'Ask the desk' }]}
              onPick={(missingTablet) => change({ ...setup, missingTablet }, missingTablet === 'askDesk' ? 'Do not start' : 'Ask the desk')}
            />
          </Row>
        )}
        <Row title="Foul record" locked={view.foulRecordLocked} sub={view.foulRecordLocked ? 'Locked since the first match was loaded' : countOnlyAllowed ? 'Locks at the first load, practice too' : 'This program saves every detail'}>
          <Pick
            label="Foul record"
            value={view.foulRecord}
            disabled={act.busy || view.foulRecordLocked}
            options={[{ id: 'full', label: 'Full details' }, { id: 'countOnly', label: 'Count only', ...(countOnlyAllowed ? {} : { off: 'This program saves the full details of each foul.' }) }]}
            onPick={(value) => void saveFoulRecord(value)}
          />
        </Row>
        <Row title="Head referee PIN" sub="For cards, and to use another tablet">
          <div className="crew-pin">
            <b className={`crew-word ${view.pinSet ? 'ok' : 'warn'}`}>{view.pinSet ? 'Set' : 'Not set'}</b>
            <MainOnly>
              <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setPin(true)}>
                {view.pinSet ? 'Change the PIN' : 'Set the PIN'}
              </button>
            </MainOnly>
          </div>
        </Row>
      </div>
      {check(setup).map((p) => (
        <Callout key={p} kind="err">
          {p}
        </Callout>
      ))}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} onRetry={act.retry} />
      <div className="crew-saved">
        <p>
          <b>
            <Icon name="check" size={20} /> {act.busy ? 'Saving' : 'Saved'}
          </b>
          <small>Can change between matches. When a match is over, the review can move to the desk.</small>
        </p>
        {undo && JSON.stringify(undo.after) === JSON.stringify(setup) ? (
          <button type="button" className="btn" disabled={act.busy} onClick={() => void save(undo.setup, null)}>
            <Icon name="undo" size={18} /> {`Undo: back to ${undo.words}`}
          </button>
        ) : null}
      </div>
      {deskOnly ? null : view.fields.map((f) => <FieldCrew key={f.fieldId} field={f} many={view.fields.length > 1} onNames={(names, namesFrom) => save(setup, null, { names, namesFrom })} onTurned={(rotation) => show({ ...view, fields: view.fields.map((x) => (x.fieldId === f.fieldId ? { ...x, rotation } : x)) })} />)}
      {pin ? <PinDialog set={view.pinSet} onClose={closePin} /> : null}
    </div>
  );
}

const headLine = (h: HeadJob) => (h.mode === 'desk' ? { text: 'AT THE DESK', tone: 'ok' as const } : h.holder === 'nobody' ? { text: 'NOBODY HAS THE JOB YET', tone: 'off' as const } : seatWords(h));

/** One field: every tablet with its link and its join code, then who stands where, now and next. */
function FieldCrew({ field, many, onNames, onTurned }: { field: Field; many: boolean; onNames: (names: Record<string, string>, from: Record<string, string>) => Promise<Reply>; onTurned: (rotation: Field['rotation']) => void }) {
  const act = useAction();
  const [join, setJoin] = useState<{ seat: JoinSeat; path: string } | null>(null);
  /** The names being typed; null while they are not edited. A poll never changes them. */
  const [names, setNames] = useState<Record<string, string> | null>(null);
  /** The names when the typing began. */
  const [namesFrom, setNamesFrom] = useState<Record<string, string>>({});
  const saveNames = async () => {
    // Only the ones typed here: another desk may have typed the others.
    const mine = Object.keys(names!).filter((id) => names![id] !== namesFrom[id]);
    const pick = (all: Record<string, string>) => Object.fromEntries(mine.map((id) => [id, all[id] ?? '']));
    const r = await onNames(pick(names!), pick(namesFrom));
    if (r.ok) return setNames(null);
    if (r.code !== 'crewChanged') return;
    const now = Object.fromEntries(field.referees.map((f) => [f.refereeId, (r.names as Record<string, string> | undefined)?.[f.refereeId] ?? '']));
    setNames({ ...now, ...pick(names!) });
    setNamesFrom(now);
  };
  /** The working tablet somebody wants to free. */
  const [freeing, setFreeing] = useState<SeatView | null>(null);
  const closeFreeing = useCallback(() => setFreeing(null), []);
  const free = (seatId: string) => act.run('/api/crew/free', { seatId }).then(() => setFreeing(null));
  const closeJoin = useCallback(() => setJoin(null), []);
  const seats = field.seats.filter((s) => s.role !== 'headReferee');
  const head = headLine(field.head);
  const show = async (seat: SeatView) => {
    const r = await act.run('/api/crew/link', { seatId: seat.seatId });
    if (r.ok && typeof r.path === 'string') setJoin({ seat, path: r.path });
  };
  const turn = async (patch: Partial<Field['rotation']>) => {
    const rotation = { ...field.rotation, ...patch };
    if ((await act.run('/api/crew/rotation', { fieldId: field.fieldId, ...rotation, from: field.rotation })).ok) onTurned(rotation);
  };
  const move = (kind: 'qualification' | 'playoff', by: number) => void turn({ [kind]: field.rotation[kind] + by });
  const mayMove = field.head.mode === 'desk' || field.head.holder === 'you';
  const where = (list: Field['now'], refereeId: string) => list.find((p) => p.refereeId === refereeId)?.label ?? 'REST';
  return (
    <section className="crew-field">
      <header>
        <h2>{many ? `Tablets, ${field.label}` : 'Tablets'}</h2>
        {field.referees.length > 0 ? (
          names ? (
            <Settle on="names">
              <button type="button" className="btn" onClick={() => setNames(null)}>
                Cancel
              </button>
              <button type="button" className="btn primary" onClick={() => void saveNames()}>
                Save the names
              </button>
            </Settle>
          ) : (
            <button type="button" className="btn" onClick={() => {
                const now = Object.fromEntries(field.referees.map((r) => [r.refereeId, r.name ?? '']));
                setNames(now);
                setNamesFrom(now);
              }}>
              Edit names
            </button>
          )
        ) : null}
      </header>
      <div className="crew-seats">
        <div className="crew-seat" data-tone={head.tone}>
          <h3>HEAD REFEREE</h3>
          <span>{head.text}</span>
          {field.head.mode === 'tablet' ? (
            <button type="button" className="btn" onClick={() => setJoin({ seat: { label: 'HEAD REFEREE', role: 'headReferee', seatId: 'headReferee' }, path: `/s/ref/${many ? `?field=${encodeURIComponent(field.fieldId)}` : ''}` })}>
              <Icon name="qr" size={16} /> {field.head.link === 'lost' ? 'Use another tablet' : 'Open on a tablet'}
            </button>
          ) : null}
        </div>
        {seats.map((s) => {
          const w = seatWords(s);
          return (
            <div key={s.seatId} className="crew-seat" data-tone={w.tone}>
              <h3>{s.label}</h3>
              {names && s.role === 'referee' ? <input className="input" aria-label={`Name for ${s.label}`} maxLength={40} value={names[s.seatId] ?? ''} onChange={(e) => setNames({ ...names, [s.seatId]: e.target.value })} /> : <span>{s.name ? `${s.name}, ${w.text}` : w.text}</span>}
              <button type="button" className="btn" disabled={act.busy} aria-haspopup="dialog" onClick={() => void show(s)}>
                <Icon name="qr" size={16} /> Join code
              </button>
              {s.link !== 'never' ? (
                <button type="button" className="btn small" disabled={act.busy || (s.link === 'here' && Boolean(field.closed))} title={s.link === 'here' && field.closed ? 'This tablet works. Free it after the match.' : 'Another tablet can join in its place.'} aria-haspopup={s.link === 'here' ? 'dialog' : undefined} onClick={() => (s.link === 'here' ? setFreeing(s) : void free(s.seatId))}>
                  Free
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} onRetry={act.retry} />
      {field.now.length > 0 ? (
        <>
          <header>
            <h2>Who stands where</h2>
            {field.closed ? <small>{field.closed}</small> : null}
          </header>
          <div className="crew-turns">
            <table>
              <thead>
                <tr>
                  <th>Referee</th>
                  <th>Now</th>
                  <th>{field.next ? `Next, ${field.next.inMatches === 1 ? 'after this match' : `in ${field.next.inMatches} matches`}` : 'Next'}</th>
                </tr>
              </thead>
              <tbody>
                {field.referees.map((r, i) => (
                  <tr key={r.refereeId}>
                    <td>{r.name ?? `REFEREE ${i + 1}`}</td>
                    <td>{where(field.now, r.refereeId)}</td>
                    <td>{field.next ? where(field.next.places, r.refereeId) : 'STAYS'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="crew-moves">
              {(['qualification', 'playoff'] as const).map((kind) => (
                <div key={kind}>
                  <small>{kind === 'qualification' ? 'Qualification: referees move' : 'Playoffs: referees move'}</small>
                  <b>{moveWords(field.rotation[kind])}</b>
                  {mayMove ? (
                    <span>
                      <button type="button" className="btn" aria-label="Fewer matches" disabled={act.busy || field.rotation[kind] <= 0} onClick={() => move(kind, -1)}>
                        <Icon name="minus" size={14} />
                      </button>
                      <button type="button" className="btn" aria-label="More matches" disabled={act.busy || field.rotation[kind] >= 20} onClick={() => move(kind, 1)}>
                        <Icon name="plus" size={14} />
                      </button>
                    </span>
                  ) : null}
                </div>
              ))}
              {field.now.length > 2 ? (
                <div>
                  <small>Direction, seen with the scoring table in front</small>
                  <b>{moveOrder(field.now, field.rotation.direction)}</b>
                  {mayMove ? (
                    <span>
                      <Settle on={field.rotation.direction}>
                        <button type="button" className="btn" disabled={act.busy} onClick={() => void turn({ direction: field.rotation.direction === 'counterclockwise' ? 'clockwise' : 'counterclockwise' })}>
                          Turn it around
                        </button>
                      </Settle>
                    </span>
                  ) : null}
                </div>
              ) : null}
              {mayMove ? null : <p>The head referee changes this on their tablet.</p>}
            </div>
          </div>
        </>
      ) : null}
      {freeing ? (
        <Modal
          title={`Free ${freeing.label}?`}
          busy={act.busy}
          onClose={closeFreeing}
          actions={
            <>
              <button type="button" className="btn" disabled={act.busy} onClick={closeFreeing}>
                Cancel
              </button>
              <button type="button" className="btn primary" disabled={act.busy || Boolean(field.closed)} onClick={() => void free(freeing.seatId)}>
                Free it
              </button>
            </>
          }
        >
          <p>This tablet is working now. It stops at once and needs a new join code.</p>
        </Modal>
      ) : null}
      {join ? <JoinDialog seat={join.seat} path={join.path} onClose={closeJoin} /> : null}
    </section>
  );
}

type JoinSeat = { seatId: string; role: SeatView['role']; label: string };

/** The join code of one tablet. It opens that place only, and stops when it is used or canceled. */
function JoinDialog({ seat, path, onClose }: { seat: JoinSeat; path: string; onClose: () => void }) {
  const { desk, go } = useDesk();
  const act = useAction();
  const base = (desk.lan?.endpoints ?? []).find((e) => e.listening)?.url ?? null;
  const url = base ? `${base.replace(/\/$/, '')}${path}` : null;
  const head = seat.role === 'headReferee';
  return (
    <Modal
      title={head ? 'Head referee tablet' : `Join as ${seat.label}`}
      onClose={onClose}
      actions={
        <>
          {head ? null : (
            <button type="button" className="btn" disabled={act.busy} onClick={() => void act.run('/api/crew/link/cancel', { seatId: seat.seatId }).then((r) => r.ok && onClose())}>
              Stop this code
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {url ? (
        <div className="crew-qr">
          <QrCode text={url} label={`Join code for ${seat.label}`} />
          <p>{head ? 'Scan it with the new tablet, sign in, and type the head referee PIN.' : 'Scan it with the tablet of this place.'}</p>
          {head ? (
            <span className="mono">
              <UrlText url={url} />
            </span>
          ) : null}
        </div>
      ) : (
        <Callout kind="warn">
          <p>{says('net.loopbackOnly')}</p>
          <button type="button" className="btn" onClick={() => go('displays')}>
            Go to Displays
          </button>
        </Callout>
      )}
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
    </Modal>
  );
}

export function PinDialog({ set, onClose }: { set: boolean; onClose: () => void }) {
  const act = useAction();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const box = (label: string, value: string, onChange: (v: string) => void, digits = true) => (
    <label className="aio-field">
      <span>{label}</span>
      <input className="input" type="password" autoComplete="off" inputMode={digits ? 'numeric' : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
  return (
    <Modal
      title={set ? 'Change the head referee PIN' : 'Set the head referee PIN'}
      busy={act.busy}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" disabled={act.busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={act.busy || !pin || !again || !code} onClick={() => void act.run('/api/crew/pin', { pin, confirm: again, code }).then((r) => r.ok && onClose())}>
            Save the PIN
          </button>
        </>
      }
    >
      <p>Give it to the head referee only. It is saved scrambled on this computer, never in the event.</p>
      <div className="crew-pins">
        {box('New PIN', pin, setPin)}
        {box('New PIN again', again, setAgain)}
        {box('Admin code', code, setCode, false)}
      </div>
      <ReplyLine reply={act.reply && !act.reply.ok ? act.reply : null} />
    </Modal>
  );
}
