/**
 * Reads which Wi-Fi network this computer is on, for the bench hub card
 * and the bench gate. Windows only, through `netsh wlan show interfaces`:
 * no shell, a 3 s limit, English labels.
 *
 * OpenArena never reads or stores a hub password. This module runs only the
 * one command above, and never a profile command that would show a key.
 * Windows 11 hides the network name and hardware address until location
 * access is on for desktop apps; the parser says so (`hidden`).
 */

import { execFile } from 'node:child_process';
import { normalizeBssid } from '@openarena/domain';

export interface WifiInfo {
  /** True when Windows hides the details until location access is on. */
  hidden: boolean;
  state: string | null;
  ssid: string | null;
  /** Lower case with colons. */
  bssid: string | null;
  channel: number | null;
  /** 2.4 or 5 (6 for 6 GHz). */
  band: number | null;
  radioType: string | null;
}

const NETSH_ARGS = ['wlan', 'show', 'interfaces'] as const;

/** 5 GHz for channel 36 and up, else 2.4 GHz. */
export function bandOf(channel: number | null): number | null {
  if (channel === null || !Number.isFinite(channel)) return null;
  return channel >= 36 ? 5 : 2.4;
}

function bandFromText(text: string | undefined): number | null {
  if (!text) return null;
  const m = /(\d+(?:\.\d+)?)\s*GHz/i.exec(text);
  return m ? Number.parseFloat(m[1]!) : null;
}

/** Parses `netsh wlan show interfaces` output. Takes the first connected interface. */
export function parseNetshInterfaces(text: string): WifiInfo {
  if (/location permission|location services|location access/i.test(text)) {
    return { hidden: true, state: null, ssid: null, bssid: null, channel: null, band: null, radioType: null };
  }
  const blocks: Array<Record<string, string>> = [];
  let cur: Record<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z][A-Za-z0-9 ()/-]*?)\s+:\s?(.*)$/.exec(raw);
    if (!m) continue;
    const key = m[1]!.trim().toLowerCase();
    const value = m[2]!.trim();
    if (key === 'name') {
      cur = {};
      blocks.push(cur);
    }
    if (!cur) {
      cur = {};
      blocks.push(cur);
    }
    if (!(key in cur)) cur[key] = value;
  }
  const pick = blocks.find((b) => (b.state ?? '').toLowerCase() === 'connected') ?? blocks[0];
  if (!pick) return { hidden: false, state: null, ssid: null, bssid: null, channel: null, band: null, radioType: null };
  const state = pick.state ?? null;
  const channel = pick.channel ? Number.parseInt(pick.channel, 10) : null;
  const ch = channel !== null && Number.isFinite(channel) ? channel : null;
  const ssid = pick.ssid || null;
  const bssid = normalizeBssid(pick['ap bssid'] ?? pick.bssid);
  const connected = (state ?? '').toLowerCase() === 'connected';
  return {
    hidden: connected && !ssid && !bssid,
    state,
    ssid,
    bssid,
    channel: ch,
    band: bandFromText(pick.band) ?? bandOf(ch),
    radioType: pick['radio type'] ?? null,
  };
}

/** Runs netsh on Windows; null elsewhere, or when it fails. */
export function readWifi(): Promise<WifiInfo | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('netsh', [...NETSH_ARGS], { timeout: 3000, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
      if (err || typeof stdout !== 'string') return resolve(null);
      resolve(parseNetshInterfaces(stdout));
    });
  });
}
