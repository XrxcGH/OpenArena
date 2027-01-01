import { useEffect, useState, type ReactNode } from 'react';
import { FIELD_STATION_SIDE, says } from '@openarena/domain';
import { useDesk } from '../desk.js';
import { JOIN_GROUPS, joinTargets, stationSides, type JoinTarget } from '../lib/joinTargets.js';
import { loadScreenChoices, openSurface, type ScreenChoice } from '../lib/openSurface.js';
import { printRequest, printTabUrl } from '../lib/printTab.js';
import { PageHeader } from '../shell/AdminGate.js';
import { Modal } from '../shell/Modal.js';
import { DialogStopAll } from '../shell/FieldKeys.js';
import { Callout, UrlText } from '../shell/pageKit.js';
import { notify } from '../shell/toast.js';
import { get } from './allinone/client.js';
import { QrCode } from './Displays.js';
import type { PageProps } from './index.js';
import './Join.css';

/** One QR code per screen, station, and tablet role on the event network. Codes never go in an address. */
export function JoinPage({ state }: PageProps) {
  const { desk, go, matchRunning } = useDesk();
  const listening = desk.lan.endpoints.filter((e) => e.listening);
  const [printing] = useState(() => printRequest());
  const [address, setAddress] = useState<string | null>(printing?.address ?? null);
  const fields = state.event.settings?.fields ?? [];
  const [fieldId, setFieldId] = useState<string>(printing?.fieldId ?? '');
  const [screenName, setScreenName] = useState(printing?.name ?? '');
  const [stations, setStations] = useState<string[]>([]);
  const [fieldScorer, setFieldScorer] = useState(false);
  const [shown, setShown] = useState<number | null>(null);
  // Displays a screen can open full screen on (desktop app only; the one holding this window is left out).
  const [choices, setChoices] = useState<ScreenChoice[]>([]);
  const [displayId, setDisplayId] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadScreenChoices().then((c) => {
      if (!cancelled) setChoices(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const savePdf = typeof window === 'undefined' ? undefined : window.openarena?.desktop?.savePdf;
  const packId = state.event.settings?.seasonPackId ?? null;
  useEffect(() => {
    let cancelled = false;
    void get('/api/pack').then((r) => {
      const pack = r.ok ? (r.pack as { stations?: unknown } | null) : null;
      if (!cancelled) setStations(Array.isArray(pack?.stations) ? (pack.stations as unknown[]).filter((s): s is string => typeof s === 'string') : []);
      // A field scorer station exists when the pack has field-wide entries the scorers make, like the core's defaultStations.
      const fields = (pack as { scoringSchema?: { fields?: Array<{ scope?: string; entry?: string }> } } | null)?.scoringSchema?.fields ?? [];
      if (!cancelled) setFieldScorer(fields.some((f) => f.scope === 'field' && f.entry !== 'headReferee'));
    });
    return () => {
      cancelled = true;
    };
  }, [packId]);

  const endpoint = listening.find((e) => e.address === address) ?? listening[0] ?? null;
  const field = fields.length > 1 ? fieldId || fields[0]!.fieldId : null;
  const custom = (state.event.settings?.scorerStations ?? []).map((s) => s.stationId);
  const scorers = custom.length > 0 ? custom : [...stationSides(stations), ...(fieldScorer ? [FIELD_STATION_SIDE] : [])];
  // With a crew, a scorer joins with a code from Crew. The plain scorer codes are for an event without one.
  const crewed = Boolean(state.crew?.setup);
  const codes = crewed ? [] : scorers;
  const toCrew = crewed ? (
    <p className="hint">
      {'Scorer tablets join with a code from the Crew page. '}
      <button type="button" className="btn small" onClick={() => go('crew')}>
        Go to Crew
      </button>
    </p>
  ) : null;
  const targets = endpoint ? joinTargets(endpoint.url, stations, field, codes, screenName) : [];
  const picked = choices.find((c) => c.id === displayId) ?? null;
  const openLabel = picked ? `Open on ${picked.label}` : 'Open here';
  const openHere = (t: JoinTarget) =>
    void openSurface(t.path, picked?.id ?? null).then((said) => {
      if (said) notify(said, 'err');
    });
  const screenPicker =
    choices.length > 0 ? (
      <label className="join-control">
        <span className="label">Open screens on</span>
        <select className="select" value={picked ? String(picked.id) : ''} onChange={(e) => setDisplayId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">A window here</option>
          {choices.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {`${c.label}, ${c.width} by ${c.height}, full screen`}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  // The desk lists a screen under its name. Only what the core takes as a name can be typed.
  const nameBox = (
    <label className="join-control">
      <span className="label">Screen name (optional)</span>
      <input className="input" value={screenName} maxLength={24} placeholder="Gym left" onChange={(e) => setScreenName(e.target.value.replace(/[^\p{L}\p{N} _-]/gu, ''))} />
    </label>
  );

  return (
    <div className="join">
      <PageHeader title="Join codes" sub={endpoint ? 'Scan a code with a tablet or phone camera to open that screen. The first time, follow the certificate steps on the Displays page.' : 'Open a screen on this computer. Codes for tablets show after you pick a network.'} />
      {!endpoint ? (
        <Callout>
          <p>{says('net.loopbackOnly')}</p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => go('displays')}>
              Go to Displays
            </button>
          </div>
        </Callout>
      ) : null}
      {!endpoint ? (
        <>
          <h2 className="join-section">On this computer</h2>
          <p className="hint">Open a screen here for a TV on this computer. Tablets need the event network.</p>
          <div className="join-controls">
            {nameBox}
            {screenPicker}
          </div>
          <div className="join-grid">
            {joinTargets(desk.lan.loopbackUrl ?? '/', stations, field, codes, screenName).map((t) => (
              <JoinCard key={t.id} target={t} qr={false} openLabel={openLabel} onOpen={() => openHere(t)} />
            ))}
          </div>
          {toCrew}
        </>
      ) : (
        <>
          <div className="join-controls">
            {listening.length > 1 ? (
              <label className="join-control">
                <span className="label">Network</span>
                <select className="select" value={endpoint.address} onChange={(e) => setAddress(e.target.value)}>
                  {listening.map((e) => (
                    <option key={e.address} value={e.address}>
                      {e.address}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {fields.length > 1 ? (
              <label className="join-control">
                <span className="label">Field</span>
                <select className="select" value={field ?? ''} onChange={(e) => setFieldId(e.target.value)}>
                  {fields.map((f) => (
                    <option key={f.fieldId} value={f.fieldId}>
                      {f.label || `Field ${f.fieldId}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {nameBox}
            {screenPicker}
            <span className="spacer" />
            {/* A print window blocks the page, and Stop All with it, so the desktop app saves a PDF and a browser prints from another tab. */}
            {savePdf ? (
              <button type="button" className="btn" onClick={() => void savePdf('join-codes.pdf')}>
                Save a PDF to print
              </button>
            ) : !printing ? (
              <button type="button" className="btn" title="Opens these codes in another tab to print, so Stop All keeps working here." onClick={() => window.open(printTabUrl(endpoint.address, field, screenName.trim()), '_blank', 'noopener')}>
                Open a tab to print
              </button>
            ) : (
              <button type="button" className="btn" disabled={matchRunning} title={matchRunning ? 'Print after this match ends.' : undefined} onClick={() => window.print()}>
                Print
              </button>
            )}
            <button type="button" className="btn primary" disabled={targets.length === 0} onClick={() => setShown(0)}>
              Show one at a time
            </button>
          </div>

          <h2 className="join-section">First, on each tablet</h2>
          <div className="join-grid">
            <JoinCard target={{ id: 'cert', group: 'screens', title: 'Trust the certificate', purpose: 'Steps for each device are on the Displays page.', url: `${endpoint.url}cert/openarena-local-ca.cer`, path: '/cert/openarena-local-ca.cer' }}>
              <button type="button" className="btn small" onClick={() => go('displays')}>
                Go to Displays
              </button>
            </JoinCard>
          </div>

          {JOIN_GROUPS.map(({ group, title }) => {
            const list = targets.filter((t) => t.group === group);
            if (list.length === 0) return null;
            return (
              <div key={group}>
                <h2 className="join-section">{title}</h2>
                {group === 'tablets' ? toCrew : null}
                <div className="join-grid">
                  {list.map((t) => (
                    <JoinCard key={t.id} target={t} openLabel={openLabel} onOpen={() => openHere(t)} />
                  ))}
                </div>
              </div>
            );
          })}
          {stations.length === 0 ? <p className="hint">Pick a season on the Event page to get a code for each station.</p> : null}
          <p className="hint join-foot">
            {desk.secondDesk?.on
              ? 'Robot control opens only on this computer, and the operator view only here and on the second desk, so they have no join code.'
              : 'Robot control and the operator view open only on this computer, so they have no join code.'}
          </p>
        </>
      )}
      {shown !== null && targets.length > 0 ? <OneAtATime targets={targets} index={Math.min(shown, targets.length - 1)} onIndex={setShown} onClose={() => setShown(null)} /> : null}
    </div>
  );
}

/** One join code. qr false draws no code (this computer only). onOpen adds the Open button; the certificate card has none. */
function JoinCard({ target, children, qr = true, onOpen, openLabel = 'Open here' }: { target: JoinTarget; children?: ReactNode; qr?: boolean; onOpen?: () => void; openLabel?: string }) {
  return (
    <section className="card join-card">
      <div className="card-head">
        <h3 className="card-title truncate">{target.title}</h3>
      </div>
      <div className="card-body join-card-body">
        <p className="join-purpose">{target.purpose}</p>
        {qr ? <QrCode text={target.url} label={`QR code for ${target.title}`} /> : null}
        <span className="join-url mono">
          <UrlText url={target.url} />
        </span>
        <div className="join-card-actions">
          {onOpen ? (
            <button type="button" className="btn small primary" onClick={onOpen}>
              {openLabel}
            </button>
          ) : null}
          <button type="button" className="btn small" onClick={() =>
              void navigator.clipboard?.writeText(target.url).then(
                () => notify('Address copied.', 'ok'),
                () => notify('OpenArena could not copy the address. Select it and copy it by hand.', 'err'),
              )
            }>
            Copy address
          </button>
          {children}
        </div>
      </div>
    </section>
  );
}

function OneAtATime({ targets, index, onIndex, onClose }: { targets: JoinTarget[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const t = targets[index]!;
  const prev = () => onIndex((index - 1 + targets.length) % targets.length);
  const next = () => onIndex((index + 1) % targets.length);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <Modal
      title={t.title}
      asks="join"
      wide
      onClose={onClose}
      actions={
        <>
          <DialogStopAll />
          <span className="muted">
            {index + 1} of {targets.length}
          </span>
          <span className="spacer" />
          <button type="button" className="btn" onClick={prev}>
            Previous
          </button>
          <button type="button" className="btn primary" onClick={next}>
            Next
          </button>
        </>
      }
    >
      <div className="join-one">
        <p className="join-purpose">{t.purpose}</p>
        <QrCode text={t.url} label={`QR code for ${t.title}`} />
        <span className="join-url mono">
          <UrlText url={t.url} />
        </span>
      </div>
    </Modal>
  );
}
