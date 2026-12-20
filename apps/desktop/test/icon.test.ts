import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error The script is plain JavaScript with no type declarations.
import { drawIcon, ico, png } from '../../../scripts/make-icon.mjs';

describe('temporary beta icon', () => {
  it('writes an ICO with PNG images from 16 to 256 pixels', () => {
    const buf = ico() as Buffer;
    expect(buf.readUInt16LE(2)).toBe(1);
    const count = buf.readUInt16LE(4);
    expect(count).toBe(7);
    const offset = buf.readUInt32LE(6 + 16 * (count - 1) + 12);
    expect([...buf.subarray(offset, offset + 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(buf[6 + 16 * (count - 1)]).toBe(0); // 256 is written as 0
  });

  it('uses only Iris Deep and Paper, with square corners', () => {
    const px = drawIcon(64) as Uint8Array;
    const colors = new Set<string>();
    for (let i = 0; i < px.length; i += 4) colors.add(`${px[i]},${px[i + 1]},${px[i + 2]}`);
    expect([...colors].sort()).toEqual(['247,244,239', '78,53,110']);
    expect([...px.subarray(0, 3)]).toEqual([78, 53, 110]);
    expect((png(16) as Buffer).length).toBeGreaterThan(50);
  });
});

describe('installer art', () => {
  const bmp = (name: string) => readFileSync(join(__dirname, '..', 'build', name));
  it.each([
    ['installerSidebar.bmp', 164, 314],
    ['uninstallerSidebar.bmp', 164, 314],
    ['installerHeader.bmp', 150, 57],
  ])('%s is a 24-bit BMP of %i by %i, as NSIS needs', (name, w, h) => {
    const b = bmp(name);
    expect(b.subarray(0, 2).toString('latin1')).toBe('BM');
    expect(b.readInt32LE(18)).toBe(w);
    expect(Math.abs(b.readInt32LE(22))).toBe(h);
    expect(b.readUInt16LE(28)).toBe(24);
  });

  it('is named in the installer settings', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { author: string; build: { nsis: Record<string, string> } };
    expect(pkg.author).toBe('Groundwork Robotics');
    expect(pkg.build.nsis.installerSidebar).toBe('build/installerSidebar.bmp');
    expect(pkg.build.nsis.uninstallerSidebar).toBe('build/uninstallerSidebar.bmp');
    expect(pkg.build.nsis.installerHeader).toBe('build/installerHeader.bmp');
  });
});
