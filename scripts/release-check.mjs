#!/usr/bin/env node
// The release checks, run against the packaged app, one app at a time, each with fresh folders.
// node scripts/release-check.mjs <OpenArena.exe> <folder for logs and pictures> [version the app must report]
// Windows only. .github/workflows/release-check.yml runs it on the installed app.

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';

const [exe, out, wanted] = process.argv.slice(2);
if (!exe || !out || !existsSync(exe)) throw new Error('node scripts/release-check.mjs <OpenArena.exe> <folder for logs and pictures> [version]');
const box = resolve(out);
const version = wanted ?? /OpenArena-(.+)-win-/.exec(basename(exe))?.[1];
const PORT = 8720;
const DEBUG = 9336;
const BASE = `http://127.0.0.1:${PORT}`;
/** For the made-up events of this script only. */
const CODE = 'release-check-only';
const STATIONS = ['red', 'blue', 'field'];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const listening = () =>
  new Promise((done) => {
    const s = connect(PORT, '127.0.0.1');
    s.on('connect', () => (s.destroy(), done(true)));
    s.on('error', () => done(false));
  });
if (await listening()) {
  console.error(`Port ${PORT} is already in use. Close OpenArena first.`);
  process.exit(1);
}
mkdirSync(box, { recursive: true });

