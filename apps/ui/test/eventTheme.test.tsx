// The event theme picker on Displays renders in Node with the copy the shop test reads.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeskInfo } from '@openarena/domain';
import { DeskContext, type DeskContextValue } from '../src/desk.js';
import { ScreenTheme } from '../src/pages/Displays.js';

function render(event: Record<string, unknown>): string {
  const desk = { event, lan: { endpoints: [], tls: { caFingerprint: '', serverFingerprint: '', expiresAt: null } }, wizard: { needed: false, missing: [] } } as unknown as DeskInfo;
  const ctx: DeskContextValue = { desk, refresh: async () => {}, toast: () => {}, restartCore: async () => {}, go: () => {}, matchRunning: false };
  return renderToString(
    <DeskContext.Provider value={ctx}>
      <ScreenTheme />
    </DeskContext.Provider>,
  );
}

const checked = (html: string, label: string) => new RegExp(`aria-checked="true"[^>]*>${label}`).test(html);

describe('the event theme picker', () => {
  it('shows Iris for an event that never picked a theme', () => {
    const html = render({});
    expect(checked(html, 'Iris')).toBe(true);
    expect(checked(html, 'Graphite')).toBe(false);
  });

  it('shows Graphite once the host picked it', () => {
    const html = render({ eventTheme: 'graphite' });
    expect(checked(html, 'Graphite')).toBe(true);
    expect(checked(html, 'Iris')).toBe(false);
  });

  it('says what the theme changes, with no dashes', () => {
    const html = render({});
    expect(html).toContain('Event theme');
    expect(html).toContain('Open screens change at once.');
    expect(html).not.toMatch(/[\u2013\u2014]/);
  });
});
