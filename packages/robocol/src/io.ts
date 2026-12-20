/**
 * Injected clock and datagram transport. Every Robocol module takes these,
 * so tests run deterministically on a fake clock and an in-memory network
 * with no sockets.
 */

export interface Clock {
  /** Monotonic milliseconds (may be fractional). */
  now(): number;
  /** Wall clock, Unix epoch milliseconds. Sent in heartbeats; it sets the hub's clock. */
  wallNow(): number;
}

export interface Endpoint {
  address: string;
  port: number;
}

export interface Transport {
  /** This side's own address and port. */
  readonly local: Endpoint;
  send(buf: Uint8Array, to: Endpoint): void;
  onMessage(handler: (buf: Uint8Array, from: Endpoint) => void): void;
  close(): void;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  wallNow: () => Date.now(),
};

/** A clock that moves only when a test moves it. */
export class FakeClock implements Clock {
  constructor(
    private mono = 0,
    private readonly wallBase = Date.UTC(2026, 11, 20, 17, 0, 0),
  ) {}

  now(): number {
    return this.mono;
  }

  wallNow(): number {
    return this.wallBase + Math.floor(this.mono);
  }

  set(ms: number): void {
    if (ms < this.mono) throw new RangeError('A monotonic clock never goes back.');
    this.mono = ms;
  }

  advance(ms: number): void {
    this.mono += ms;
  }
}

export function endpointKey(e: Endpoint): string {
  return `${e.address}:${e.port}`;
}
