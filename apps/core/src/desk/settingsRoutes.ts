/** Machine settings, and the local certificate for devices to install. */

import { networkProblems, says, type NetworkBinding, type NetworkCategory } from '@openarena/domain';
import { bindingsKey } from './info.js';
import type { DeskKit } from './kit.js';
import { interfaceInfo } from './lan.js';
import { json, refuse, str } from './request.js';
import { noteAuthorityTaken, noteDevicesSetUp } from './tls.js';

export function settingsRoutes({ deps, on, needAdmin, needDesk, stepUp, configChanged }: DeskKit): void {
  on('POST', '/api/settings/network', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const raw = ctx.body.bindings;
    if (!Array.isArray(raw)) return refuse(ctx, 400, 'Send the networks to serve on.');
    const bindings: NetworkBinding[] = [{ address: '127.0.0.1', category: 'production' }];
    for (const b of raw as Array<Record<string, unknown>>) {
      const address = str(b.address, 45);
      const category = str(b.category, 20) as NetworkCategory;
      if (address === '127.0.0.1') continue;
      if (!['production', 'venue', 'teamFacing', 'field'].includes(category)) return refuse(ctx, 400, `Choose what kind of network ${address} is.`);
      bindings.push({ address, category });
    }
    const port = typeof ctx.body.port === 'number' ? ctx.body.port : deps.machine.settings.port;
    const problems = networkProblems(bindings, (deps.interfaces ?? interfaceInfo)().map((i) => i.address), port, ctx.body.acknowledgeField === true);
    if (problems.length > 0) return refuse(ctx, 400, problems[0]!, { problems });
    // A save that changes nothing stamps nothing, so it never raises the restart notice.
    const ms = deps.machine.settings;
    if (bindingsKey(bindings) === bindingsKey(ms.bindings) && port === ms.port) return json(ctx, 200, { ok: true, restartNeeded: false, says: 'Nothing changed.' });
    await deps.machine.update({ bindings, port, networkChangedAt: deps.now().toISOString() });
    configChanged('network', 'admin');
    json(ctx, 200, { ok: true, restartNeeded: true, says: says('setup.restartNeeded') });
  });

  on('POST', '/api/settings/desk-trust', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const on = ctx.body.trustBrowsersOnThisComputer;
    if (typeof on !== 'boolean') return refuse(ctx, 400, 'Choose on or off.');
    if (on && !(await stepUp(ctx))) return;
    await deps.machine.update({ trustBrowsersOnThisComputer: on });
    configChanged('deskTrust', 'admin');
    json(ctx, 200, { ok: true, trustBrowsers: on, says: on ? 'Every browser on this computer now acts as the desk.' : 'Browsers on this computer now sign in as Desk with the admin code. The OpenArena window is still the desk.' });
  });

  /** The newest turn-off of robot control. One to turn it on that was asked for before that never comes after it. */
  let lastOff = 0;
  on('POST', '/api/settings/experimental', async (ctx) => {
    if (!needAdmin(ctx)) return;
    const on = ctx.body.ftcRobotControlUnverified;
    if (typeof on !== 'boolean') return refuse(ctx, 400, 'Choose on or off.');
    if (on) {
      if (ctx.body.acknowledgeUnverified !== true) return refuse(ctx, 400, `${says('robot.unverified')} Tick the box that says you read this.`);
      if (deps.access.usesDefaultCode()) return refuse(ctx, 409, says('robot.defaultCode'));
      if (!(await stepUp(ctx))) return;
      if (deps.access.codeTooEasy()) return refuse(ctx, 409, says('robot.easyCode'));
    }
    const tooOld = (): boolean => on && ctx.turn < lastOff;
    const refuseOld = () => refuse(ctx, 409, 'Someone turned robot control off after you asked to turn it on, so it stays off. Turn it on again if you still need it.');
    if (tooOld()) return refuseOld();
    // Off stops the robot at once, whatever the disk does with the switch.
    if (!on) {
      lastOff = ctx.turn;
      deps.onExperimentalChange(on);
    }
    await deps.machine.update({ experimental: { ...deps.machine.settings.experimental, ftcRobotControlUnverified: on } });
    // The turn-off that came while this one was being saved is the next save.
    if (tooOld()) return refuseOld();
    configChanged('experimental', 'admin');
    // Until that was saved, someone could still turn the robot on again.
    if (on || (deps.state().robot.setting?.value ?? 'off') !== 'off') deps.onExperimentalChange(on);
    json(ctx, 200, { ok: true, experimental: deps.machine.settings.experimental });
  });

  on('POST', '/api/settings/devices-set-up', async (ctx) => {
    if (!needDesk(ctx)) return;
    const tls = deps.lan().tls;
    if (tls) {
      await noteDevicesSetUp(deps.machine.dir, tls.caFingerprint);
      tls.authorityReplacedAt = null;
      tls.authorityWhy = null;
    }
    json(ctx, 200, { ok: true });
  });

  on('GET', '/cert/openarena-local-ca.cer', async (ctx) => {
    const tls = deps.lan().tls;
    if (!tls) {
      ctx.res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return void ctx.res.end('OpenArena is not serving the network yet, so there is no certificate to set up.\n');
    }
    await noteAuthorityTaken(deps.machine.dir, tls.caFingerprint).catch((err: Error) => console.warn(`OpenArena could not note that a device took the certificate: ${err.message}`));
    ctx.res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="openarena-local-ca.cer"', 'Cache-Control': 'no-store' });
    ctx.res.end(tls.caDer);
  });
}
