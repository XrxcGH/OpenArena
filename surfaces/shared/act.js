// @ts-check
/**
 * Signed-in calls for the working surfaces (scorer tablet, head referee
 * panel). The session lives in an HttpOnly cookie the core sets; the code is
 * sent once, in a POST body, and never stored on the device.
 */

/**
 * @typedef {{ status: number, ok: boolean, says?: string, problems?: string[], [key: string]: any }} Reply
 */

/** @param {Response} res @returns {Promise<Reply>} */
async function read(res) {
  /** @type {any} */
  let body = {};
  try {
    body = await res.json();
  } catch {
    body = {};
  }
  return { ...body, status: res.status, ok: res.ok && body.ok !== false };
}

/** How long a read may go unanswered. On a link that went silent a request never fails on its own. */
export const READ_MS = 4000;

/** How long an action may go unanswered: longer, since the core may still be doing it. */
const ACT_MS = 10_000;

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
  } catch {
    return { status: 0, ok: false, says: 'OpenArena did not answer.' };
  }
}

/** @param {string} path @returns {Promise<Reply>} */
export function get(path) {
  return ask(path, { credentials: 'same-origin', cache: 'no-store' }, READ_MS);
}

/** @param {string} path @param {unknown} [body] @returns {Promise<Reply>} */
export function post(path, body = {}) {
  return ask(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, ACT_MS);
}

/**
 * Builds a sign-in form in `el` for the given roles; calls `done` once signed in.
 * @param {HTMLElement} el
 * @param {Array<[string, string]>} roles value and label pairs
 * @param {() => void} done
 * @param {string} [title] the heading; a station tablet names its station in it
 */
export function signInForm(el, roles, done, title = 'Sign in') {
  el.replaceChildren();
  const form = document.createElement('form');
  form.className = 'fs-signin';
  const h = document.createElement('h1');
  h.textContent = title;
  const select = document.createElement('select');
  for (const [value, label] of roles) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    select.append(o);
  }
  const input = document.createElement('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.placeholder = 'Admin code';
  const button = document.createElement('button');
  button.type = 'submit';
  button.textContent = 'Sign in';
  const line = document.createElement('p');
  form.append(h, select, input, button, line);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    button.disabled = true;
    line.textContent = 'Checking the code.';
    const r = await post('/api/session/sign-in', { role: select.value, code: input.value });
    input.value = '';
    button.disabled = false;
    if (r.ok) {
      // Sent with Enter or Go, the box still has the focus, and a page never redraws under a box in use.
      input.blur();
      done();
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
