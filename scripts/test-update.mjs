#!/usr/bin/env node
// Proves a real update on a throwaway Windows machine: installs a test build as version A, offers it a normal build as
// version B from a server on this computer, and checks what is left. Twice: with the install when a person closes
// OpenArena, which is the usual way, and with the install at a start. It installs and removes OpenArena for this user
// and writes to Documents/OpenArena, so it runs only on GitHub's machines, or with OPENARENA_UPDATE_TEST_HERE=1.
// Run after `npm ci`.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { HOOK } from './update-hook.mjs';

if (process.platform !== 'win32' || (process.env.GITHUB_ACTIONS !== 'true' && process.env.OPENARENA_UPDATE_TEST_HERE !== '1')) {
  console.error('This test installs and removes OpenArena on this computer. It runs on a GitHub Windows machine.');
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'release-update-test');
const A = '99.0.0-beta.9';
const B = '99.0.0-beta.10';
const exeName = (v) => `OpenArena-${v}-win-x64.exe`;
const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { encoding: 'utf8' }).trim();
const userData = join(process.env.APPDATA, 'OpenArena');
const settings = join(userData, 'machine');
const events = join(ps("[Environment]::GetFolderPath('MyDocuments')"), 'OpenArena', 'events');
const stateFile = join(userData, 'update.json');
const updates = join(userData, 'updates');
const cached = join(process.env.LOCALAPPDATA, 'openarena-updater');

const check = (ok, says) => {
  if (!ok) throw new Error(`Failed: ${says}`);
  console.log(`ok: ${says}`);
};
async function until(says, seconds, test) {
  for (const end = Date.now() + seconds * 1000; ; ) {
    const v = await Promise.resolve().then(test).catch(() => null);
    if (v) {
      console.log(`ok: ${says}`);
      return v;
    }
    if (Date.now() > end) throw new Error(`Failed: ${says} (waited ${seconds} s)`);
    await sleep(1000);
  }
}
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root, env: { ...process.env, ...env }, shell: cmd === 'npm' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed with ${r.status}.`);
};
const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));

/** The installed app: its folder and version from the installer's own registry entry. A new Windows account has no such list yet. */
function installed() {
  const text = ps("$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; if (-not (Test-Path $key)) { exit 0 }; Get-ChildItem $key | Get-ItemProperty | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'OpenArena*' } | ForEach-Object { $_.DisplayVersion + '|' + $_.UninstallString }");
  const [version, uninstall] = text.split('|');
  const file = /"([^"]+)"/.exec(uninstall ?? '')?.[1];
  return file ? { version, dir: dirname(file), uninstaller: file } : null;
}
/** The OpenArena processes of this installation, with the kind Chromium gives each. No kind is the app itself. */
function processes(dir) {
  const text = ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dir}\\') } | ForEach-Object { [string]$_.ProcessId + '|' + $_.CommandLine }`);
  return text.split(/\r?\n/).filter(Boolean).map((l) => ({ pid: Number(l.slice(0, l.indexOf('|'))), command: l.slice(l.indexOf('|') + 1) }));
}
const apps = (list) => list.filter((p) => !p.command.includes('--type='));
const cores = (list) => list.filter((p) => p.command.includes('--utility-sub-type=node.mojom.NodeService'));

/** Every file under a folder, by its path in it. */
const contents = (dir) => new Map(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [relative(dir, join(e.parentPath, e.name)), readFileSync(join(e.parentPath, e.name))]));

/** Closes the OpenArena window as a person does, and answers its question with Stop OpenArena. */
function closeByHand(pid) {
  ps(`
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $user32 = Add-Type -PassThru -Namespace Test -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);'
    (Get-Process -Id ${pid}).CloseMainWindow() | Out-Null
    $ofApp = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, ${pid})
    $named = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Stop OpenArena')
    for ($i = 0; $i -lt 60; $i++) {
      foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $ofApp)) {
        if ($w.Current.Name -ne 'Stop OpenArena?') { continue }
        $b = $w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $named)
        # A command link has no pattern to press it, so it gets the click itself (BM_CLICK).
        if ($b) { $user32::PostMessage([IntPtr]$b.Current.NativeWindowHandle, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; exit 0 }
      }
      Start-Sleep -Milliseconds 500
    }
    throw 'The question before OpenArena stops did not show.'
  `);
}

