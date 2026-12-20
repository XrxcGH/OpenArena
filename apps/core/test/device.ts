/** A tiny HTTP client with its own cookie jar: one per device. */
export class Device {
  cookies = new Map<string, string>();
  constructor(readonly base: () => string) {}
  #store(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  #cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async get(path: string): Promise<{ status: number; body: any; text: string }> {
    const res = await fetch(`${this.base()}${path}`, { headers: { cookie: this.#cookieHeader() } });
    this.#store(res);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: res.status, body, text };
  }
  async post(path: string, data: unknown = {}, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${this.base()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: this.#cookieHeader(), ...headers },
      body: JSON.stringify(data),
    });
    this.#store(res);
    return { status: res.status, body: await res.json() };
  }
}
