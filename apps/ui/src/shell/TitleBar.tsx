/**
 * The title bar: one neutral 40 px row above everything. Left, the menus
 * (File, Edit, View, Event, Help); centered in the window, "OpenArena", a rule,
 * and the page, event, and field mode; right, the beta chip and Settings. On
 * Windows the native window buttons sit over its right end. Everything that is
 * not a control is a drag region. There is no icon until OpenArena has one,
 * and never the Groundwork mark here.
 * Narrow windows drop center segments, then label text, then the center, and
 * last fold the menus into one Menu button (titlebarLayout.ts).
 * Alt or F10 moves to the menus; Alt plus a menu's underlined letter opens it.
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean). Values follow the Groundwork product UI guide.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BETA_LABEL, PRODUCT_NAME } from '@openarena/domain';
import { Icon } from './icons.js';
import { MenuBar, type MenuDef } from './MenuBar.js';
import { titlebarLayout, type TitlebarLayout } from './titlebarLayout.js';

export interface TitleMenu extends MenuDef {
  /** The access letter's index in the label (Alt plus that letter opens the menu). */
  access: number;
}

interface Fit {
  width: number;
  reserve: number;
  leftW: number;
  menuBtnW: number;
  actionsW: [number, number];
  segW: number[];
  segMinW: number[];
}

const CENTER_GAP = 16;
const ACTIONS_MARGIN = 8;

function accessLabel(label: string, at: number): ReactNode {
  return (
    <span className="tb-menu-label">
      {label.slice(0, at)}
      <span className="tb-access">{label.charAt(at)}</span>
      {label.slice(at + 1)}
    </span>
  );
}

function MenuWord() {
  return (
    <span className="tb-menu-label with-icon">
      <Icon name="menu" size={16} />
      Menu
    </span>
  );
}

