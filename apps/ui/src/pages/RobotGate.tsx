/**
 * The Robot control page, gated on the event's program. A program that offers
 * robot control (FTC) gets the existing RobotPage untouched. One that does not
 * (FRC, table play) gets a plain not-offered page: no Stop All tile, no robot
 * tiles, no bench controls, and no poll of /api/robot. The event bar's stop
 * slot stays on every page either way.
 *
 * If a robot setting is somehow not off on such an event, the real page shows,
 * so the controls for a live link are never hidden.
 */

import { useDesk } from '../desk.js';
import { robotNotOffered, robotUiShown } from '../lib/program.js';
import { PageHeader } from '../shell/AdminGate.js';
import { MainOnly, useSecondDesk } from '../shell/MainOnly.js';
import { EmptyState } from '../shell/pageKit.js';
import type { PageProps } from './index.js';
import { RobotPage } from './Robot.js';

export function RobotNotOfferedPage() {
  const { desk } = useDesk();
  const text = robotNotOffered(desk);
  return (
    <>
      <PageHeader title="Robot control" sub="Not offered for this program." />
      <EmptyState icon="robot" title={text.title}>
        {text.body.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </EmptyState>
    </>
  );
}

export function RobotGatedPage(props: PageProps) {
  const { desk } = useDesk();
  const second = useSecondDesk();
  if (!robotUiShown(desk, props.state)) return <RobotNotOfferedPage />;
  // The event bar has Stop All, and Settings turns robot control off, on a second desk too.
  return second ? (
    <>
      <PageHeader title="Robot control" />
      <MainOnly>{null}</MainOnly>
    </>
  ) : (
    <RobotPage {...props} />
  );
}
