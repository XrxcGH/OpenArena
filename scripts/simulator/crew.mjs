// The crew's devices. Each one signs in and uses the core's own routes, as a
// tablet or the desk would. Nothing here writes to the event any other way.

export class Refused extends Error {}

export class Device {
  #cookies = new Map();
  #signingIn = null;
  constructor(name, { base, roles, code }) {
    Object.assign(this, { name, base, roles, code });
  }

  cookie() {
    return [...this.#cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async #send(method, path, body) {
    const cookie = this.cookie();
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i === pair.length - 1) this.#cookies.delete(pair.slice(0, i));
      else this.#cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await res.text();
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = { says: text.trim() };
    }
    return { ...answer, status: res.status, ok: res.ok && answer.ok !== false };
  }

  signIn() {
    this.#signingIn ??= (async () => {
      for (const role of this.roles) {
        const r = await this.#send('POST', '/api/session/sign-in', { role, code: this.code });
        if (!r.ok) throw new Refused(`${this.name} could not sign in: ${r.says}`);
      }
    })().finally(() => (this.#signingIn = null));
    return this.#signingIn;
  }

  /** Asks, and gives back whatever the core says. A device somebody signed out on the wall signs in again. */
  async ask(method, path, body) {
    const r = await this.#send(method, path, body);
    if (r.status !== 401 || this.roles.length === 0) return r;
    await this.signIn();
    return this.#send(method, path, body);
  }
  get(path) {
    return this.ask('GET', path);
  }
  post(path, body) {
    return this.ask('POST', path, body);
  }
  /** As post, but a no is an error of the simulation. */
  async must(path, body) {
    const r = await this.post(path, body);
    if (!r.ok) throw new Refused(`${this.name}, ${path}: ${[r.says, ...(r.problems ?? [])].join(' ')}`);
    return r;
  }
}
