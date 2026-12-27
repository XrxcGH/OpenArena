/**
 * One core at a time on an event folder. Two would each number their own log
 * entries in the same file, and the log could not be read after that.
 *
 * The lock is a local address the system holds for this process, named for the
 * folder itself (its device and file number), so every path to the folder finds
 * the same lock. There is no lock file to go stale:
 * - Windows: a named pipe. The system drops it when the process ends, however
 *   it ends.
 * - Linux and macOS: a socket in /tmp. A crash leaves its file, but nothing
 *   answers on it, so the next start takes it over. Every system user finds
 *   the same one, so a core started with sudo counts too.
 *
 * It covers one computer. Two computers on one shared folder are not covered,
 * and a core from beta 7 or older takes no lock. On Linux and macOS, a file
 * that a crashed core of another system user left cannot be taken over: that
 * start opens with no lock, and the console says so, until the file is removed.
 */

import { createHash } from 'node:crypto';
import { statSync, unlinkSync } from 'node:fs';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

/** How long a start waits for a core that is still closing. */
export const HOLD_WAIT_MS = 2000;
const TRY_EVERY_MS = 100;
/** Before and after taking over a socket file: how long until it is clear that no other start is on it. */
const SETTLE_MS = 100;

export interface FolderHold {
  /** Moves the lock to the folder that is at the path now, after a restore. False when another core has that one. */
  follow(): Promise<boolean>;
  release(): Promise<void>;
}

/** The folder's own name for the system: the same by any path to it, and kept when it is moved. */
async function folderId(dir: string): Promise<string> {
  const s = await stat(dir, { bigint: true });
  // Some drives give no file number; the path without its links is the next best name.
  return s.ino > 0n ? `${s.dev}:${s.ino}` : (await realpath(dir)).toLowerCase();
}

/** Where the lock for a folder listens. */
export async function lockAddress(dir: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  const name = createHash('sha256').update(await folderId(dir)).digest('hex').slice(0, 32);
  return platform === 'win32' ? `\\\\.\\pipe\\openarena-${name}` : `/tmp/openarena-${name}.sock`;
}

const fileNumber = (path: string): bigint | null => {
  try {
    return statSync(path, { bigint: true }).ino;
  } catch {
    return null;
  }
};

/** Listens at `address`: the server, or 'held' when something is there already. */
function listen(address: string): Promise<Server | 'held'> {
  return new Promise((resolve, reject) => {
    // Nothing is said on it: listening is the lock.
    const server = createServer((socket) => socket.destroy());
    server.once('error', (err: NodeJS.ErrnoException) => (err.code === 'EADDRINUSE' ? resolve('held') : reject(err)));
    // Off Windows, another system user may connect, to learn that this core answers.
    const open = process.platform !== 'win32';
    server.listen({ path: address, readableAll: open, writableAll: open }, () => {
      server.on('error', () => undefined);
      server.unref();
      resolve(server);
    });
  });
}

/** True when no process answers at a socket file, so a crash left it. One this user may not ask counts as held. */
function nobodyAnswers(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(address);
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', (err: NodeJS.ErrnoException) => resolve(err.code === 'ECONNREFUSED' || err.code === 'ENOENT'));
  });
}

/** One try at the lock: the server, or null when another process has it. */
async function take(address: string): Promise<Server | null> {
  const server = await listen(address);
  if (server !== 'held') return server;
  if (process.platform === 'win32') return null;
  const left = fileNumber(address);
  // Asked twice: a start that made the file an instant ago may not be answering yet.
  if (!(await nobodyAnswers(address))) return null;
  await sleep(SETTLE_MS);
  if (!(await nobodyAnswers(address))) return null;
  // Only the file that did not answer goes: another start may have put its own there meanwhile.
  if (left !== null && fileNumber(address) === left) unlinkSync(address);
  const mine = await listen(address);
  if (mine === 'held') return null;
  const file = fileNumber(address);
  await sleep(SETTLE_MS);
  // Another start removed this file and has its own there now. This server is left as it is: closing it would remove that file.
  return fileNumber(address) === file ? mine : null;
}

const close = (server: Server) => new Promise<void>((resolve) => void server.close(() => resolve()));

/** Takes the lock on a folder, waiting up to `waitMs` for a core that is closing. Null: another core has it. */
export async function holdFolder(dir: string, waitMs = HOLD_WAIT_MS): Promise<FolderHold | null> {
  await mkdir(dir, { recursive: true });
  const until = Date.now() + waitMs;
  let server: Server | null = null;
  let address = '';
  for (;;) {
    // Read again each time: a restore in the other core puts a new folder here.
    address = await lockAddress(dir);
    try {
      server = await take(address);
    } catch (err) {
      // The system gives no lock here. The event still has to run, so it opens, and the console says so.
      console.warn(`OpenArena could not lock the event folder (${(err as NodeJS.ErrnoException).code ?? 'error'}). Do not open it in a second OpenArena.`);
      return { follow: async () => true, release: async () => undefined };
    }
    if (server) break;
    if (Date.now() >= until) return null;
    await sleep(TRY_EVERY_MS);
  }
  return {
    async follow() {
      const next = await lockAddress(dir);
      if (next === address) return true;
      const taken = await take(next);
      if (!taken) return false;
      const old = server;
      server = taken;
      address = next;
      if (old) await close(old);
      return true;
    },
    async release() {
      const held = server;
      server = null;
      if (held) await close(held);
    },
  };
}
