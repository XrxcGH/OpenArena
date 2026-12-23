import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freePath, paperFor, safeName, saveFolder } from '../src/saves.js';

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

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

describe('the paper of a saved PDF', () => {
  it('is Letter in the Letter countries and A4 everywhere else', () => {
    for (const c of ['US', 'CA', 'MX', 'PR', 'PH', 'CL', 'CO']) expect(paperFor(c), c).toBe('Letter');
    for (const c of ['DE', 'GB', 'AU', 'BR', 'IL', 'TR', 'CN', '']) expect(paperFor(c), c || 'not known').toBe('A4');
  });

  it('comes from the region of the computer', () => {
    expect(main).toContain('printToPDF({ pageSize: paperFor(app.getLocaleCountryCode()) })');
  });

  it('is named by no print page, so the browser and the desktop app both use the paper of the computer', () => {
    for (const page of ['Join.tsx', 'Join.css', 'Pits.tsx', 'Pits.css']) expect(readFileSync(new URL(`../../ui/src/pages/${page}`, import.meta.url), 'utf8'), page).not.toMatch(/@page[^}]*\b(letter|a4|\d+(mm|cm|in))\b/i);
  });
});

describe('the desktop app and Stop All', () => {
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
