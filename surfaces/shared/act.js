// @ts-check
/**
 * Signed-in calls for the working surfaces (scorer tablet, head referee
 * panel). The session lives in an HttpOnly cookie the core sets; the code is
 * sent once, in a POST body, and never stored on the device.
 */

/**
 * @typedef {{ status: number, ok: boolean, says?: string, problems?: string[], [key: string]: any }} Reply
 */

/** Whether a request ended because its answer did not come in time. @param {unknown} err */
const isLate = (err) => /** @type {any} */ (err)?.name === 'AbortError';

/** @param {Response} res @returns {Promise<Reply>} */
async function read(res) {
  /** @type {any} */
  let body = {};
  try {
    body = await res.json();
  } catch (err) {
    // The answer broke off: it says nothing.
    if (isLate(err)) throw err;
    body = {};
  }
  return { ...body, status: res.status, ok: res.ok && body.ok !== false };
}

/** How long a read may go unanswered. On a link that went silent a request never fails on its own. */
export const READ_MS = 4000;

/** How long an action may go unanswered: longer, since the core may still be doing it. */
const ACT_MS = 10_000;
/** After many wrong ones the core keeps a PIN or a code up to 50 s for its turn. */
const CODE_MS = 65_000;

/**
 * Sends a request and reads its answer, and throws after `ms` with no answer.
 * A timer that fires late means the device slept, so the request gets its full time again.
 * @template T
 * @param {string} path @param {RequestInit} init @param {number} ms @param {(res: Response) => Promise<T>} take @returns {Promise<T>}
 */
export async function fetchWithin(path, init, ms, take) {
  const stop = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const wait = () => {
    const due = performance.now() + ms;
    timer = setTimeout(() => (performance.now() - due > 2000 ? wait() : stop.abort()), ms);
  };
  wait();
  try {
    return await take(await fetch(path, { ...init, signal: stop.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/** @param {string} path @param {RequestInit} init @param {number} ms @returns {Promise<Reply>} */
async function ask(path, init, ms) {
  try {
    return await fetchWithin(path, init, ms, read);
  } catch (err) {
    return { status: 0, ok: false, says: 'OpenArena did not answer.', ...(isLate(err) ? { late: true } : {}) };
  }
}

/** @param {string} path @returns {Promise<Reply>} */
export function get(path) {
  return ask(path, { credentials: 'same-origin', cache: 'no-store' }, READ_MS);
}

/** @param {string} path @param {unknown} [body] @param {boolean} [keep] it goes on when the page closes @returns {Promise<Reply>} */
export async function post(path, body = {}, keep = false) {
  const typed = /** @type {any} */ (body);
  const r = await ask(path, { method: 'POST', keepalive: keep, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, typeof (typed?.pin ?? typed?.code) === 'string' ? CODE_MS : ACT_MS);
  return r.late ? { status: 0, ok: false, says: 'OpenArena did not answer. It is not known whether this worked. Look at the page before you press again.' } : r;
}

/**
 * Builds a sign-in form in `el` for the given roles; calls `done` once signed in.
 * @param {HTMLElement} el
 * @param {Array<[string, string]>} roles value and label pairs
 * @param {(role: string) => void} done gets the role that signed in
 * @param {string} [title] the heading; a station tablet names its station in it
 * @param {boolean} [ask] no role is picked before the person says one
 */
export function signInForm(el, roles, done, title = 'Sign in', ask = false) {
  el.replaceChildren();
  const form = document.createElement('form');
  form.className = 'fs-signin';
  const h = document.createElement('h1');
  h.textContent = title;
  let role = ask ? '' : (roles[0]?.[0] ?? '');
  const picks = document.createElement('div');
  picks.className = 'fs-roles';
  const buttons = roles.length === 1 ? [] : roles.map(([value, label]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('aria-pressed', String(value === role));
    b.addEventListener('click', () => {
      role = value;
      for (const x of buttons) x.setAttribute('aria-pressed', String(x === b));
      input.focus();
    });
    return b;
  });
  picks.append(...buttons);
  const input = document.createElement('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.placeholder = 'Admin code';
  const button = document.createElement('button');
  button.type = 'submit';
  button.textContent = 'Sign in';
  const line = document.createElement('p');
  form.append(h, ...(buttons.length ? [picks] : []), input, button, line);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!role) {
      line.textContent = 'Say who you are first.';
      return;
    }
    button.disabled = true;
    line.textContent = 'Checking the code.';
    const as = role;
    const r = await post('/api/session/sign-in', { role: as, code: input.value });
    input.value = '';
    button.disabled = false;
    if (r.ok) {
      // Sent with Enter or Go, the box still has the focus, and a page never redraws under a box in use.
      input.blur();
      done(as);
    } else line.textContent = r.says ?? 'That did not work.';
  });
  el.append(form);
  input.focus();
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, string>} [attrs]
 * @param {Array<Node | string>} [children]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}