/** GitHub as the updater sees it, for this computer only. */
function serve(file) {
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  const name = exeName(B);
  const release = { tag_name: `v${B}`, draft: false, prerelease: true, published_at: new Date().toISOString(), assets: [{ name, state: 'uploaded', size: statSync(file).size, digest: `sha256:${digest}` }, { name: 'SHA256SUMS.txt', state: 'uploaded', size: 100 }] };
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(req.url);
    if (req.url === '/releases') res.end(JSON.stringify([release]));
    else if (req.url === `/releases/tags/v${B}`) res.end(JSON.stringify(release));
    else if (req.url === `/download/v${B}/SHA256SUMS.txt`) res.end(`${digest}  ${name}\n`);
    else if (req.url === `/download/v${B}/${name}`) createReadStream(file).pipe(res);
    else res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, asked, url: `http://127.0.0.1:${server.address().port}` })));
}

function build() {
  rmSync(out, { recursive: true, force: true });
  // B first, as a normal build: dist-win.mjs refuses it when the test hook is in it. A is the only one with the hook.
  run('npm', ['run', 'build']);
  run(process.execPath, ['scripts/dist-win.mjs', '--version', B, '--out', join(out, 'b')]);
  const hook = { OPENARENA_UPDATE_TEST_BUILD: '1' };
  run('npm', ['run', 'build', '-w', 'apps/desktop'], hook);
  run(process.execPath, ['scripts/dist-win.mjs', '--version', A, '--out', join(out, 'a')], hook);
  // Leave a normal build behind.
  run('npm', ['run', 'build', '-w', 'apps/desktop']);
}