const failed = [];
const say = (line) => {
  console.log(line);
  appendFileSync(join(box, 'results.txt'), `${line}\n`);
};
const check = (name, ok, seen) => {
  if (!ok) failed.push(name);
  say(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`);
};

/** Polls until `what` answers something truthy. */
const until = async (ms, what) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await what();
    if (got || Date.now() > end) return got;
    await sleep(500);
  }
};

let app = null;
let dir = '';
let jar = new Map();

const go = async (method, path, body) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', cookie: [...jar].map((x) => x.join('=')).join('; ') },
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    signal: AbortSignal.timeout(600_000),
  });
  for (const c of r.headers.getSetCookie()) {
    const x = c.split(';')[0];
    const i = x.indexOf('=');
    if (x.slice(i + 1)) jar.set(x.slice(0, i), x.slice(i + 1));
    else jar.delete(x.slice(0, i));
  }
  const text = await r.text();
  try {
    return { status: r.status, body: JSON.parse(text) };
  } catch {
    return { status: r.status, body: text.slice(0, 300) };
  }
};
/** A step the checks stand on: a refusal ends the group as failed. */
const must = async (path, body) => {
  const r = await go('POST', path, body);
  if (r.status !== 200) throw new Error(`${path} answered ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
};
const shown = async () => (await go('GET', '/api/public-state')).body;
const signIn = async (...roles) => {
  for (const role of roles) await must('/api/session/sign-in', { role, code: CODE });
};
const answers = () => fetch(`${BASE}/api/public-state`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
const up = async () => {
  const got = await until(60_000, async () => app.exitCode !== null || (await answers()));
  if (!got || app.exitCode !== null) throw new Error(`The app does not answer on port ${PORT} (exit code ${app.exitCode}).`);
};

const launch = (path) => {
  const env = { ...process.env, OPENARENA_EVENTS_DIR: join(dir, 'events'), OPENARENA_SETTINGS_DIR: join(dir, 'settings') };
  delete env.ELECTRON_RUN_AS_NODE;
  const p = spawn(path, [`--remote-debugging-port=${DEBUG}`, `--user-data-dir=${join(dir, 'user')}`], { env, stdio: 'pipe' });
  const log = join(dir, 'app.log');
  p.stdout.on('data', (d) => appendFileSync(log, d));
  p.stderr.on('data', (d) => appendFileSync(log, d));
  p.on('error', (e) => appendFileSync(log, `${e.message}\n`));
  return p;
};
const start = async () => {
  app = launch(exe);
  await up();
  // The window loads after the core answers.
  await sleep(4000);
};
/** Only the tree this script started. */
const stop = async () => {
  if (app?.pid && app.exitCode === null) spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f']);
  app = null;
  if (!(await until(20_000, async () => !(await listening())))) throw new Error(`Port ${PORT} is still in use after the app was stopped.`);
};

const group = async (name, run) => {
  say(`\n== ${name}`);
  dir = join(box, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'user'), { recursive: true });
  // The installed app must not update itself in the middle of a check.
  writeFileSync(join(dir, 'user', 'update.json'), '{"byItself":false}');
  jar = new Map();
  try {
    await run();
  } catch (e) {
    check(`${name} ran to the end`, false, e.stack ?? String(e));
  }
  try {
    await stop();
  } catch (e) {
    check(`${name} stopped its app`, false, e.message);
  }
};

/** A new event with made-up teams, set up as the wizard does it. */
const setUp = async (teams, endDate = '2027-02-06') => {
  await must('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  const made = await must('/api/events/new');
  if (made.restart !== false) {
    await sleep(1500);
    await go('POST', '/api/core/restart');
    await sleep(2500);
    await up();
  }
  await signIn('admin');
  await must('/api/event/settings', {
    settings: { eventKey: 'release-check', name: 'Release check', shortName: 'Check', startDate: '2027-02-06', endDate, timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Groundwork Robotics', fields: [{ fieldId: '1', label: 'Field 1' }] },
  });
  await must('/api/wizard/finish');
  await go('POST', '/api/core/restart');
  await sleep(2500);
  await up();
  await signIn('admin', 'scorer', 'official');
  const csv = ['number,displayName', ...Array.from({ length: teams }, (_, i) => `${20001 + i},Fixture Team ${i + 1}`)].join('\n');
  const imported = (await must('/api/teams/import', { csv })).imported;
  if (imported !== teams) throw new Error(`Imported ${imported} of ${teams} teams.`);
};
const publish = async () => {
  const g = await must('/api/schedule/generate', { matchesPerTeam: 4, minGapMatches: 1, seed: 'x', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 2000 });
  await must('/api/schedule/publish', { draftId: g.result.draftId, acceptFailedChecks: true });
};
const presence = async () => {
  for (const stationId of STATIONS) await must('/api/score/presence', { stationId });
};
const finish = async (matchKey) => {
  await must('/api/match/end', { matchKey });
  for (const stationId of STATIONS) await must('/api/score/entry', { matchKey, stationId, device: `t-${stationId}-${matchKey}`, seq: 1, values: {}, final: true, returns: 0 });
  const r = await go('POST', '/api/review/commit', { matchKey, screen: 'desk', dq: [] });
  if (r.status !== 200) await must('/api/review/commit', { matchKey, screen: 'desk', dq: [], confirm: true });
};
const scores = (result) => (result ? Object.fromEntries(result.sides.map((s) => [s.id, s.score])) : null);
const is = (result, red, blue) => scores(result)?.red === red && scores(result)?.blue === blue;

/** The desk window, over the DevTools protocol. */
const desk = async () => {
  const target = await until(20_000, async () => (await (await fetch(`http://127.0.0.1:${DEBUG}/json`)).json()).find((t) => t.type === 'page' && t.url.includes('/app/')));
  if (!target) throw new Error('The desk window is not there.');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    ws.onopen = done;
    ws.onerror = () => fail(new Error('No connection to the desk window.'));
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
  };
  const send = (method, params = {}) =>
    new Promise((done, fail) => {
      const n = ++id;
      const late = setTimeout(() => fail(new Error(`${method} got no answer from the desk window.`)), 8000);
      waiting.set(n, (m) => {
        clearTimeout(late);
        waiting.delete(n);
        if (m.error) fail(new Error(`${method}: ${m.error.message}`));
        else done(m.result);
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const run = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`In the window: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const picture = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(box, `${name}.png`), Buffer.from(shot.data, 'base64'));
  };
  return { send, run, picture, close: () => ws.close() };
};

await group('match', async () => {
  await start();
  await setUp(8);
  await publish();
  await presence();
  await must('/api/match/load', { matchKey: 'qm1' });
  await must('/api/emergency/raise', { kind: 'hold', confirm: true });
  const early = await go('POST', '/api/match/start', { matchKey: 'qm1', confirm: true });
  const state = (await shown()).matches.byKey.qm1.state;
  check('a start during an emergency is refused', early.status !== 200 && /emergency/i.test(early.body.says ?? '') && state !== 'running', { status: early.status, says: early.body.says, match: state });
  await must('/api/emergency/clear', { confirm: true, id: (await shown()).alerts.emergency.eventId });
  await must('/api/match/unload', { matchKey: 'qm1' });
  await must('/api/match/load', { matchKey: 'qm1' });
  await must('/api/match/start', { matchKey: 'qm1' });
  await must('/api/review/adjust', { matchKey: 'qm1', values: { 's.blue.minorFouls': 2 }, reason: 'Two pins.' });
  // Two minor fouls by blue, 5 points each, go to red (demo-fictional-ftc).
  await sleep(1500);
  const live = (await shown()).live.qm1;
  check('an adjusted foul is on the live score', live?.find((s) => s.id === 'red')?.score === 10 && live?.find((s) => s.id === 'blue')?.score === 0, live ?? 'no live score');
  await finish('qm1');
  const before = await shown();
  // The live score stays up by design; the result and the rankings wait for the post.
  check('the result is not public before the post', before.results.qm1 === undefined && !before.rankings.standings && !before.cards, { results: Object.keys(before.results), standings: before.rankings.standings, cards: before.cards ?? null });
  await must('/api/match/post', { matchKey: 'qm1' });
  const posted = await shown();
  check('the match is scored, committed, and posted', is(posted.results.qm1, 10, 0) && posted.matches.byKey.qm1.state === 'posted' && posted.rankings.standings?.rows.length > 0, { scores: scores(posted.results.qm1), match: posted.matches.byKey.qm1.state });

  for (const page of ['/app/', '/s/display/', '/s/pit/', '/s/timer/', '/s/score/', '/s/ref/']) {
    const r = await fetch(BASE + page);
    check(`page ${page} is served`, r.status === 200 && /<html/i.test(await r.text()), r.status);
  }

  let window = await desk();
  await window.run('window.releaseCheckMark = 1');
  // A crashed page never answers.
  window.send('Page.crash').catch(() => {});
  await sleep(6000);
  window.close();
  const back = await until(30_000, async () => {
    try {
      window = await desk();
      const got = await window.run('({ text: document.body.innerText.length, same: window.releaseCheckMark === 1 })');
      if (got.text > 50) return got;
      window.close();
    } catch {
      // Not back yet; the check below fails if it never is.
    }
    return null;
  });
  const core = await answers();
  check('the desk window comes back after a crash of its page', Boolean(back) && !back.same && core, { window: back ?? 'not back', coreAnswers: core });
  if (back) {
    await window.picture('desk');
    window.close();
  }

  const deskBefore = (await go('GET', '/api/desk')).body;
  await stop();
  await start();
  await signIn('admin');
  const deskAfter = (await go('GET', '/api/desk')).body;
  const after = await shown();
  check(
    'after a kill and a new start, the event, the log, and the posted score are there',
    deskAfter.event?.name === 'Release check' && deskAfter.health.logOk === true && deskAfter.health.lastSeq >= deskBefore.health.lastSeq && is(after.results.qm1, 10, 0),
    { event: deskAfter.event?.name, logOk: deskAfter.health.logOk, entries: [deskBefore.health.lastSeq, deskAfter.health.lastSeq], scores: scores(after.results.qm1) },
  );
  check('the core reports the version', deskAfter.version === version, { core: deskAfter.version, wanted: version ?? 'none given' });
});

await group('stop-all', async () => {
  await start();
  await setUp(99, '2027-02-07');
  const k = (await must('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['20001', '20002'] }, { id: 'blue', teams: ['20003', '20004'] }] })).result.matchKey;
  // A practice match is loaded as it is opened.
  await presence();
  await must('/api/match/start', { matchKey: k, confirm: true });
  // The largest schedule the core takes, with enough search steps to last on a fast machine.
  let done = 0;
  const t0 = performance.now();
  const schedule = go('POST', '/api/schedule/generate', { matchesPerTeam: 20, minGapMatches: 1, seed: 'y', startAt: '2027-02-06T09:00:00.000-08:00', iterations: 8_000_000 }).then((r) => {
    done = performance.now() - t0;
    return r;
  });
  await sleep(700);
  let worst = 0;
  for (let i = 0; i < 10; i += 1) {
    const a = performance.now();
    await shown();
    worst = Math.max(worst, performance.now() - a);
    await sleep(60);
  }
  const busy = !done;
  const a = performance.now();
  const stopped = await go('POST', '/api/robot/stop-all');
  const ms = Math.round(performance.now() - a);
  const made = await schedule;
  const state = (await shown()).matches.byKey[k]?.state;
  say(`      Stop All ${ms} ms, slowest other answer ${Math.round(worst)} ms, schedule ${Math.round(done)} ms`);
  check('the schedule was still being made when Stop All was pressed', busy && made.status === 200, { stillRunning: busy, schedule: made.status, ms: Math.round(done) });
  check('Stop All answers within 1000 ms while a schedule is made', stopped.status === 200 && ms <= 1000, { status: stopped.status, ms });
  check('other requests answer within 1000 ms while a schedule is made', worst <= 1000, { slowestMs: Math.round(worst) });
  check('Stop All stops the running match', state === 'aborted', { match: state });
});

await group('window', async () => {
  await start();
  const window = await desk();
  const seen = await window.run('window.openarena.desktop.version');
  check('the window reports the version', seen === version, { window: seen, wanted: version ?? 'none given' });
  // Never reads what is on the clipboard.
  const pastes = await window.run(`(async () => {
    const a = document.createElement('textarea');
    document.body.append(a);
    a.focus();
    let n = 0;
    a.addEventListener('paste', (e) => { n++; e.preventDefault(); e.stopImmediatePropagation(); }, true);
    await window.openarena.desktop.paste();
    await new Promise((r) => setTimeout(r, 800));
    a.remove();
    return n;
  })()`);
  check('paste reaches a text field', pastes === 1, { pasteEvents: pastes });
  const may = await window.run(`(async () => {
    const o = {};
    for (const name of ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read']) o[name] = (await navigator.permissions.query({ name })).state;
    try { await navigator.mediaDevices.getUserMedia({ audio: true }); o.open = 'OPENED'; } catch (e) { o.open = e.name; }
    return o;
  })()`);
  const { open, ...states } = may;
  // A machine with no microphone says NotFoundError; the states above are what show the limit there.
  check('browser permissions stay limited', Object.values(states).every((s) => s === 'denied') && open !== 'OPENED', may);
  window.close();
});

await group('correction', async () => {
  await start();
  await setUp(8);
  await publish();
  for (const [matchKey, foul] of [['qm1', 'blue'], ['qm2', 'red'], ['qm3', 'blue']]) {
    await presence();
    await must('/api/match/load', { matchKey });
    await must('/api/match/start', { matchKey, confirm: true });
    await must('/api/review/adjust', { matchKey, values: { [`s.${foul}.minorFouls`]: 2 }, reason: 'Test.' });
    await sleep(500);
    await finish(matchKey);
    await must('/api/match/post', { matchKey });
  }
  const window = await desk();
  await window.run(`(async () => {
    for (const role of ['admin', 'official']) {
      const r = await fetch('/api/session/sign-in', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role, code: '${CODE}' }) });
      if (!r.ok) throw new Error('sign-in ' + r.status);
    }
  })()`);
  // React only sees a value set through the element's own setter.
  await window.run(`window.T = {
    button: (text) => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === text),
    set: (e, v) => {
      const kind = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(kind.prototype, 'value').set.call(e, v);
      e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    },
  }; 1`);
  const there = (expression) => until(10_000, () => window.run(expression));
  // Blue starts with 0: 9 minor fouls by red, 5 points each, make it 45.
  for (const [answer, picture, blue] of [['Keep the old result', 'correction-kept', 0], ['Yes, correct it anyway', 'correction-made', 45]]) {
    await window.run(`[...document.querySelectorAll('.nav-item')].find((b) => /Results/.test(b.innerText)).click()`);
    if (!(await there(`[...document.querySelectorAll('select option')].some((o) => o.value === 'qm1')`))) throw new Error('No correction form on Results.');
    await window.run(`T.set([...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'qm1')), 'qm1')`);
    const input = `[...document.querySelectorAll('.fix-table tbody tr')].find((r) => /minor foul/i.test(r.innerText))?.querySelector('input[aria-label^="Red"]')`;
    if (!(await there(`Boolean(${input})`))) throw new Error('No field for the minor fouls of red.');
    await window.run(`T.set(${input}, '9')`);
    await window.run(`(() => {
      const label = [...document.querySelectorAll('label')].find((l) => /Reason/.test(l.innerText));
      T.set(label.control ?? label.querySelector('input'), 'Test.');
    })()`);
    if (!(await there(`T.button('Correct the score')?.disabled === false`))) throw new Error('Correct the score stays off.');
    await window.run(`T.button('Correct the score').click()`);
    const question = await there(`T.button('${answer}')?.closest('[role=alert]')?.innerText ?? ''`);
    check(`the window asks before the correction (${answer})`, /Confirm to apply the correction/.test(question), question.slice(0, 200) || 'no question');
    await window.run(`T.button('${answer}').click()`);
    await sleep(2500);
    const page = await window.run(`({
      text: document.body.innerText.length,
      stop: [...document.querySelectorAll('button')].some((b) => /Stop All|Stop match/i.test(b.innerText)),
      emergency: [...document.querySelectorAll('button')].some((b) => /Emergency/i.test(b.innerText)),
      results: Boolean(document.querySelector('.fix-table')),
      fault: /stopped working/.test(document.body.innerText),
    })`);
    check(`the window is whole after "${answer}"`, page.text > 200 && page.stop && page.emergency && page.results && !page.fault, page);
    const result = (await shown()).results.qm1;
    check(`the score after "${answer}" is red 10, blue ${blue}`, is(result, 10, blue), scores(result));
    await window.picture(picture);
  }
  window.close();
});

// The fuses in apps/desktop/package.json check app.asar as it is read. One changed byte, in a copy, must not run.
await group('changed-asar', async () => {
  const copy = join(dir, 'app');
  cpSync(dirname(resolve(exe)), copy, { recursive: true });
  // The unchanged copy starts, so what refuses the changed one below is the change.
  app = launch(join(copy, basename(exe)));
  await up();
  await stop();
  const file = join(copy, 'resources', 'app.asar');
  const asar = readFileSync(file);
  const header = JSON.parse(asar.toString('utf8', 16, 16 + asar.readUInt32LE(12)));
  const main = header.files.dist.files['main.cjs'];
  // A space for a tab: the code stays the same code, so only the integrity check can refuse it.
  const at = asar.indexOf(0x20, 8 + asar.readUInt32LE(4) + Number(main.offset));
  asar[at] = 0x09;
  writeFileSync(file, asar);
  app = launch(join(copy, basename(exe)));
  let answered = false;
  await until(30_000, async () => (answered ||= await answers()) || app.exitCode !== null);
  check('a changed app.asar is refused', !answered && app.exitCode !== null && app.exitCode !== 0, { answered, exitCode: app.exitCode });
  await stop();
  rmSync(copy, { recursive: true, force: true });
});

say(failed.length ? `\n${failed.length} FAILED:\n  ${failed.join('\n  ')}` : '\nAll checks passed.');
process.exit(failed.length ? 1 : 0);
