import { afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../shared/client.js';

/** A stand-in WebSocket that only records the address it was opened on. */
class FakeSocket {
  static last: FakeSocket | null = null;
  constructor(readonly url: string) {
    FakeSocket.last = this;
  }
  addEventListener() {}
  send() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function socketUrl(location: Record<string, string>): string {
  vi.stubGlobal('location', location);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ meta: { lastSeq: 0 } }) }));
  connect({ onState: () => {} });
  return FakeSocket.last!.url;
}

describe('client.js names its surface on the socket', () => {
  it('sends the surface, station, and field', () => {
    expect(socketUrl({ protocol: 'http:', host: 'desk.test', pathname: '/s/timer/', search: '?station=red1&field=1' })).toBe('ws://desk.test/ws?surface=timer&station=red1&field=1');
  });

  it('the front page is front, and so is a location with no path', () => {
    expect(socketUrl({ protocol: 'http:', host: 'desk.test', pathname: '/', search: '' })).toBe('ws://desk.test/ws?surface=front');
    expect(socketUrl({ protocol: 'https:', host: 'desk.test' })).toBe('wss://desk.test/ws?surface=front');
  });
});
