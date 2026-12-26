/** A small relay in front of a core, for links that go silent but stay open. */

import { createServer, connect as dial, type AddressInfo, type Server, type Socket } from 'node:net';

/** Passes bytes both ways until `cut()`: from then on every open link, and every new one until `mend()`, drops all bytes in silence. */
export class Relay {
  dead = false;
  /** While set, the next link that asks for it goes silent, as an old connection a browser used again would. */
  swallow: string | null = null;
  #links = new Set<{ dead: boolean; ends: Socket[] }>();
  #server: Server;
  constructor(to: () => number) {
    this.#server = createServer((a) => {
      const link = { dead: this.dead, ends: [a, dial(to(), '127.0.0.1')] };
      const b = link.ends[1]!;
      this.#links.add(link);
      for (const [from, other] of [[a, b], [b, a]] as const) {
        from.on('data', (chunk) => {
          if (this.swallow && !link.dead && String(chunk).includes(this.swallow)) {
            this.swallow = null;
            link.dead = true;
          }
          if (!link.dead) other.write(chunk);
        });
        from.on('error', () => undefined);
        from.on('close', () => void (link.dead || other.destroy()));
      }
    });
  }
  async listen() {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
    return this;
  }
  get port() {
    return (this.#server.address() as AddressInfo).port;
  }
  cut() {
    this.dead = true;
    for (const l of this.#links) l.dead = true;
  }
  mend() {
    this.dead = false;
  }
  close() {
    for (const l of this.#links) for (const end of l.ends) end.destroy();
    this.#server.close();
  }
}