export function TitleBar({ menus, segments, onSettings, settingsCurrent, modal }: { menus: TitleMenu[]; segments: string[]; onSettings: () => void; settingsCurrent: boolean; modal: boolean }) {
  const headerRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [altHint, setAltHint] = useState(false);
  const [blurred, setBlurred] = useState(false);
  const [fit, setFit] = useState<Fit | null>(null);
  const [tick, setTick] = useState(0);
  const all = [PRODUCT_NAME, ...segments.filter((s) => s.trim())];
  const segKey = all.join('\u0000');

  // Alt alone (pressed and released) or F10 moves to the menus; Alt plus a letter opens that menu.
  useEffect(() => {
    let altAlone = false;
    const onDown = (e: KeyboardEvent) => {
      if (modal) return;
      if (e.key === 'Alt') {
        altAlone = true;
        setAltHint(true);
        return;
      }
      altAlone = false;
      if (e.key === 'F10' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setOpenId(folded ? 'menu' : menus[0]?.id ?? null);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
        const k = e.key.toLowerCase();
        const m = menus.find((x) => x.label.charAt(x.access).toLowerCase() === k);
        if (m) {
          e.preventDefault();
          setOpenId(folded ? 'menu' : m.id);
        }
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return;
      if (altAlone && !modal) {
        headerRef.current?.querySelector<HTMLElement>('.tb-menu-btn[tabindex="0"]')?.focus();
      } else setAltHint(false);
      altAlone = false;
    };
    const onBlur = () => {
      setBlurred(true);
      setAltHint(false);
    };
    const onFocus = () => setBlurred(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  });

  // Measure every form off screen, so the level never depends on the form on screen.
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener('resize', on);
    void document.fonts?.ready.then(on);
    return () => window.removeEventListener('resize', on);
  }, []);
  useLayoutEffect(() => {
    const header = headerRef.current;
    const m = measureRef.current;
    if (!header || !m) return;
    const w = (sel: string) => m.querySelector<HTMLElement>(sel)?.offsetWidth ?? 0;
    const segW = all.map((_, i) => w(`[data-m="seg-${i}"]`));
    const segMinW = all.map((_, i) => (i === 0 ? segW[0]! : Math.min(segW[i]!, w(`[data-m="segm-${i}"]`))));
    const next: Fit = {
      width: header.clientWidth,
      reserve: parseFloat(getComputedStyle(header).paddingRight) || 0,
      leftW: w('[data-m="left"]'),
      menuBtnW: w('[data-m="menubtn"]'),
      actionsW: [w('[data-m="act-l"]') + ACTIONS_MARGIN, w('[data-m="act-i"]') + ACTIONS_MARGIN],
      segW,
      segMinW,
    };
    setFit((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [tick, segKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const layout: TitlebarLayout = fit ? titlebarLayout({ ...fit, gap: CENTER_GAP }) : { level: 0, count: all.length, ellipsize: [] };
  const count = Math.min(layout.count, all.length);
  const iconOnly = layout.level >= 2;
  const folded = layout.level === 4;

  const foldedMenus: MenuDef[] = [
    {
      id: 'menu',
      label: 'Menu',
      items: () => menus.flatMap((m, i) => [...(i ? [{ kind: 'sep' as const }] : []), { kind: 'title' as const, label: m.label }, ...m.items()]),
    },
  ];

  const actions = (forMeasure: boolean, icons: boolean) => {
    const Tag = (forMeasure ? 'span' : 'button') as 'button';
    return (
      <>
        <span className="tb-beta" title="A beta build for in-house testing">
          {BETA_LABEL}
        </span>
        <Tag
          className={`tb-action${icons ? ' icon-only' : ''}${settingsCurrent && !forMeasure ? ' current' : ''}`}
          {...(forMeasure ? {} : { type: 'button' as const, onClick: onSettings, title: 'Settings', 'aria-label': icons ? 'Settings' : undefined, 'aria-current': settingsCurrent ? ('page' as const) : undefined })}
        >
          <span className="tb-action-icon" aria-hidden="true">
            <Icon name="gear" size={16} />
          </span>
          {!icons ? <span className="tb-action-label">Settings</span> : null}
        </Tag>
      </>
    );
  };

  const segmentEl = (text: string, i: number, ellipsized: boolean, measure?: string) => (
    <span key={i} className={`tb-seg${i === 1 ? ' tb-seg-first' : ''}${ellipsized ? ' tb-ell' : ''}`} data-m={measure}>
      <span className="tb-seg-sep" aria-hidden="true" />
      <span className="tb-seg-text">{text}</span>
    </span>
  );

  const classes = ['titlebar', `tb-level-${layout.level}`, menuOpen ? 'menu-open' : '', blurred ? 'blurred' : '', altHint ? 'alt-hint' : ''].filter(Boolean).join(' ');

  return (
    <header
      ref={headerRef}
      className={classes}
      aria-label={PRODUCT_NAME}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !(e.relatedTarget as Element | null)?.closest?.('.menu')) setAltHint(false);
      }}
    >
      <div className="tb-left">
        <div className="tb-menus">
          <MenuBar
            menus={folded ? foldedMenus : menus}
            label="Application menu"
            labelFor={(id) => (id === 'menu' ? <MenuWord /> : accessLabel(menus.find((m) => m.id === id)?.label ?? id, menus.find((m) => m.id === id)?.access ?? 0))}
            keyShortcutFor={(id) => {
              if (id === 'menu') return 'F10';
              const m = menus.find((x) => x.id === id);
              return m ? `Alt+${m.label.charAt(m.access).toUpperCase()}` : undefined;
            }}
            openId={openId}
            onOpenChange={(id) => {
              setMenuOpen(id !== null);
              setOpenId(id);
            }}
            inert={modal}
          />
        </div>
      </div>

      <div className="tb-center" style={layout.level === 3 || count === 0 ? { visibility: 'hidden' } : undefined}>
        <span className="tb-app">{PRODUCT_NAME}</span>
        {all.slice(1, Math.max(1, count)).map((s, j) => segmentEl(s, j + 1, layout.ellipsize.includes(j + 1)))}
      </div>

      <div className={`tb-actions${iconOnly ? ' icon-only' : ''}`} role="group" aria-label="Quick actions">
        {actions(false, iconOnly)}
      </div>

      <div className="tb-measure" ref={measureRef} aria-hidden="true">
        <div className="tb-measure-inner">
          <div className="tb-left" data-m="left">
            <div className="tb-menus">
              <div className="tb-menubar">
                {menus.map((m) => (
                  <span key={m.id} className="tb-menu-btn">
                    {accessLabel(m.label, m.access)}
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="tb-left" data-m="menubtn">
            <div className="tb-menus">
              <div className="tb-menubar">
                <span className="tb-menu-btn">
                  <MenuWord />
                </span>
              </div>
            </div>
          </div>
          <div className="tb-actions" data-m="act-l">
            {actions(true, false)}
          </div>
          <div className="tb-actions icon-only" data-m="act-i">
            {actions(true, true)}
          </div>
          <div className="tb-center-m">
            <span className="tb-app" data-m="seg-0">
              {PRODUCT_NAME}
            </span>
          </div>
          {all.slice(1).map((s, j) => (
            <div key={`f${j}`} className="tb-center-m">
              {segmentEl(s, j + 1, false, `seg-${j + 1}`)}
            </div>
          ))}
          {all.slice(1).map((s, j) => (
            <div key={`e${j}`} className="tb-center-m">
              {segmentEl(s, j + 1, j + 1 >= 2, `segm-${j + 1}`)}
            </div>
          ))}
        </div>
      </div>
    </header>
  );
}
