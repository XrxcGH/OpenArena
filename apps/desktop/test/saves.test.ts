import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freePath, safeName, saveFolder } from '../src/saves.js';

describe('where a file is saved', () => {
  it('keeps the name, and never writes over a file', () => {
    const there = new Set<string>();
    const next = () => {
      const p = freePath('exports', 'teams.csv', (x) => there.has(x));
      there.add(p);
      return p;
    };
    expect([next(), next(), next()]).toEqual([join('exports', 'teams.csv'), join('exports', 'teams (2).csv'), join('exports', 'teams (3).csv')]);
  });

  it('stays in the folder, with a name Windows accepts', () => {
    expect(safeName('../../a:b?.csv')).toBe('..-..-a-b-.csv');
    expect(safeName('..')).toBe('export');
    expect(safeName('')).toBe('export');
  });

  it('uses the next folder when the first cannot be made', () => {
    const make = (dir: string) => {
      if (dir === 'gone') throw new Error('EROFS');
    };
    expect(saveFolder(['exports', 'downloads'], make)).toBe('exports');
    expect(saveFolder(['gone', 'downloads'], make)).toBe('downloads');
  });
});

describe('the desktop app and Stop All', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

  it('gives every download a place before Electron can ask for one', () => {
    expect(main).toMatch(/on\('will-download'[\s\S]*?item\.setSavePath\(/);
  });

  it('never ties a native window to the main window, except before the core runs', () => {
    // A native window with a parent turns the parent off. The port question comes up only with no core, so with no Stop All to block.
    const tied = [...main.matchAll(/dialog\.\w+\(win\b/g)];
    expect(tied).toHaveLength(1);
    expect(main.slice(main.indexOf('async function offerOtherPort'), main.indexOf('function onSupervisor'))).toContain('dialog.showMessageBox(win,');
    expect(main).not.toMatch(/dialog\.\w+Sync\(/);
  });
});
