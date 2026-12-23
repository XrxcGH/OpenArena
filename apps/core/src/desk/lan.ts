/**
 * LAN serving. The operator UI is served on this computer only (loopback,
 * plain HTTP). Tablets and screens reach OpenArena only on the networks an
 * operator picked, over HTTPS with OpenArena's own local certificate. Nothing
 * listens on 0.0.0.0, nothing opens a router port, and OpenArena never
 * changes firewall settings.
 */

import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { isLoopbackAddress, looksLikeFieldNetwork, says, type InterfaceInfo, type LanEndpoint, type NetworkBinding } from '@openarena/domain';
import { ensureTls, retireOldAuthority, type EventDays, type TlsMaterial } from './tls.js';

/** IPv4 interfaces on this computer, loopback first. */
export function interfaceInfo(): InterfaceInfo[] {
  const out: InterfaceInfo[] = [{ name: 'This computer only', address: '127.0.0.1', looksLikeField: false }];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address, looksLikeField: looksLikeFieldNetwork(a.address) });
    }
  }
  return out;
}

/**
 * Team tools the OpenArena computer must not run while it serves (the
 * current FRC Driver Station and Kinetic Dashboard). Process names are to be
 * verified on each operating system before relying on them.
 */
export const TEAM_TOOL_PROCESSES = ['driverstation.exe', 'kinetic.exe', 'kinetic dashboard.exe'];

export function runningTeamTools(list: () => string[] = processNames): string[] {
  let names: string[];
  try {
    names = list().map((n) => n.toLowerCase());
  } catch {
    return [];
  }
  return TEAM_TOOL_PROCESSES.filter((p) => names.includes(p));
}

function processNames(): string[] {
  if (process.platform === 'win32') {
    const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return out
      .split(/\r?\n/)
      .map((line) => /^"([^"]+)"/.exec(line)?.[1] ?? '')
      .filter(Boolean);
  }
  const out = execFileSync('ps', ['-A', '-o', 'comm='], { encoding: 'utf8', timeout: 3000 });
  return out
    .split('\n')
    .map((l) => l.trim().split('/').pop() ?? '')
    .filter(Boolean);
}

export interface LanDeps {
  machineDir: string;
  port: number;
  bindings: NetworkBinding[];
  /** Makes one HTTPS OpenArena server with this TLS material. */
  createServer: (tls: { cert: string; key: string }) => Server;
  interfaces?: () => InterfaceInfo[];
  teamTools?: () => string[];
  now?: () => Date;
  /** The events on this computer, so a new certificate can wait for one that is on. */
  eventDays?: () => EventDays[];
}

/** The most devices the desk lists as not trusting the certificate. */
const MAX_REFUSED = 50;

export interface LanState {
  endpoints: LanEndpoint[];
  tls: TlsMaterial | null;
  /** Addresses of devices whose last try refused the certificate since this start. */
  refused: Set<string>;
  servers: Server[];
}

export function lanUrl(address: string, port: number): string {
  return `https://${address}:${port}/`;
}

/** Keeps `refused` to the devices that do not trust the certificate: one that says so goes in, and one that connects comes out. */
function watchRefusals(server: Server, refused: Set<string>): void {
  const of = (s: { remoteAddress?: string | undefined }) => s.remoteAddress?.replace(/^::ffff:/, '');
  server.on('tlsClientError', (err: NodeJS.ErrnoException, socket: { remoteAddress?: string }) => {
    const address = of(socket);
    if (address && refused.size < MAX_REFUSED && /ALERT.*(CERTIFICATE|UNKNOWN_CA)/.test(err.code ?? '')) refused.add(address);
  });
  server.on('secureConnection', (socket: { remoteAddress?: string }) => {
    const address = of(socket);
    if (address) refused.delete(address);
  });
}

/** Starts one HTTPS server per picked LAN address. Each failure is a sentence on that endpoint, never a crash. */
export async function startLan(deps: LanDeps): Promise<LanState> {
  const lan = deps.bindings.filter((b) => !isLoopbackAddress(b.address));
  const state: LanState = { endpoints: [], tls: null, refused: new Set(), servers: [] };
  const now = deps.now?.() ?? new Date();
  let events: EventDays[] = [];
  try {
    events = deps.eventDays?.() ?? [];
    retireOldAuthority(deps.machineDir, lan.map((b) => b.address), now, events);
  } catch (err) {
    console.warn(`OpenArena could not finish with the old certificate, and tries again at the next start: ${(err as Error).message}`);
  }
  if (lan.length === 0) return state;
  const present = new Set((deps.interfaces ?? interfaceInfo)().map((i) => i.address));
  const tools = (deps.teamTools ?? runningTeamTools)();
  const usable = lan.filter((b) => present.has(b.address) && b.category !== 'teamFacing');
  if (usable.length > 0 && tools.length === 0) {
    try {
      state.tls = ensureTls(deps.machineDir, usable.map((b) => b.address), now, events);
    } catch (err) {
      console.warn(`OpenArena could not read or save its certificate: ${(err as Error).message}`);
    }
  }
  for (const b of lan) {
    const endpoint: LanEndpoint = { address: b.address, category: b.category, url: lanUrl(b.address, deps.port), listening: false, problem: null };
    state.endpoints.push(endpoint);
    if (!present.has(b.address)) {
      endpoint.problem = says('net.addressGone');
      // A restart serves it once the network is back (the desk's networkBack restart reason).
      endpoint.goneAtStart = true;
      continue;
    }
    if (b.category === 'teamFacing') {
      endpoint.problem = says('net.teamFacingLater');
      continue;
    }
    if (tools.length > 0) {
      endpoint.problem = says('net.teamToolRunning');
      continue;
    }
    if (!state.tls) {
      endpoint.problem = says('net.certUnreadable');
      continue;
    }
    const server = deps.createServer({ cert: state.tls.certPem, key: state.tls.keyPem });
    watchRefusals(server, state.refused);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(deps.port, b.address, () => {
          server.off('error', reject);
          resolve();
        });
      });
      endpoint.listening = true;
      state.servers.push(server);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // An address listed but not ready yet (a network still coming up) counts as gone at start, so the restart is offered once it works.
      if (code === 'EADDRNOTAVAIL') endpoint.goneAtStart = true;
      endpoint.problem =
        code === 'EADDRINUSE'
          ? `Another program is using port ${deps.port} on ${b.address}. Pick another port on the Displays page.`
          : code === 'EADDRNOTAVAIL'
            ? says('net.addressGone')
            : `OpenArena could not serve on ${b.address}. Check the network and try again.`;
      server.close();
    }
  }
  return state;
}

const connections = new WeakMap<Server, Set<Socket>>();

/** Keeps a server's connections, so endServer() can end them all. */
export function trackConnections(server: Server): Server {
  const open = new Set<Socket>();
  connections.set(server, open);
  return server.on('connection', (socket: Socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
  });
}

/**
 * Closes a server and every connection to it. A server waits for each one, and closeAllConnections() leaves out
 * the live feeds that every screen holds open and any that has not sent a request yet.
 */
export function endServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
    for (const socket of connections.get(server) ?? []) socket.destroy();
  });
}

export async function stopLan(state: LanState): Promise<void> {
  await Promise.all(state.servers.map(endServer));
  state.servers = [];
}
