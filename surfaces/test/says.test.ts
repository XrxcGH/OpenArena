import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMERGENCY_LABELS as DOMAIN_EMERGENCY, MESSAGES, RECORD_LINE as DOMAIN_RECORD, copiedLabel as domainCopied, unofficialLabel as domainUnofficial } from '@openarena/domain';
import { EMERGENCY_LABELS, LINKED_STANDBY, RECORD_LINE, SAYS, copiedLabel, oneLine, unofficialLabel } from '../shared/says.js';
import { CREDIT_LINE, creditOn } from '../shared/dom.js';

describe('surface sentences', () => {
  it('match the message catalog word for word', () => {
    for (const [key, line] of Object.entries(SAYS)) {
      const id = `surface.${key}` as keyof typeof MESSAGES;
      expect(MESSAGES[id], `catalog has ${id}`).toBeDefined();
      expect(line).toEqual({ what: MESSAGES[id].what, todo: MESSAGES[id].todo });
    }
    expect(LINKED_STANDBY).toEqual({ what: MESSAGES['mode.linkedStandby'].what, todo: MESSAGES['mode.linkedStandby'].todo });
  });

  it('cover every surface line in the catalog', () => {
    const catalog = Object.keys(MESSAGES).filter((id) => id.startsWith('surface.')).map((id) => id.slice('surface.'.length));
    expect(Object.keys(SAYS).sort()).toEqual(catalog.sort());
  });

  it('use the domain labels for records and emergencies', () => {
    expect(RECORD_LINE).toBe(DOMAIN_RECORD);
    expect(unofficialLabel('FTC Live')).toBe(domainUnofficial('FTC Live'));
    expect(copiedLabel('FTC Live')).toBe(domainCopied('FTC Live'));
    expect(EMERGENCY_LABELS).toEqual(DOMAIN_EMERGENCY);
  });

  it('give every screen one Reconnecting line from the catalog, written only by surface.js', () => {
    expect(SAYS.reconnectingScores.what).toBe('Reconnecting. The scores shown may be old.');
    const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(read('shared/surface.js')).toContain('SAYS.reconnectingScores.what');
    for (const file of ['display/display.js', 'pit/pit.js', 'timer/timer.js']) expect(read(file), file).not.toMatch(/setText\(byId\('reconnect'\)|reconnectingScores|ARENA_WORDS\.reconnecting/);
  });

  it('never leave a line empty', () => {
    for (const line of Object.values(SAYS)) expect(oneLine(line).trim().length).toBeGreaterThan(0);
  });
});

describe('the software credit', () => {
  it('names the product first, then the Groundwork line from the domain names', async () => {
    const { GROUNDWORK_LINE, PRODUCT_NAME } = await import('@openarena/domain');
    expect(CREDIT_LINE).toBe(`${PRODUCT_NAME.toUpperCase()} \u00b7 ${GROUNDWORK_LINE}`);
  });

  it('shows unless the host or this screen turns it off, and never before the screen knows', () => {
    const none = new URLSearchParams('');
    expect(creditOn(null, none)).toBe(false);
    expect(creditOn({}, none)).toBe(true);
    expect(creditOn({ display: { credit: true } }, none)).toBe(true);
    expect(creditOn({ display: { credit: false } }, none)).toBe(false);
    expect(creditOn({ display: { credit: true } }, new URLSearchParams('credit=off'))).toBe(false);
  });

  it('appears only on the audience and pit screens, never on the timer, tablets, or test card', () => {
    const uses = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').includes('syncCredit(');
    expect(uses('display/display.js')).toBe(true);
    expect(uses('pit/pit.js')).toBe(true);
    for (const file of ['timer/timer.js', 'score/score.js', 'score/scorer.js', 'ref/ref.js', 'ref/referee.js', 'testcard/testcard.js', 'shared/tablet.js']) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      expect(text, file).not.toMatch(/groundworkCredit|syncCredit|showStandby\([^)]*,[^)]*,/);
    }
  });
});
