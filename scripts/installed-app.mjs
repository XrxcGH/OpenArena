// Helpers for the tests that install OpenArena on a throwaway Windows machine: test-update.mjs and
// test-published-update.mjs.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { encoding: 'utf8' }).trim();

export const check = (ok, says) => {
  if (!ok) throw new Error(`Failed: ${says}`);
  console.log(`ok: ${says}`);
};
export async function until(says, seconds, test) {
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
/** The installed app: its folder and version from the installer's own registry entry. A new Windows account has no such list yet. */
export function installed() {
  const text = ps("$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; if (-not (Test-Path $key)) { exit 0 }; Get-ChildItem $key | Get-ItemProperty | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'OpenArena*' } | ForEach-Object { $_.DisplayVersion + '|' + $_.UninstallString }");
  const [version, uninstall] = text.split('|');
  const file = /"([^"]+)"/.exec(uninstall ?? '')?.[1];
  return file ? { version, dir: dirname(file), uninstaller: file } : null;
}
/** The OpenArena processes of this installation, with the kind Chromium gives each. No kind is the app itself. */
export function processes(dir) {
  const text = ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dir}\\') } | ForEach-Object { [string]$_.ProcessId + '|' + $_.CommandLine }`);
  return text.split(/\r?\n/).filter(Boolean).map((l) => ({ pid: Number(l.slice(0, l.indexOf('|'))), command: l.slice(l.indexOf('|') + 1) }));
}
export const apps = (list) => list.filter((p) => !p.command.includes('--type='));
export const cores = (list) => list.filter((p) => p.command.includes('--utility-sub-type=node.mojom.NodeService'));

/** Every file under a folder, by its path in it. */
export const contents = (dir) => new Map(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [relative(dir, join(e.parentPath, e.name)), readFileSync(join(e.parentPath, e.name))]));

/** Closes the OpenArena window as a person does, and answers its question with Stop OpenArena. */
export function closeByHand(pid) {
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

/**
 * An event on this computer that is set up and open. A finished day looks the same to the updater, so its dates hold
 * nothing back once it is closed.
 */
export function makeEvent(events, settings, id) {
  mkdirSync(join(events, id, 'logs'), { recursive: true });
  mkdirSync(settings, { recursive: true });
  const event = { eventKey: id, name: 'Update test', shortName: 'Update', startDate: '2020-01-04', endDate: '2020-01-04', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', fieldSystemSource: null, official: false, hostKind: 'groundworkInHouse', hostName: '', venueName: null, playoffFormat: null, allianceCount: null, fields: [{ fieldId: 'field1', label: 'Field 1' }], tables: [], language: 'en', scorerStations: [], backupLocationLabel: null, robotControl: 'off', fieldLeadRefs: {}, safetyTestRecords: [], groundworkCredit: true, wizardCompletedAt: '2020-01-01T12:00:00.000Z' };
  writeFileSync(join(events, id, 'event.json'), JSON.stringify(event));
  writeFileSync(join(events, id, 'teams.json'), JSON.stringify([]));
  writeFileSync(join(settings, 'library.json'), JSON.stringify({ version: 1, roots: { [events]: { version: 1, current: id, openedAt: {}, openMarker: null, made: [] } } }));
}
