// The printed join codes in a real browser: dark text on white, whatever theme the desk uses. It needs Chrome or Edge.
import { readFileSync } from 'node:fs';
import { renderToString } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initialState, type DeskInfo } from '@openarena/domain';
import { findBrowser, startDisplay, type Display } from '../../../surfaces/test/browser.js';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { JoinPage } from '../src/pages/Join.js';

(globalThis as { window?: unknown }).window ??= {};

const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
/** The page as it prints: the print rules apply on the screen here. */
const styles = [css('../../../surfaces/shared/brand/tokens.css'), css('../src/styles/kit.css'), css('../src/styles/app.css'), css('../src/pages/Join.css')].join('\n').replaceAll('@media print', '@media screen');

const desk = { lan: { endpoints: [{ address: '10.0.0.2', category: 'production', url: 'https://10.0.0.2:8720/', listening: true, problem: null }], tls: {} }, wizard: { needed: false, missing: [] } } as unknown as DeskInfo;
const value: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
const html = () => renderToString(<DeskContext.Provider value={value}><JoinPage state={initialState()} /></DeskContext.Provider>);

const browser = findBrowser();
let page: Display;

describe.skipIf(!browser)('the printed join codes', () => {
  beforeAll(async () => {
    page = await startDisplay(browser!);
  }, 60_000);
  afterAll(async () => {
    await page?.close();
  }, 30_000);

  it.each(['dark', 'light'])('are dark on white in %s mode', { timeout: 60_000 }, async (theme) => {
    await page.openHtml(`<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><style>${styles}</style></head><body>${html()}</body></html>`, { width: 1000, height: 1300 });
    const pale = await page.run<string[]>(`[...document.querySelectorAll('.join *')]
      .filter((el) => el.checkVisibility() && !el.closest('svg') && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
      .filter((el) => getComputedStyle(el).color.match(/[\\d.]+/g).slice(0, 3).some((c) => Number(c) > 60))
      .map((el) => el.textContent)`);
    expect(pale).toEqual([]);
    expect(await page.run(`getComputedStyle(document.querySelector('.join')).backgroundColor`)).toBe('rgb(255, 255, 255)');
    // Some prints keep the background colors, so no box may stay dark either.
    const tinted = await page.run<string[]>(`[...document.querySelectorAll('.join *')]
      .filter((el) => el.checkVisibility() && !el.closest('svg') && !['rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)'].includes(getComputedStyle(el).backgroundColor))
      .map((el) => el.className)`);
    expect(tinted).toEqual([]);
  });
});
