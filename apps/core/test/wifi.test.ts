import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bandOf, parseNetshInterfaces } from '../src/bench/wifi.js';

const WIN11 = `
There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Intel(R) Wi-Fi 6 AX201 160MHz
    GUID                   : 0b3e2f3c-0000-0000-0000-000000000000
    Physical address       : 11:22:33:44:55:66
    Interface type         : Primary
    State                  : connected
    SSID                   : GW-Bench-1
    AP BSSID               : AA:BB:CC:DD:EE:FF
    Band                   : 5 GHz
    Channel                : 149
    Network type           : Infrastructure
    Radio type             : 802.11ac
    Authentication         : WPA2-Personal
    Cipher                 : CCMP
    Connection mode        : Profile
    Receive rate (Mbps)    : 433.3
    Transmit rate (Mbps)   : 433.3
    Signal                 : 99%
    Profile                : GW-Bench-1

    Hosted network status  : Not available
`;

const OLDER = `
    Name                   : Wi-Fi
    State                  : connected
    SSID                   : GW-Bench-1
    BSSID                  : aa:bb:cc:dd:ee:ff
    Network type           : Infrastructure
    Radio type             : 802.11n
    Channel                : 6
`;

const DENIED = `
Network shell commands need location permission to access WLAN information. Turn on Location services on the Location page in Privacy & security settings.
`;

const DISCONNECTED = `
    Name                   : Wi-Fi
    Description            : Intel(R) Wi-Fi 6 AX201 160MHz
    State                  : disconnected
`;

describe('netsh wlan show interfaces parser', () => {
  it('reads the network, the hardware address, the channel, and the band on Windows 11', () => {
    expect(parseNetshInterfaces(WIN11)).toEqual({ hidden: false, state: 'connected', ssid: 'GW-Bench-1', bssid: 'aa:bb:cc:dd:ee:ff', channel: 149, band: 5, radioType: '802.11ac' });
  });

  it('takes the band from the channel when there is no Band line', () => {
    expect(parseNetshInterfaces(OLDER)).toMatchObject({ bssid: 'aa:bb:cc:dd:ee:ff', channel: 6, band: 2.4 });
    expect(bandOf(36)).toBe(5);
    expect(bandOf(11)).toBe(2.4);
  });

  it('says hidden when Windows needs location access', () => {
    expect(parseNetshInterfaces(DENIED)).toMatchObject({ hidden: true, bssid: null });
  });

  it('reads a disconnected interface as no network', () => {
    expect(parseNetshInterfaces(DISCONNECTED)).toMatchObject({ hidden: false, state: 'disconnected', ssid: null, bssid: null });
  });

  it('never builds a command that would show a Wi-Fi key', () => {
    const dir = new URL('../src/bench/', import.meta.url);
    for (const f of readdirSync(dir)) {
      const text = readFileSync(new URL(f, dir), 'utf8');
      expect(text, f).not.toMatch(/key\s*=\s*clear/i);
      expect(text, f).not.toMatch(/show['",\s]+profile/i);
    }
  });
});
