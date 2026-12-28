// What the control page and the wall share: the state, once a second, and the buttons.

export const byId = (id) => document.getElementById(id);

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export async function act(action, value) {
  try {
    const r = await fetch('/sim/do', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, value }) });
    const answer = await r.json();
    return answer.ok ? '' : answer.says;
  } catch {
    return 'The simulator does not answer.';
  }
}

/** A time as the event's own screens show it. The event has a time zone of its own. */
export const timeAt = (ms, timeZone, length) => new Date(ms).toLocaleTimeString('en-GB', { timeZone }).slice(0, length);

export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** What happens now, in one line. */
export function nowLine(s) {
  if (s.finished) return 'The day is over';
  if (s.live) return s.live.hurried ? `${s.live.title}, cut short` : `${s.live.title}, ${clock(s.live.second)} of ${clock(s.live.length)}`;
  return s.pace.waiting?.label ?? s.step?.title ?? '';
}

export function follow(draw) {
  const look = async () => {
    try {
      const r = await fetch('/sim/state', { cache: 'no-store' });
      draw(await r.json());
      byId('lost').hidden = true;
    } catch {
      byId('lost').hidden = false;
    }
    setTimeout(look, 500);
  };
  void look();
}
