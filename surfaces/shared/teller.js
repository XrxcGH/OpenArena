// @ts-check
/** A screen tells the core what it draws, for the desk: each change at once, and the same again every few seconds, so the desk knows that the screen still draws. */

export const AGAIN_MS = 4000;

/** @typedef {{ what: string, item?: number, turn?: string, from?: number }} Drawn */

/** @param {(msg: { t: 'shows' } & Drawn) => void} send @param {() => number} [clock] @returns {(drawn: Drawn) => void} */
export function teller(send, clock = () => performance.now()) {
  let last = '';
  let at = 0;
  return (drawn) => {
    const now = JSON.stringify(drawn);
    if (now === last && clock() - at < AGAIN_MS) return;
    last = now;
    at = clock();
    send({ t: 'shows', ...drawn });
  };
}
