/**
 * Finds every question the desk can ask by reading the pages, so a new one cannot forget the rule (11L-33): the second
 * half of a double tap never answers it. A question is a button that comes up after a press or an answer of the core.
 * It is in a Modal, which waits by itself, in a <Settle>, or it is a <Go>. The few others are listed here with why.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../src', import.meta.url));
const files = readdirSync(src, { recursive: true }).map(String).filter((f) => f.endsWith('.tsx'));
const read = (f: string) => ts.createSourceFile(f, readFileSync(join(src, f), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const parsed = files.map((f) => ({ file: relative('.', f).replaceAll('\\', '/'), tree: read(f) }));

const walk = (n: ts.Node, see: (n: ts.Node) => void) => {
  see(n);
  n.forEachChild((c) => walk(c, see));
};
type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (n: ts.Node): n is Tag => ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n);
const nameOf = (t: Tag) => t.tagName.getText();
const attr = (t: Tag, name: string) => t.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name)?.getText();
/** Waits by itself, or makes what is in it wait. */
const WAITS = /^(Modal|PitsModal|Ask|Settle|Go)$/;

const ASKS = /^on(Yes|No|Answer|Cancel|Close|Confirm|Continue)$/;

/** The component a node is written in. */
function component(n: ts.Node): ts.Node | null {
  for (let p: ts.Node | undefined = n; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && /^[A-Z]/.test(p.name?.text ?? '')) return p;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && /^[A-Z]/.test(p.name.text) && p.initializer && ts.isArrowFunction(p.initializer)) return p;
  }
  return null;
}
const waits = (n: ts.Node) => {
  for (let p: ts.Node | undefined = n; p; p = p.parent) if (ts.isJsxElement(p) && WAITS.test(nameOf(p.openingElement))) return true;
  return false;
};

/** Components with a press of their own that nothing makes wait. */
const presses = new Set<string>();
for (const { tree } of parsed)
  walk(tree, (n) => {
    if (!isTag(n) || nameOf(n) !== 'button' || waits(n)) return;
    const c = component(n) as ts.FunctionDeclaration | ts.VariableDeclaration | null;
    if (c?.name) presses.add(c.name.getText());
  });

/** Every press that shows only after something else happened on the page, and that does not wait. */
function questions(): string[] {
  const found: string[] = [];
  for (const { file, tree } of parsed) {
    const names = new Map<ts.Node, Set<string>>();
    walk(tree, (n) => {
      if (!ts.isVariableDeclaration(n) || !ts.isArrayBindingPattern(n.name) || !/^useState\b/.test(n.initializer?.getText() ?? '')) return;
      const at = component(n);
      const first = n.name.elements[0];
      if (at && first && ts.isBindingElement(first)) names.set(at, (names.get(at) ?? new Set()).add(first.name.getText()));
    });
    // A name worked out from a state says the same as the state.
    walk(tree, (n) => {
      if (!ts.isVariableDeclaration(n) || !ts.isIdentifier(n.name) || !n.initializer || ts.isArrowFunction(n.initializer) || ts.isCallExpression(n.initializer) && /^(useCallback|useMemo|useRef|useStore|useState)$/.test(n.initializer.expression.getText())) return;
      const states = names.get(component(n)!);
      let from = false;
      walk(n.initializer, (x) => (from ||= ts.isIdentifier(x) && Boolean(states?.has(x.text)) && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x)));
      if (from) states!.add(n.name.text);
    });
    walk(tree, (n) => {
      if (!isTag(n) || waits(n)) return;
      // A stop never waits. A component asks when it is told how to say yes, no or close.
      if (nameOf(n) === 'button' ? /\bstop\b/.test(attr(n, 'className') ?? '') : !presses.has(nameOf(n)) || !n.attributes.properties.some((a) => ASKS.test(a.name?.getText() ?? ''))) return;
      const states = names.get(component(n)!) ?? new Set<string>();
      const uses = (e: ts.Node) => {
        let hit = false;
        walk(e, (x) => (hit ||= ts.isIdentifier(x) && states.has(x.text) && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x)));
        return hit;
      };
      let after = false;
      for (let child: ts.Node = n, p = n.parent; p && child !== component(n); child = p, p = p.parent) {
        if (ts.isConditionalExpression(p) && child !== p.condition) after ||= uses(p.condition);
        if (ts.isBinaryExpression(p) && child === p.right) after ||= uses(p.left);
        // if (asking) return <the question/>
        if (ts.isIfStatement(p) && child !== p.expression) after ||= uses(p.expression);
      }
      // One button that turns into its own answer.
      if (nameOf(n) === 'button' && ts.isJsxElement(n.parent))
        for (const c of n.parent.children) if (ts.isJsxExpression(c) && c.expression) walk(c.expression, (x) => (after ||= ts.isConditionalExpression(x) && uses(x.condition)));
      if (!after) return;
      const words = nameOf(n) === 'button' && ts.isJsxElement(n.parent) ? n.parent.children.map((c) => c.getText().trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ') : `<${nameOf(n)}>`;
      found.push(`${file}: ${words.slice(0, 60)}`);
    });
  }
  return found;
}

