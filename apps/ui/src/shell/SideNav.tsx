import { useEffect, useRef, useState } from 'react';
import { PAGE_SECTIONS, type PageEntry } from '../pages/index.js';
import { Icon } from './icons.js';

/** The side menu. `overlay` is a narrow window's rail opened over the page: Escape or leaving it closes it. */
export function SideNav({
  pages,
  current,
  collapsed,
  overlay,
  onGo,
  onToggle,
  onCloseOverlay,
}: {
  pages: PageEntry[];
  current: string;
  collapsed: boolean;
  overlay: boolean;
  onGo: (id: string) => void;
  onToggle: () => void;
  onCloseOverlay: () => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(false);

  // Only a page change scrolls the menu: it opens at the top when the shell comes back.
  const shown = useRef(current);
  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    navRef.current?.querySelector('.nav-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  // The foot fades the items above it while more are below.
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const update = () => setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, []);

  const toggleLabel = collapsed ? 'Expand the side menu' : 'Collapse the side menu';
  return (
    <>
      <nav
        ref={navRef}
        className="nav"
        aria-label="Pages"
        onKeyDown={(e) => {
          if (overlay && e.key === 'Escape') {
            onCloseOverlay();
            toggleRef.current?.focus();
          }
        }}
        onBlur={(e) => {
          const to = e.relatedTarget as Node | null;
          if (overlay && to && !e.currentTarget.contains(to)) onCloseOverlay();
        }}
      >
        {PAGE_SECTIONS.map((section) => (
          <div className="nav-section" key={section} role="group" aria-label={section}>
            <div className="nav-section-title" aria-hidden="true">
              {section}
            </div>
            {pages
              .filter((p) => (p.section ?? PAGE_SECTIONS[0]) === section)
              .map((p) => (
                <button key={p.id} type="button" className={`nav-item${p.id === current ? ' active' : ''}`} aria-current={p.id === current ? 'page' : undefined} title={collapsed ? p.label : undefined} onClick={() => onGo(p.id)}>
                  <span className="nav-icon" aria-hidden="true">
                    <Icon name={p.icon ?? p.id} />
                  </span>
                  <span className="nav-label truncate">{p.label}</span>
                </button>
              ))}
          </div>
        ))}
        <div className={`nav-foot${more ? ' has-more' : ''}`}>
          <button ref={toggleRef} type="button" className="nav-collapse-btn" onClick={onToggle} title={toggleLabel} aria-label={toggleLabel} aria-expanded={!collapsed}>
            <span className="nav-collapse-icon" aria-hidden="true">
              <Icon name={collapsed ? 'unfold' : 'fold'} size={16} />
            </span>
            <span className="nav-collapse-text" aria-hidden="true">
              Collapse
            </span>
          </button>
        </div>
      </nav>
      {overlay ? <div className="nav-scrim fade-in" onClick={onCloseOverlay} aria-hidden="true" /> : null}
    </>
  );
}
