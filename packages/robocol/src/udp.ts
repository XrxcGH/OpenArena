/**
 * A real UDP transport (Node `dgram`). EXPERIMENTAL: bind behavior on
 * Windows under Electron 33, and whether the Windows firewall passes the
 * Robot Controller's replies, are not yet confirmed (bench B2).
 *
 * Bound exclusively: if the port is taken, opening fails hard rather than
 * sharing it, because the Robot Controller always replies to port 20884.
 */

import { createSocket } from 'node:dgram';
import type { Endpoint, Transport } from './io.js';

export async function openUdpTransport(local: Endpoint): Promise<Transport> {
  const sock = createSocket({ type: 'udp4', reuseAddr: false });
  await new Promise<void>((resolve, reject) => {
    sock.once('error', reject);
    sock.bind({ address: local.address, port: local.port, exclusive: true }, () => {
      sock.off('error', reject);
      resolve();
    });
  });
  const bound = sock.address();
  let handler: (buf: Uint8Array, from: Endpoint) => void = () => undefined;
  sock.on('message', (msg, rinfo) => handler(new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength), { address: rinfo.address, port: rinfo.port }));
  // A send error (no route, interface down) must never crash the loop; the link's own timers handle silence.
  sock.on('error', () => undefined);
  let closed = false;
  return {
    local: { address: bound.address, port: bound.port },
    send(buf, to) {
      if (closed) return;
      sock.send(buf, to.port, to.address, () => undefined);
    },
    onMessage(h) {
      handler = h;
    },
    close() {
      if (closed) return;
      closed = true;
      sock.close();
    },
  };
}
