import { describe, expect, it } from 'vitest';
import { EMERGENCY_LABELS as DOMAIN_EMERGENCY, MESSAGES, RECORD_LINE as DOMAIN_RECORD, copiedLabel as domainCopied, unofficialLabel as domainUnofficial } from '@openarena/domain';
import { EMERGENCY_LABELS, LINKED_STANDBY, RECORD_LINE, SAYS, copiedLabel, oneLine, unofficialLabel } from '../shared/says.js';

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

  it('never leave a line empty', () => {
    for (const line of Object.values(SAYS)) expect(oneLine(line).trim().length).toBeGreaterThan(0);
  });
});
