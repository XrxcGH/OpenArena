import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { randomBytes } from 'node:crypto';
import type { Role } from '@openarena/domain';
import { SESSION_HOLD_MS, rolesOf, type AccessStore, type CodeSource } from './access.js';
import type { SecondDesk } from './second-desk.js';
import { isPlainLoopback, type DeskTrust } from './trust.js';

/** One request to a desk route, with who sent it resolved. */
export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  body: Record<string, unknown>;
  /** Goes up with each change asked for, in the order they came, however long one waits. */
  turn: number;
  device: string;
  loopback: boolean;
  secure: boolean;
  session: { role: Role; roles: Role[]; expiresAt: string } | null;
  token: string | undefined;
  /** This request is the desk without a session: the OpenArena window, or a trusted browser on this computer. */
  deskTrusted: boolean;
  /** This request came from the OpenArena window. */
  deskWindow: boolean;
  source: CodeSource;
  /** This request is a signed-in desk on a second computer (second-desk.ts). */
  second: { name: string } | null;
}

export type Handler = (ctx: Ctx) => Promise<void> | void;

export const MAX_BODY = 1024 * 1024;
/** Without a session, so that a pile of large requests cannot delay a Stop All. No sign-in, banner, or first-run request comes near it. */
export const SIGNED_OUT_BODY = 16 * 1024;

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // Not one of ours. The others still count.
    }
  }
  return out;
}

/** The session token in a cookie header. */
export const sessionToken = (header: string | undefined): string | undefined => parseCookies(header).fs_session;

export function readBody(req: IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown> | 'tooLarge' | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= max) return void chunks.push(c);
      // The answer goes out now. A little more is read and dropped, so that the sender can read it.
      chunks.length = 0;
      resolve('tooLarge');
      if (size > 4 * max) req.destroy();
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

export function json(ctx: Ctx, status: number, body: unknown): void {
  ctx.res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  ctx.res.end(JSON.stringify(body));
}

export const refuse = (ctx: Ctx, status: number, sentence: string, extra: Record<string, unknown> = {}) => json(ctx, status, { ok: false, says: sentence, ...extra });
export const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');

export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const secureFlag = (ctx: Pick<Ctx, 'secure'>) => (ctx.secure ? '; Secure' : '');

export const deviceCookie = (ctx: Ctx) => `fs_device=${ctx.device}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secureFlag(ctx)}`;

/** The cookie outlives the session by the hold, so a session held while a match is on a field keeps working. */
export function sessionCookie(ctx: Pick<Ctx, 'secure'>, token: string, expiresAt: Date, now: Date): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime() + SESSION_HOLD_MS) / 1000));
  return `fs_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureFlag(ctx)}`;
}

export const clearSessionCookie = (ctx: Ctx) => ctx.res.setHeader('Set-Cookie', `fs_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag(ctx)}`);

/** Resolves who sent a request, and gives a device with no usable cookie a new one. */
export function requestContext(req: IncomingMessage, res: ServerResponse, url: URL, access: AccessStore, trust: DeskTrust, secondDesk: SecondDesk): Ctx {
  const cookies = parseCookies(req.headers.cookie);
  const knownDevice = /^[A-Za-z0-9_-]{16,64}$/.test(cookies.fs_device ?? '');
  const device = knownDevice ? cookies.fs_device! : randomBytes(18).toString('base64url');
  const token = cookies.fs_session;
  const s = access.session(token);
  const loopback = isPlainLoopback(req);
  const gone = new AbortController();
  res.once('close', () => gone.abort());
  const ctx: Ctx = {
    req,
    res,
    url,
    body: {},
    turn: 0,
    device,
    loopback,
    secure: Boolean((req.socket as TLSSocket).encrypted),
    session: s ? { role: s.role, roles: rolesOf(s), expiresAt: s.expiresAt } : null,
    token,
    deskTrusted: trust.isDesk(req),
    deskWindow: trust.window(req),
    source: { address: (req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''), loopback, gone: gone.signal },
    second: secondDesk.of(req),
  };
  if (!cookies.fs_device) res.setHeader('Set-Cookie', deviceCookie(ctx));
  return ctx;
}
