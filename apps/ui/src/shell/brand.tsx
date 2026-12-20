import { GROUNDWORK_LINE, GROUNDWORK_URL } from '@openarena/domain';

/** The Groundwork mark: four bars, one color, never in a container. */
export const GROUNDWORK_MARK_PATHS = ['M50,18 V46', 'M5,46 H95', 'M20,64 H80', 'M35,82 H65'] as const;

export function GroundworkMark({ className = 'gw-mark', title }: { className?: string; title?: string }) {
  return (
    <svg className={className} viewBox="0 0 100 100" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} focusable="false">
      {title ? <title>{title}</title> : null}
      <g stroke="currentColor" strokeWidth="10" strokeLinecap="butt" fill="none">
        {GROUNDWORK_MARK_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** The endorsement line. A link only where a browser can follow it. */
export function Endorsement({ link = false }: { link?: boolean }) {
  const body = (
    <>
      <GroundworkMark />
      <span className="gw-endorse-line">{GROUNDWORK_LINE}</span>
    </>
  );
  return link ? (
    <a className="gw-endorse" href={GROUNDWORK_URL} target="_blank" rel="noreferrer" aria-label="A Groundwork Robotics project: groundworkrobotics.org, opens in your browser">
      {body}
    </a>
  ) : (
    <span className="gw-endorse">{body}</span>
  );
}