/** Presses that come up after something else and need no wait, because a second tap does nothing that matters. */
const FINE: Record<string, string> = {
  "pages/allinone/Recount.tsx: {open ? 'One yes is missing' : 'Count again'}": 'Opens a dialog, which waits',
  "pages/Crew.tsx: Start with the full crew": 'Its place goes to a page with no question',
  "pages/Crew.tsx: {view.pinSet ? 'Change the PIN' : 'Set the PIN'}": 'Opens a dialog, which waits',
  "pages/DayPlan.tsx: Go to the questions": 'Opens a tab',
  "pages/Join.tsx: Go to Displays": 'Opens a page',
  "pages/Join.tsx: Save a PDF to print": 'Saves a file',
  "pages/Join.tsx: Show one at a time": 'Shows the same codes another way',
  "pages/Matches.tsx: Go on without it…": 'Opens a dialog, which waits',
  "pages/Matches.tsx: Use another tablet": 'Opens a page',
  "pages/Results.tsx: {on ? 'Take back' : 'Disqualify'}": 'Changes a form that is not sent',
  "pages/ScheduleChanges.tsx: Preview": 'Changes nothing, and Apply keeps its own place',
  "pages/Settings.tsx: Turn on robot control test": 'Opens Robot control when it worked',
  "pages/Settings.tsx: Turn off robot control": 'The form that takes its place asks for the admin code',
  "shell/Menu.tsx: <span className=\"menu-icon\" aria-hidden=\"true\"> {it.checked ": 'A menu opens beside its button',
  "pages/allinone/MatchBoard.tsx: Not now": 'Quiets a reminder',
  "pages/day/Awards.tsx: Earlier": 'Changes a plan nobody sees yet, with Undo',
  "pages/day/Awards.tsx: Later": 'Changes a plan nobody sees yet, with Undo',
  "pages/day/Awards.tsx: <DayIcon name=\"x\" size={18} /> Remove": 'Changes a plan nobody sees yet, with Undo',
  "pages/event/EventSettingsPages.tsx: <FixMistake>": 'Nothing is saved before the reason and the admin code',
  "pages/event/EventSettingsPages.tsx: FIX": 'Opens a form',
  "pages/event/EventSettingsPages.tsx: {c} ALLIANCES": 'Shows another list',
  "pages/playoffs/RollCall.tsx: {`${i * PAGE + 1} TO ${i * PAGE + p.length}`} <small>{open >": 'Shows other teams',
  "pages/playoffs/RollCall.tsx: {showCaptains ? 'ROLL CALL' : 'THE CAPTAINS'}": 'Shows another list',
  "pages/robot/Bench.tsx: {open ? 'Close' : 'Open'}": 'Shows more of a list',
  'App.tsx: Restart OpenArena now': 'It is up while the core is down, and asks nothing',
  "pages/Crew.tsx: <Icon name=\"undo\" size={18} /> {`Undo: back to ${undo.words}": 'Puts back what was there',
  'pages/Crew.tsx: Edit names': 'Opens boxes to type in',
  "pages/DayPlan.tsx: See {many(pending.length, 'new time')}": 'Drawn in the footer, which waits',
  "pages/DayPlan.tsx: <DayIcon name=\"calendar\" /> {busy === 'schedule' ? 'Making i": 'Drawn in the footer, which waits',
  "pages/DayPlan.tsx: {canAccept ? 'Publish anyway' : 'Publish the schedule'}": 'Drawn in the footer, which waits',
  'pages/DayPlan.tsx: <Fixes>': 'Changes a plan nobody sees yet, with Undo',
  'pages/DayPlan.tsx: {name}': 'Opens a tab',
  'pages/Crowd.tsx: <Icon name="back" size={22} />': 'Goes back a page',
  'pages/Crowd.tsx: {name}': 'Opens a tab',
  'pages/Crowd.tsx: <Icon name="displays" size={18} /> FIND A SCREEN': 'Each screen shows its name again, and nothing else',
  'pages/Crowd.tsx: <Icon name="plus" size={18} /> ADD A CARD': 'Opens a dialog, which waits',
  'pages/Event.tsx: <Icon name="back" size={24} />': 'Goes back a page',
  'pages/Join.tsx: Open a tab to print': 'Opens a tab',
  'pages/Join.tsx: Print': 'Prints',
  "pages/Pits.tsx: {keptFor.trim() ? 'Keep it' : 'Mark as not usable'}": 'Its words follow what is typed',
  'pages/Robot.tsx: Go to Settings': 'Opens a page',
  'pages/ScheduleFit.tsx: <Icon name="x" size={14} />': 'Takes a day out of a form that is not sent',
  'pages/Teams.tsx: <Icon name="plus" size={14} /> Add a team': 'Adds an empty row',
  'pages/Teams.tsx: Add a team': 'Adds an empty row',
  'shell/MenuBar.tsx: <PopupMenu>': 'A menu opens beside its button',
  "pages/day/Blocks.tsx: <KindIcon kind={icon} /> <b>{name}</b> <small>{has ? 'It is ": 'Changes a plan nobody sees yet, with Undo',
  "pages/day/Blocks.tsx: <span className=\"day-name\"> <b>{all ? 'Fewer blocks' : `${ea": 'Shows more of a list',
  'pages/day/Blocks.tsx: <Where>': 'Changes a plan nobody sees yet, with Undo',
  'pages/day/Questions.tsx: As many as fit': 'Changes a plan nobody sees yet, with Undo',
  "pages/day/Questions.tsx: {more ? 'Less' : 'More'}": 'Shows more of a form',
  "pages/event/FixMistake.tsx: {value === GOAL_OFF ? 'KEEP THE BONUS' : 'REMOVE THE BONUS'}": 'Nothing is saved before the reason and the admin code',
  "pages/event/FixMistake.tsx: {agreed ? <Icon name=\"check\" /> : null} {agreed ? `SAID YES ": 'Nothing is saved before the reason and the admin code',
  "pages/playoffs/stage.tsx: <Ico n={typing ? 'x' : 'pen'} /> {typing ? 'ALL TEAMS' : 'TY": 'Changes how a team is picked',
};

