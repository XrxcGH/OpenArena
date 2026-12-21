import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StationPresence, presenceWord, startWhy, type ConsoleReply } from '../src/pages/Matches.js';

type Station = ConsoleReply['stations'][number];
const red = (over: Partial<Station> = {}): Station => ({ stationId: 'red', label: 'Red scorer', side: 'red', lastSeenMsAgo: 1000, here: true, ...over });

describe('the console tablet row', () => {
  it('says what each tablet holds and whether another tablet waits', () => {
    expect(presenceWord(red())).toBe('Red scorer: here');
    expect(presenceWord(red({ held: 1 }))).toBe('Red scorer: here, 1 entry not sent');
    expect(presenceWord(red({ held: 2 }))).toBe('Red scorer: here, 2 entries not sent');
    expect(presenceWord(red({ queued: 3 }))).toBe('Red scorer: here, 3 waiting to send');
    expect(presenceWord(red({ contested: true, claimed: true }))).toBe('Red scorer: here, another tablet is waiting');
    expect(presenceWord(red({ here: false, lastSeenMsAgo: null }))).toBe('Red scorer: not signed in');
    expect(presenceWord(red({ here: false, lastSeenMsAgo: 31_000, queued: null, held: null }))).toBe('Red scorer: last seen 31 s ago');
  });

  it('offers Free only for a contested station, and no safety control', () => {
    const blue: Station = { stationId: 'blue', label: 'Blue scorer', side: 'blue', lastSeenMsAgo: 1000, here: true, claimed: true, contested: false };
    const html = renderToString(<StationPresence stations={[red({ claimed: true, contested: true }), blue]} onFree={() => undefined} />);
    expect(html).toContain('Free Red scorer');
    expect(html).not.toContain('Free Blue scorer');
    expect(html).not.toMatch(/>[^<]*(Stop|Emergency|Disable)[^<]*<\/button>/);
    expect(renderToString(<StationPresence stations={[red()]} onFree={() => undefined} />)).not.toContain('<button');
  });

  it('keeps the start reasons as they were', () => {
    expect(startWhy(null)).toEqual([]);
  });
});
