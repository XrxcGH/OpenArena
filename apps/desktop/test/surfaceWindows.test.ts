import { describe, expect, it } from 'vitest';
import { coversMainWindow, screenChoices, surfacePathFrom, surfacePathOk, surfaceTitle } from '../src/surfaceWindows.js';

const CORE = 'http://127.0.0.1:8720';
const DEV = 'http://localhost:5173';

describe('surfacePathFrom', () => {
  it('accepts a surface on the core', () => {
    expect(surfacePathFrom(`${CORE}/s/ref/`, [CORE])).toBe('/s/ref/');
  });

  it('accepts the Vite dev origin when it is listed', () => {
    expect(surfacePathFrom(`${DEV}/s/timer/?station=red1`, [CORE, DEV])).toBe('/s/timer/?station=red1');
    expect(surfacePathFrom(`${DEV}/s/timer/`, [CORE, null])).toBeNull();
  });

  it('keeps only station and field', () => {
    expect(surfacePathFrom(`${CORE}/s/display/?field=1&evil=2`, [CORE])).toBe('/s/display/?field=1');
  });

  it('keeps the screen name, with letters of every language', () => {
    const path = surfacePathOk('/s/display/?name=Gym+l%C3%A9ft');
    expect(path).toBe('/s/display/?name=Gym+l%C3%A9ft');
    expect(surfacePathOk('/s/display/?name=%3Cb%3E')).toBeNull();
  });

  it('refuses anything else', () => {
    for (const url of [
      'http://127.0.0.1:9999/s/ref/',
      `${CORE}/app/`,
      `${CORE}/api/state`,
      `${CORE}/s/shared/client.js`,
      'javascript:alert(1)',
      'https://groundworkrobotics.org/s/ref/',
      `${CORE}/s/score/?station=../x`,
      'not a url',
    ]) {
      expect(surfacePathFrom(url, [CORE]), url).toBeNull();
    }
  });
});

describe('surfacePathOk and surfaceTitle', () => {
  it('checks a root-relative path from the UI', () => {
    expect(surfacePathOk('/s/score/?station=red')).toBe('/s/score/?station=red');
    expect(surfacePathOk('//elsewhere.example/s/ref/')).toBeNull();
    expect(surfacePathOk('/app/')).toBeNull();
  });

  it('names the window', () => {
    expect(surfaceTitle('/s/ref/')).toBe('OpenArena: Head referee panel');
    expect(surfaceTitle('/s/display/?field=1')).toBe('OpenArena: Audience display');
  });
});

describe('screenChoices', () => {
  const displays = [
    { id: 10, label: 'Built-in', size: { width: 1920, height: 1200 } },
    { id: 20, label: '', size: { width: 1920, height: 1080 } },
  ];
  it('labels a display with no name and marks the primary', () => {
    expect(screenChoices(displays, 10)).toEqual([
      { id: 10, label: 'Built-in', primary: true, width: 1920, height: 1200 },
      { id: 20, label: 'Display 2', primary: false, width: 1920, height: 1080 },
    ]);
  });

  it('leaves out the display that holds the main window', () => {
    expect(screenChoices(displays, 10, 10).map((c) => c.id)).toEqual([20]);
    expect(screenChoices(displays, 10, 20).map((c) => c.id)).toEqual([10]);
  });
});

describe('coversMainWindow', () => {
  it('takes a full-screen surface out of full screen only on the main window display', () => {
    // A projector unplugged: the full-screen audience display lands on display 10, which holds the main window.
    expect(coversMainWindow(true, 10, 10)).toBe(true);
    expect(coversMainWindow(true, 20, 10)).toBe(false);
    expect(coversMainWindow(false, 10, 10)).toBe(false);
    expect(coversMainWindow(true, 10, null)).toBe(false);
  });
});
