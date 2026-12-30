/** Sign-in, the admin code, sessions, and lockouts. Codes arrive only in POST bodies. */

import { CODED_ROLES, NO_QR_SIGN_IN, ROLES, ROLE_LABELS, cleanCode, says, type Role } from '@openarena/domain';
import { NETWORK_DEVICES, codeDevice, rolesOf } from './access.js';
import type { DeskKit } from './kit.js';
import { cleanDeskName } from './second-desk.js';
import { clearSessionCookie, deviceCookie, json, refuse, sessionCookie, str, type Ctx, type Handler } from './request.js';

type CodedRole = Exclude<Role, 'viewer'>;

export function sessionRoutes({ deps, on, needAdmin, stepUp, codeBlocked, configChanged }: DeskKit): void {
  const sessionView = (ctx: Ctx) => ({
    ok: true,
    session: ctx.session,
    roles: [...(ctx.session?.roles ?? []), ...(ctx.deskTrusted && !ctx.session?.roles.includes('desk') ? (['desk'] as Role[]) : [])],
    adminCodeSet: deps.access.hasCode(),
    firstRun: !deps.access.hasCode(),
    loopback: ctx.loopback,
    firstRunSays: says('auth.firstRun'),
    deskTrusted: ctx.deskTrusted,
    deskWindow: ctx.deskWindow,
    trustBrowsers: deps.machine.settings.trustBrowsersOnThisComputer,
  });

  on('GET', '/api/session', (ctx) => json(ctx, 200, sessionView(ctx)));

  /** Signs in as the named role with the admin code. A device already signed in keeps its roles and adds this one. */
  const signIn: Handler = async (ctx) => {
    const role = ctx.body.role;
    if (typeof role !== 'string' || !CODED_ROLES.includes(role as CodedRole)) return refuse(ctx, 400, 'Choose a role to sign in as.');
    if (ctx.body.viaQr === true && NO_QR_SIGN_IN.includes(role as Role)) return refuse(ctx, 403, says('access.noQrForRole'));
    const second = ctx.body.secondDesk === true;
    const closed = () => second && !(ctx.secure && deps.secondDesk.isOpen());
    if (closed()) return refuse(ctx, 403, says('second.off'));
    const r = await deps.access.check(codeDevice(ctx.req), str(ctx.body.code, 256), ctx.source);
    if (!r.ok) return refuse(ctx, 403, r.says, r.lockedUntil ? { lockedUntil: r.lockedUntil } : {});
    if (second) {
      if (closed()) return refuse(ctx, 403, says('second.off'));
      // Always a new session, so what a tablet signed in as never opens the desk.
      deps.access.endSession(ctx.token);
      // A sign-in sent again after its answer was lost is still one desk.
      deps.access.endSecondDesks({ device: ctx.device });
      const s = deps.access.startSession('desk', ctx.device, ctx.source.address, false, { name: cleanDeskName(ctx.body.name, deps.access.secondDeskNames()) });
      ctx.res.setHeader('Set-Cookie', [sessionCookie(ctx, s.token, s.expiresAt, deps.now()), deviceCookie(ctx)]);
      return json(ctx, 200, { ok: true, session: { role: 'desk', roles: ['desk'], expiresAt: s.expiresAt.toISOString() }, roles: ['desk'] });
    }
    if (deps.access.addRole(ctx.token, role as Role, true)) {
      const s = deps.access.session(ctx.token)!;
      ctx.res.setHeader('Set-Cookie', deviceCookie(ctx));
      return json(ctx, 200, { ok: true, session: { role: s.role, roles: rolesOf(s), expiresAt: s.expiresAt }, roles: rolesOf(s) });
    }
    const s = deps.access.startSession(role as Role, ctx.device, ctx.req.socket.remoteAddress ?? '');
    ctx.res.setHeader('Set-Cookie', [sessionCookie(ctx, s.token, s.expiresAt, deps.now()), deviceCookie(ctx)]);
    json(ctx, 200, { ok: true, session: { role, roles: [role], expiresAt: s.expiresAt.toISOString() }, roles: [role] });
  };
  on('POST', '/api/session', signIn);
  // The scorer and referee tablets use these two names.
  on('POST', '/api/session/sign-in', signIn);

  /** Signs out. With a role in the body, only that role goes, and the device keeps the rest. */
  const signOut: Handler = (ctx) => {
    const role = ctx.body.role;
    if (typeof role === 'string' && CODED_ROLES.includes(role as CodedRole)) {
      const left = deps.access.dropRole(ctx.token, role as Role);
      if (left === null) return refuse(ctx, 409, 'This device is not signed in.');
      if (left.length === 0) clearSessionCookie(ctx);
      // This computer stays the desk after its last role goes, as sessionView shows it.
      const roles: Role[] = [...left, ...(ctx.deskTrusted && !left.includes('desk') ? (['desk'] as Role[]) : [])];
      return json(ctx, 200, { ok: true, roles, says: `Signed out as ${ROLE_LABELS[role as CodedRole]}.` });
    }
    deps.access.endSession(ctx.token);
    clearSessionCookie(ctx);
    json(ctx, 200, { ok: true });
  };
  on('POST', '/api/session/end', signOut);
  on('POST', '/api/session/sign-out', signOut);

  on('POST', '/api/wizard/admin-code', async (ctx) => {
    const fault = deps.access.codesFault();
    if (fault) return refuse(ctx, 409, fault);
    if (deps.access.hasCode()) return refuse(ctx, 409, says('access.adminCodeExists'));
    if (deps.deskTrust.windowRequired && !ctx.deskTrusted) return refuse(ctx, 403, 'Set the admin code in the OpenArena window on this computer.');
    const code = str(ctx.body.code, 256);
    if (cleanCode(code) !== cleanCode(str(ctx.body.confirm, 256))) return refuse(ctx, 400, 'The two codes do not match. Type the same code twice.');
    const blocked = codeBlocked(code);
    if (blocked) return refuse(ctx, 409, blocked);
    const r = await deps.access.setCode(code);
    if (!r.ok) return refuse(ctx, 400, r.problems.join(' '), { problems: r.problems });
    const s = deps.access.startSession('admin', ctx.device, ctx.req.socket.remoteAddress ?? '');
    ctx.res.setHeader('Set-Cookie', [sessionCookie(ctx, s.token, s.expiresAt, deps.now()), deviceCookie(ctx)]);
    configChanged('codes', 'admin');
    json(ctx, 200, { ok: true });
  });

  on('POST', '/api/codes/change', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const code = str(ctx.body.code, 256);
    if (cleanCode(code) !== cleanCode(str(ctx.body.confirm, 256))) return refuse(ctx, 400, 'The two codes do not match. Type the same code twice.');
    if (!(await stepUp(ctx))) return;
    const blocked = codeBlocked(code);
    if (blocked) return refuse(ctx, 409, blocked);
    const r = await deps.access.setCode(code, ctx.token);
    if (!r.ok) return refuse(ctx, 400, r.problems.join(' '), { problems: r.problems });
    configChanged('codes', 'admin');
    json(ctx, 200, { ok: true, says: 'The admin code is changed. Every other device is signed out.' });
  });

  on('POST', '/api/codes/sign-out', (ctx) => {
    if (!needAdmin(ctx)) return;
    if (typeof ctx.body.ref === 'string') return deps.access.endSessionByRef(ctx.body.ref) ? json(ctx, 200, { ok: true }) : refuse(ctx, 409, 'That device is not signed in any more.');
    const role = ctx.body.role;
    if (typeof role !== 'string' || !ROLES.includes(role as Role)) return refuse(ctx, 400, 'Choose a session or a role.');
    json(ctx, 200, { ok: true, ended: deps.access.endSessionsOf(role as Role) });
  });

  on('POST', '/api/codes/clear-lockouts', (ctx) => {
    const device = typeof ctx.body.device === 'string' ? ctx.body.device : undefined;
    if (ctx.session?.roles.includes('admin')) {
      const n = deps.access.clearLockouts(device) + deps.pinDoor.clearLockouts(device);
      configChanged('lockouts', 'admin');
      return json(ctx, 200, { ok: true, cleared: n });
    }
    // The desk window can open the door to the network again; device and this-computer locks stay for the admin.
    if (ctx.deskWindow || ctx.deskTrusted) {
      const n = deps.access.clearLockouts(device ?? NETWORK_DEVICES, { lanOnly: true });
      configChanged('lockouts', 'desk');
      return json(ctx, 200, { ok: true, cleared: n });
    }
    needAdmin(ctx);
  });
}
