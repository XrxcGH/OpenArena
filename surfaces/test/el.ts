/** A small stand-in DOM, for running a tablet page in Node. */

/** The stand-in document, when it tracks which box has the focus. */
const focusDoc = () => (globalThis as unknown as { document?: { active?: El | null } }).document;

export class El {
  children: Array<El | string> = [];
  parent: El | null = null;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  listeners = new Map<string, Array<(e: unknown) => void>>();
  value = '';
  disabled = false;
  private classes = new Set<string>();
  constructor(readonly tagName: string) {}
  classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on?: boolean) => void ((on ?? !this.classes.has(c)) ? this.classes.add(c) : this.classes.delete(c)),
  };
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === 'class') for (const c of v.split(' ')) this.classes.add(c);
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  toggleAttribute(k: string, on: boolean) {
    if (on) this.attrs.set(k, '');
    else this.attrs.delete(k);
  }
  private adopt(nodes: Array<El | string>) {
    for (const n of nodes) {
      if (typeof n === 'string') continue;
      n.remove();
      n.parent = this;
    }
    return nodes;
  }
  append(...nodes: Array<El | string>) {
    this.children.push(...this.adopt(nodes));
  }
  prepend(...nodes: Array<El | string>) {
    this.children.unshift(...this.adopt(nodes));
  }
  replaceChildren(...nodes: Array<El | string>) {
    for (const c of this.children) if (typeof c !== 'string') c.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  get isConnected() {
    return this.parent !== null;
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v: string) {
    this.replaceChildren(...(v ? [v] : []));
  }
  all(): El[] {
    return this.children.flatMap((c) => (typeof c === 'string' ? [] : [c, ...c.all()]));
  }
  contains(el: El) {
    return el === this || this.all().includes(el);
  }
  querySelectorAll() {
    return [];
  }
  querySelector() {
    return null;
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  click() {
    // A tapped button takes the focus from the box that had it.
    focusDoc()?.active?.blur();
    if (!this.disabled) for (const fn of this.listeners.get('click') ?? []) fn({});
  }
  /** Takes the focus. Only a stand-in document that names an `active` box keeps it. */
  focus() {
    const doc = focusDoc();
    if (doc && 'active' in doc) doc.active = this;
  }
  /** Gives the focus up, and tells every element around it, as a browser does. */
  blur() {
    const doc = focusDoc();
    if (doc?.active !== this) return;
    doc.active = null;
    for (let el: El | null = this; el; el = el.parent) for (const fn of el.listeners.get('focusout') ?? []) fn({});
  }
}
