import { RESERVED_PORTS, type NetworkBinding, type NetworkCategory } from './event.js';
import { says } from './messages.js';

export const NETWORK_CATEGORY_LABELS: Record<NetworkCategory, string> = {
  production: 'Production (the desk, screens, and tablets)',
  venue: 'Venue network (with the venue\'s written OK)',
  teamFacing: 'Team-facing (team connections only)',
  field: 'Field or robot network',
};

function ipv4ToInt(a: string): number | null {
  const parts = a.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function inCidr(address: string, base: string, bits: number): boolean {
  const a = ipv4ToInt(address);
  const b = ipv4ToInt(base);
  if (a === null || b === null) return false;
  const size = 2 ** (32 - bits);
  return Math.floor(a / size) === Math.floor(b / size);
}

/** FRC's field network and FTC robot Wi-Fi are always treated as field networks. */
export function looksLikeFieldNetwork(address: string): boolean {
  return inCidr(address, '10.0.100.0', 24) || inCidr(address, '192.168.43.0', 24);
}

export function isLoopbackAddress(address: string): boolean {
  return address === '127.0.0.1' || address === '::1';
}

/** Problems with the network bindings, one sentence each. Field networks need an explicit acknowledgement. */
export function networkProblems(bindings: NetworkBinding[], available: string[], port: number, fieldAcknowledged: boolean): string[] {
  const p: string[] = [];
  if (!Number.isInteger(port) || port < 1024 || port > 65535) p.push('The port is a whole number from 1024 to 65535.');
  else if (RESERVED_PORTS.includes(port)) p.push(says('net.portReserved'));
  const seen = new Set<string>();
  for (const b of bindings) {
    if (seen.has(b.address)) p.push(`${b.address} is listed twice.`);
    seen.add(b.address);
    if (isLoopbackAddress(b.address)) continue;
    if (ipv4ToInt(b.address) === null) p.push(`${b.address} is not an IPv4 address.`);
    else if (!available.includes(b.address)) p.push(`${b.address} is not a network on this computer.`);
    if (b.category === 'teamFacing') p.push(says('net.teamFacingLater'));
    if ((b.category === 'field' || looksLikeFieldNetwork(b.address)) && !fieldAcknowledged) p.push(`${b.address}: ${says('net.fieldNetwork')}`);
  }
  return p;
}