/** The same way out to the same page, in the strip and in the question about a damaged log. */
const GOES_THERE = 'Open this backup on Reports';

describe('every confirm step on the desk', () => {
  it('is a Modal when it is a dialog', () => {
    const own = parsed.flatMap(({ file, tree }) => {
      const out: string[] = [];
      walk(tree, (n) => isTag(n) && file !== 'shell/Modal.tsx' && (/dialog/.test(attr(n, 'role') ?? '') || nameOf(n) === 'dialog') && out.push(`${file}: ${attr(n, 'role') ?? 'dialog'}`));
      if (/\b(window\.)?confirm\(/.test(tree.text)) out.push(`${file}: confirm()`);
      return out;
    });
    expect(own).toEqual([]);
  });

  it('waits before it takes an answer', () => {
    const found = questions();
    expect(found.filter((q) => !(q in FINE))).toEqual([]);
    // A press that is gone leaves the list too.
    expect(Object.keys(FINE).filter((q) => !found.includes(q))).toEqual([]);
  });

  it('answers with other words than the press that asked', () => {
    // Every button of the desk outside a dialog, against the answers of the dialogs in the same file.
    const same = parsed.flatMap(({ file, tree }) => {
      const openers = new Set<string>();
      const answers: string[] = [];
      walk(tree, (n) => {
        if (!ts.isJsxElement(n) || nameOf(n.openingElement) !== 'button') return;
        const words = n.children.filter((c) => !ts.isJsxElement(c) && !ts.isJsxSelfClosingElement(c)).map((c) => c.getText().trim()).join(' ').trim().replace(/…$/, '');
        let inActions = false;
        for (let p: ts.Node | undefined = n; p; p = p.parent) inActions ||= ts.isJsxAttribute(p) && p.name.getText() === 'actions' && WAITS.test(nameOf(p.parent.parent as Tag));
        if (inActions) answers.push(words);
        else if (words) openers.add(words);
      });
      return answers.filter((w) => openers.has(w) && w !== GOES_THERE && !/^(Cancel|Close|Go back|Done)$/i.test(w)).map((w) => `${file}: ${w}`);
    });
    expect(same).toEqual([]);
  });
});

/** Every node of the pages that a check picks, with its file. */
function where(pick: (n: ts.Node) => boolean): Array<{ file: string; node: ts.Node }> {
  const out: Array<{ file: string; node: ts.Node }> = [];
  for (const { file, tree } of parsed) walk(tree, (n) => { if (pick(n)) out.push({ file, node: n }); });
  return out;
}
const under = (n: ts.Node, see: (p: ts.Node) => boolean): boolean => (n.parent ? see(n.parent) || under(n.parent, see) : false);
const inDialog = (n: ts.Node) => under(n, (p) => ts.isJsxElement(p) && /^(Modal|Ask)$/.test(nameOf(p.openingElement))) || under(n, (p) => ts.isJsxAttribute(p) && p.name.getText() === 'onYes');

describe('what cannot be undone asks first', () => {
  it('publishing the bracket (L9) and starting a crew (L13) are answers to a question', () => {
    const calls = where((n) => ts.isCallExpression(n) && ((/run$/.test(n.expression.getText()) && n.arguments[0]?.getText() === "'/api/playoffs/bracket/publish'" && n.arguments.length > 1) || (n.expression.getText() === 'save' && n.arguments[0]?.getText() === 'view.starting')));
    expect(calls.map((c) => c.file.split('/').pop()).sort()).toEqual(['Crew.tsx', 'Playoffs.tsx']);
    expect(calls.filter((c) => !inDialog(c.node)).map((c) => c.file)).toEqual([]);
  });

  it('publishing from Day plan waits for a yes to past start times (L23)', () => {
    const buttons = where((n) => isTag(n) && nameOf(n) === 'button' && /\/api\/day\/publish/.test(attr(n, 'onClick') ?? ''));
    expect(buttons).toHaveLength(2);
    for (const b of buttons) expect(attr(b.node as Tag, 'disabled')).toContain('!pastOk');
  });

  it('the hold dialog goes on the body, never inside a panel that colors its text (L16)', () => {
    const dialogs = where((n) => isTag(n) && nameOf(n) === 'HoldDialog');
    expect(dialogs.length).toBeGreaterThan(1);
    expect(dialogs.filter((d) => !under(d.node, (p) => ts.isCallExpression(p) && p.expression.getText() === 'createPortal')).map((d) => d.file)).toEqual([]);
  });
});
