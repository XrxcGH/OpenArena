/**
 * The bench report for one hub, as Markdown and as JSON. It names the hub by
 * the label a person gave it, never a person or a place, and never a
 * password (OpenArena never reads one).
 */

import {
  BENCH_OPMODES,
  BENCH_PASS_MAX_AGE_DAYS,
  BENCH_RULES,
  BENCH_TESTS,
  BENCH_VIDEO_FPS,
  UNVERIFIED_LABEL,
  benchFields,
  benchVariantStatus,
  framesToMs,
  type BenchGate,
  type BenchHub,
  type BenchResultRecord,
  type BenchValue,
} from '@openarena/domain';
import type { BenchRulesRecord } from './store.js';

export interface BenchReportInput {
  hub: BenchHub;
  results: BenchResultRecord[];
  gate: BenchGate;
  rules: BenchRulesRecord | null;
  openArenaVersion: string;
  now: Date;
}

const STATUS_WORDS = { pass: 'Passed', fail: 'Failed', notRun: 'Not run', stale: 'Out of date' } as const;

function cell(v: BenchValue | undefined, kind?: string): string {
  if (v === undefined || v === null || v === '') return 'not entered';
  if (v === true) return 'yes';
  if (v === false) return 'no';
  if (kind === 'frames' && typeof v === 'number') return `${v} frames (${framesToMs(v)} ms)`;
  return String(v).replace(/\|/g, '/').replace(/\r?\n/g, ' ');
}

export function benchReportMarkdown(input: BenchReportInput): string {
  const { hub, results, gate, rules, openArenaVersion, now } = input;
  const out: string[] = [];
  out.push(`# Bench report: ${hub.label}`, '');
  out.push(`> ${UNVERIFIED_LABEL}`, '');
  out.push(`Made ${now.toISOString()} by OpenArena ${openArenaVersion}.`, '');
  out.push('## Hub', '');
  out.push(`- Hub name: ${hub.label}`);
  out.push(`- Hub serial number: ${hub.serial}`);
  out.push(`- Wi-Fi network: ${hub.ssid ?? 'not read'}`);
  out.push(`- Hub hardware address: ${hub.bssid ?? 'not read'}${hub.bssidTyped ? ' (typed by hand)' : ''}`);
  out.push(`- Robot Controller app: ${hub.rcAppVersion ?? 'not entered'}`);
  out.push(`- Driver Station app: ${hub.dsAppVersion ?? 'not entered'}`);
  out.push(`- Robocol version: ${hub.robocolVersion ?? 'not read'}`);
  out.push(`- FTC SDK: ${hub.sdk ?? 'not read'}`, '');
  out.push('## Bench rules', '');
  if (rules) {
    out.push(`Confirmed ${rules.at} by ${rules.byRole}.`, '');
    for (const r of BENCH_RULES) out.push(`- [${rules.items.includes(r.id) ? 'x' : ' '}] ${r.text}`);
  } else out.push('Not confirmed on this hub.');
  out.push('');
  out.push('## Practice matches with this hub', '');
  if (gate.open) out.push('Allowed in Mode D, one robot, adults only. B8 to B16 have not run.');
  else {
    out.push('Locked.', '');
    for (const s of gate.says) out.push(`- ${s}`);
  }
  out.push('');
  const b0 = [...results].reverse().find((r) => r.test === 'B0' && r.result === 'pass');
  const baseline = typeof b0?.measured.stopFramesMedian === 'number' ? framesToMs(b0.measured.stopFramesMedian) : null;
  out.push('## Tests', '');
  for (const t of BENCH_TESTS) {
    for (const v of t.variants) {
      const s = benchVariantStatus(t.id, v.id, hub, results, openArenaVersion, now.getTime());
      out.push(`### ${t.title}${v.id ? `, variant ${v.label}` : ''}`, '');
      out.push(`- Result: ${STATUS_WORDS[s.status]}${s.latest ? ` (${s.latest.at}, by ${s.latest.byRole})` : ''}`);
      out.push(`- Trials: ${s.latest?.trials ?? 0} of a plan of ${v.plan}${v.planNote ? `. ${v.planNote}` : ''}`);
      out.push(`- Run by: ${v.automated ? 'OpenArena, with the person\'s entries' : 'the person, entered by hand'}`);
      if (t.id === 'B5' && baseline !== null) out.push(`- Driver Hub baseline from B0: ${baseline} ms median`);
      for (const line of s.says) if (s.status !== 'pass') out.push(`- ${line}`);
      if (s.latest) {
        out.push('', '| Field | Value |', '| --- | --- |');
        for (const f of benchFields(t, v.id)) out.push(`| ${f.label} | ${cell(s.latest.measured[f.key], f.kind)} |`);
        if (s.latest.notes) out.push('', `Notes: ${s.latest.notes.replace(/\r?\n/g, ' ')}`);
      }
      out.push('');
    }
  }
  out.push('## How these numbers were taken', '');
  out.push(`- ${BENCH_OPMODES.note} They are Groundwork-written minimal OpModes, not team code and not the SDK samples.`);
  out.push(`- Video times are frames at ${BENCH_VIDEO_FPS} frames per second, from a person's press on camera to the motor stopping: a conservative upper bound.`);
  out.push('- OpenArena\'s send record is a record of its own sends, not a capture of the air.');
  out.push('- Windows timers are about 15 ms; a send time can lag by one loop. Receive times use the high resolution clock.');
  out.push(`- A pass counts for ${BENCH_PASS_MAX_AGE_DAYS} days (proposed), only with the full plan, and only on the same hub software, Robot Controller app, and OpenArena build.`);
  out.push('');
  return out.join('\n');
}

export function benchReportJson(input: BenchReportInput): string {
  const { hub, results, gate, rules, openArenaVersion, now } = input;
  const tests = BENCH_TESTS.flatMap((t) =>
    t.variants.map((v) => {
      const s = benchVariantStatus(t.id, v.id, hub, results, openArenaVersion, now.getTime());
      return { test: t.id, variant: v.id, title: t.title, plan: v.plan, automated: v.automated, status: s.status, says: s.says, latest: s.latest };
    }),
  );
  return `${JSON.stringify({ unverified: UNVERIFIED_LABEL, madeAt: now.toISOString(), openArenaVersion, hub, rules, gate, tests, results }, null, 2)}\n`;
}
