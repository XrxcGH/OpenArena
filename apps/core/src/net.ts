import { networkInterfaces } from 'node:os';

export interface InterfaceChoice {
  name: string;
  address: string;
}

/** IPv4 addresses the wizard can offer. Loopback is always first. */
export function listInterfaces(): InterfaceChoice[] {
  const out: InterfaceChoice[] = [{ name: 'This computer only', address: '127.0.0.1' }];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  return out;
}