let site = null;
let here = null;
try {
  check(!existsSync(userData) && !existsSync(events) && !installed(), 'no OpenArena was on this computer');
  if (!process.argv.includes('--built')) build();
  check(!readFileSync(join(out, 'b', 'win-unpacked', 'resources', 'app.asar')).includes(HOOK), 'the normal build has no test hook');

  // An event with a log, made by the core itself, then closed. A finished day looks the same to the updater.
  const id = 'update-test';
  mkdirSync(join(events, id, 'logs'), { recursive: true });
  mkdirSync(settings, { recursive: true });
  const event = { eventKey: id, name: 'Update test', shortName: 'Update', startDate: '2020-01-04', endDate: '2020-01-04', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', fieldSystemSource: null, official: false, hostKind: 'groundworkInHouse', hostName: '', venueName: null, playoffFormat: null, allianceCount: null, fields: [{ fieldId: 'field1', label: 'Field 1' }], tables: [], language: 'en', scorerStations: [], backupLocationLabel: null, robotControl: 'off', fieldLeadRefs: {}, safetyTestRecords: [], groundworkCredit: true, wizardCompletedAt: '2020-01-01T12:00:00.000Z' };
  writeFileSync(join(events, id, 'event.json'), JSON.stringify(event));
  writeFileSync(join(events, id, 'teams.json'), JSON.stringify([]));
  writeFileSync(join(settings, 'library.json'), JSON.stringify({ version: 1, roots: { [events]: { version: 1, current: id, openedAt: {}, openMarker: null, made: [] } } }));

  site = await serve(join(out, 'b', exeName(B)));
  const health = () => fetch('http://127.0.0.1:8720/api/health', { signal: AbortSignal.timeout(2000) }).then((r) => r.ok);
  let cookie = null;

  for (const way of ['close', 'start']) {
    console.log(`\nThe install at a ${way}.`);
    // The second time this puts version A back in place of B.
    run(join(out, 'a', exeName(A)), ['/S', '/currentuser']);
    here = await until('version A is installed', 120, () => (installed()?.version === A ? installed() : null));
    const app = join(here.dir, 'OpenArena.exe');
    const start = () => spawn(app, [], { detached: true, stdio: 'ignore', env: { ...process.env, OPENARENA_TEST_UPDATE_URL: site.url } }).unref();
    site.asked.length = 0;
    start();
    await until('version A runs, with its core', 120, health);
    await until('version A found and loaded version B', 240, () => readState().ready?.version === B && existsSync(join(updates, exeName(B))));
    check(processes(here.dir).length > 0 && installed().version === A, 'nothing installs while OpenArena is open');
    let before;
    if (way === 'close') {
      const signIn = await fetch('http://127.0.0.1:8720/api/wizard/admin-code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'Kestrel-Harbor-42', confirm: 'Kestrel-Harbor-42' }) });
      check(signIn.ok, 'the admin code is set');
      cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      before = contents(events);
      closeByHand(apps(processes(here.dir))[0].pid);
    } else {
      // Closed to the Events home, so the event is not open and stays the same to the byte.
      const post = (path, body = {}) => fetch(`http://127.0.0.1:8720${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
      check((await post('/api/events/close')).ok, 'the event is closed');
      await until('the Events home is open', 60, async () => (await (await fetch('http://127.0.0.1:8720/api/desk')).json()).library?.home === true);
      await until('the next start may install', 60, () => readState().startOk === true);
      // As when Windows ends the app: no install at the close.
      for (const p of apps(processes(here.dir))) spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)]);
      await until('version A is gone', 60, () => processes(here.dir).length === 0);
      before = contents(events);
      start();
    }
    check([...before.keys()].some((f) => f.endsWith('.ndjson')), 'the event has a log');

    await until('version B is installed', 300, () => installed()?.version === B);
    await until('version B runs, with its core', 180, async () => processes(here.dir).length > 0 && (await health()));
    await until('version B took the update as done', 60, () => readState().attempt === null && readState().failed === null);
    await sleep(5000);
    check(installed().dir === here.dir, 'it is in the same folder');
    check(ps(`(Get-Item '${app}').VersionInfo.ProductVersion`).startsWith('99.0.0'), 'the program file is version B');
    const list = processes(here.dir);
    check(apps(list).length === 1 && cores(list).length === 1, `one app and one core run (${apps(list).length} and ${cores(list).length})`);
    const after = contents(events);
    if (way === 'start') check([...before].every(([f, bytes]) => after.get(f)?.equals(bytes)) && after.size === before.size, 'every file of the event is the same');
    else {
      check(['event.json', 'teams.json'].every((f) => after.get(join(id, f))?.equals(before.get(join(id, f)))), 'the settings and the teams of the event are the same');
      check([...before].filter(([f]) => f.endsWith('.ndjson')).every(([f, bytes]) => after.get(f)?.subarray(0, bytes.length).equals(bytes)), 'the event log only grew');
      check([...after].some(([f, bytes]) => f.endsWith('.ndjson') && bytes.includes('"desk.backup.written"')), 'the event was backed up first');
    }
    await until('no installer is left behind', 120, () => !existsSync(updates) && !existsSync(cached));
    check(site.asked.filter((u) => u.endsWith('.exe')).length === 1, 'the installer was downloaded once');
    check(site.asked.at(-1) === `/releases/tags/v${B}`, 'OpenArena asked whether the release is still there before it installed it');
    for (const p of apps(processes(here.dir))) spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)]);
    await until('version B is closed', 60, () => processes(here.dir).length === 0);
  }
  console.log(`\nOpenArena updated itself from ${A} to ${B}.`);
} catch (err) {
  console.error(err);
  for (const f of [stateFile]) if (existsSync(f)) console.error(`${f}:\n${readFileSync(f, 'utf8')}`);
  process.exitCode = 1;
} finally {
  site?.server.closeAllConnections();
  site?.server.close();
  if (here) {
    for (const p of apps(processes(here.dir))) spawnSync('taskkill', ['/F', '/T', '/PID', String(p.pid)]);
    if (existsSync(here.uninstaller)) spawnSync(here.uninstaller, ['/S', '/currentuser']);
  }
}
