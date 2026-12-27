import { PRODUCT_NAME, PRODUCT_TAGLINE, REPO_URL, modeBadge } from '@openarena/domain';
import { SCHEMA_VERSION } from '@openarena/event-log';
import { useDesk } from '../desk.js';
import { fieldSystemLabel } from '../lib/labels.js';
import { Endorsement, OpenArenaMark } from '../shell/brand.js';
import { PageHeader } from '../shell/AdminGate.js';
import { useSecondDesk } from '../shell/MainOnly.js';
import { Card, CopyPath } from '../shell/pageKit.js';
import type { PageProps } from './index.js';

/** FIRST's own disclaimer, word for word as FIRST asks it to be used. */
export const FIRST_DISCLAIMER =
  'FIRST®, FIRST® Robotics Competition, and FIRST® Tech Challenge, are registered trademarks of FIRST® (www.firstinspires.org) which is not overseeing, involved with, or responsible for this activity, product, or service.';

export function AboutPage(_props: PageProps) {
  const { desk } = useDesk();
  const second = useSecondDesk();
  const platform = navigator.userAgent.includes('Windows') ? 'Windows' : navigator.userAgent.includes('Mac') ? 'macOS' : navigator.userAgent.includes('Linux') ? 'Linux' : 'Unknown';
  return (
    <>
      <PageHeader title="About" />
      <Card title="This version">
        <div className="about-head">
          <div className="about-tile" aria-hidden="true">
            <OpenArenaMark />
          </div>
          <div className="col" style={{ gap: 2 }}>
            <span className="about-name">{PRODUCT_NAME}</span>
            <span style={{ color: 'var(--text-2)' }}>{PRODUCT_TAGLINE}</span>
            <span className="mono muted" style={{ fontSize: 'var(--t-small)' }}>
              {desk.version}
            </span>
          </div>
        </div>
        <dl className="kv" style={{ marginTop: 20 }}>
          <dt>Platform</dt>
          <dd className="mono">{window.openarena?.desktop ? `${platform}, desktop app` : `${platform}, browser`}</dd>
          <dt>Log format</dt>
          <dd className="mono">{SCHEMA_VERSION} (draft)</dd>
          <dt>{second ? 'Address on the OpenArena computer' : 'Address on this computer'}</dt>
          <dd className="mono">{desk.lan.loopbackUrl}</dd>
          <dt>Field system</dt>
          <dd className="mono">{desk.event?.fieldSystemMode === 'linked' ? modeBadge('linked', fieldSystemLabel(desk, desk.event.fieldSystemSource)) : 'None (all-in-one)'}</dd>
          {desk.event?.hostName ? (
            <>
              <dt>Hosted by</dt>
              <dd>{desk.event.hostName}</dd>
            </>
          ) : null}
          <dt>Data folder</dt>
          <dd>
            {desk.dataDir ? <CopyPath path={desk.dataDir} label="Copy the data folder path" /> : 'On the OpenArena computer'}
          </dd>
          <dt>Source code</dt>
          <dd className="mono">{REPO_URL}</dd>
        </dl>
        <h3 className="about-h">Third-party notices</h3>
        <p>
          OpenArena is licensed under the Apache License 2.0. It bundles the Archivo, Inter, and Spline Sans Mono typefaces under the SIL Open Font License 1.1, and React, React DOM,
          ws, and the Electron runtime under the MIT License. The full list is in THIRD-PARTY-NOTICES.md, which ships with the app.
        </p>
        <h3 className="about-h">Trademarks</h3>
        <blockquote className="about-quote">{FIRST_DISCLAIMER}</blockquote>
        <div className="about-foot">
          <Endorsement link />
        </div>
      </Card>
    </>
  );
}

