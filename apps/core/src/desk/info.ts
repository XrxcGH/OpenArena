import { MAIN_ONLY_SAYS, isLoopbackAddress, wizardMissing, type DeskInfo, type InterfaceInfo, type NetworkCategory, type RestartReason, type StoredEvent } from '@openarena/domain';
import { packChoices, programChoices } from './catalog.js';
import { diskSpace, lastBackupAt, sourceRows } from './health.js';
import type { DeskDeps } from './kit.js';
import { interfaceInfo } from './lan.js';
import type { MachineSettings } from './machine.js';
import type { Ctx } from './request.js';

/** The served networks as one comparable string: each non-loopback address with its kind, sorted. */
export const bindingsKey = (list: ReadonlyArray<{ address: string; category: NetworkCategory }>): string =>
  list
    .filter((b) => !isLoopbackAddress(b.address))
    .map((b) => `${b.address}/${b.category}`)
    .sort()
    .join(',');

/** Builds what GET /api/desk answers. Made once at start, so it can tell what changed since. */
export function createDeskInfo(deps: DeskDeps): (ctx: Ctx) => DeskInfo {
  const bootBindings = bindingsKey(deps.machine.settings.bindings);

  /**
   * What a restart would put into effect. The saved networks are compared with the ones the core tried at start,
   * not only the ones it serves: a network that cannot serve (gone, a team tool running, a busy port) says why on
   * its Displays card, and a restart would not change it, so it is not a restart reason. The one exception is a
   * network that was gone at start and is back now.
   */
  const restartReasonsFor = (ms: MachineSettings, endpoints: DeskInfo['lan']['endpoints'], ifaces: InterfaceInfo[], port: number, event: StoredEvent | null): RestartReason[] => {
    const reasons: RestartReason[] = [];
    const changedSinceStart = Boolean(ms.networkChangedAt && ms.networkChangedAt > deps.startedAt);
    const want = bindingsKey(ms.bindings);
    const networkChanged = deps.lanEnabled ? want !== bindingsKey(endpoints) : changedSinceStart && want !== bootBindings;
    if (networkChanged) reasons.push('network');
    const portChanged = deps.portExplicit ? changedSinceStart && ms.port !== deps.bootPort() : ms.port !== port;
    if (portChanged) reasons.push('port');
    const present = new Set(ifaces.map((i) => i.address));
    const saved = new Set(ms.bindings.map((b) => b.address));
    if (endpoints.some((e) => e.goneAtStart && present.has(e.address) && saved.has(e.address))) reasons.push('networkBack');
    if (event?.wizardCompletedAt && event.eventKey !== deps.eventKey()) reasons.push('event');
    return reasons;
  };

  return (ctx) => {
    const state = deps.state();
    const event = deps.events.event;
    const lan = deps.lan();
    const port = deps.port();
    const programs = programChoices();
    const fieldSystemLabel = event?.fieldSystemSource ? (programs.find((p) => p.programId === event.programId)?.fieldSystems.find((f) => f.source === event.fieldSystemSource)?.label ?? event.fieldSystemSource) : null;
    const recent = deps.recent();
    const disk = diskSpace(deps.dataDir);
    const ms = deps.machine.settings;
    const ifaces = (deps.interfaces ?? interfaceInfo)();
    const library = deps.eventsLib.info();
    const { second } = ctx;
    const damage = deps.logDamage();
    const restartReasons = restartReasonsFor(ms, lan.endpoints, ifaces, port, event);
    if (library.restartPending) restartReasons.push('eventSwitch');
    return {
      version: deps.version,
      // Folder paths stay on the OpenArena computer.
      dataDir: second ? '' : deps.dataDir,
      event,
      teams: deps.events.teams,
      teamsVersion: deps.events.teamsVersion,
      programs,
      packs: packChoices(),
      app: { port: ms.port, bindings: ms.bindings, experimental: ms.experimental },
      adminCode: { set: deps.access.hasCode(), isDefault: deps.access.usesDefaultCode() },
      roles: deps.access.roleStatus(),
      session: ctx.session,
      sessions: deps.access.sessions(),
      lockouts: [...deps.access.lockouts(), ...deps.pinDoor.lockouts().map((l) => ({ ...l, pin: true as const }))],
      lan: {
        port,
        loopbackUrl: `http://127.0.0.1:${port}/`,
        endpoints: lan.endpoints,
        interfaces: ifaces,
        tls: lan.tls
          ? { serverFingerprint: lan.tls.serverFingerprint, caFingerprint: lan.tls.caFingerprint, createdAt: lan.tls.createdAt, expiresAt: lan.tls.expiresAt, authorityExpiresAt: lan.tls.authorityExpiresAt, authorityRenewsAt: lan.tls.authorityRenewsAt, authorityReplacedAt: lan.tls.authorityReplacedAt, authorityName: lan.tls.authorityName, authorityWhy: lan.tls.authorityWhy, authorityHeld: lan.tls.authorityHeld, oldAuthorityUntil: lan.tls.oldAuthorityUntil, oldKeyLeft: lan.tls.oldKeyLeft, refused: [...lan.refused] }
          : { serverFingerprint: null, caFingerprint: null, createdAt: null, expiresAt: null },
        restartNeeded: restartReasons.length > 0,
        restartReasons,
      },
      sources: sourceRows(state, event, recent, fieldSystemLabel, deps.now().getTime()),
      health: {
        startedAt: deps.startedAt,
        lastSeq: state.meta.lastSeq,
        logOk: deps.logOk(),
        unsaved: deps.unsaved(),
        unsavedKept: deps.unsavedKept(),
        logDamage: second ? damage.map((d) => (d.backup ? { ...d, backup: { ...d.backup, path: d.backup.name } } : d)) : damage,
        backupsUnread: deps.backupsUnread(),
        setupRepairs: deps.events.repairs,
        snapshotOk: deps.snapshotOk(),
        loopLagMs: Math.round(deps.loop().lagMs),
        maxLoopLagMs: Math.round(deps.loop().maxLagMs),
        diskFreeBytes: disk.free,
        diskTotalBytes: disk.total,
        screensConnected: deps.clients.size,
        lastBackupAt: lastBackupAt(recent),
        restarts: deps.restarts,
      },
      wizard: { needed: !deps.events.setupComplete || !deps.access.hasCode(), missing: wizardMissing(event, deps.access.hasCode()) },
      library: second ? { ...library, enabled: false, pinnedSays: MAIN_ONLY_SAYS, root: null, backupFolder: null } : library,
      accessFault: deps.access.codesFault() ?? deps.access.codesNote(),
      deskAccess: { trusted: ctx.deskTrusted, window: ctx.deskWindow, trustBrowsers: ms.trustBrowsersOnThisComputer, windowRequired: deps.deskTrust.windowRequired },
      // The name and the group that the event gave a screen go before the ones in its own address.
      screens: deps.screens().map((s) => ({ ...s, ...(s.id ? deps.crowd.screen(s.id) : null) })),
      plannedBreak: deps.plannedBreak(),
      secondDesk: { on: deps.secondDesk.isOpen(), here: second?.name ?? null },
      ...(deps.simulation ? { simulation: true as const } : {}),
    };
  };
}
