import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ActionMenuItem {
  id: string;
  label: string;
  badge?: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  /** When set, renders an external link instead of a button */
  href?: string;
  onSelect?: () => void;
}

export interface ActionMenuProps {
  ariaLabel: string;
  items: ActionMenuItem[];
  buttonClassName?: string;
  size?: 'sm' | 'md';
}

const MENU_MIN_WIDTH = 200;
const VIEWPORT_MARGIN = 10;

/**
 * Accessible RTL-friendly vertical 3-dot (`⋮`) overflow menu.
 * Renders via portal with fixed viewport-clamped positioning so dropdowns inside
 * scrollable tables or overflow-hidden cards are never clipped and never expand page width past 100vw.
 */
export function ActionMenu({
  ariaLabel,
  items,
  buttonClassName,
  size = 'md',
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; maxWidth: number } | null>(
    null
  );
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const visibleItems = items.filter(Boolean);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;

    const updatePosition = () => {
      const btn = buttonRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = window.innerHeight;
      const maxWidth = Math.max(160, viewportWidth - VIEWPORT_MARGIN * 2);

      const measuredHeight = menuRef.current?.offsetHeight ?? visibleItems.length * 40 + 16;
      const menuHeight = Math.min(measuredHeight, viewportHeight - VIEWPORT_MARGIN * 2);
      const rawWidth = menuRef.current?.offsetWidth ?? MENU_MIN_WIDTH;
      const menuWidth = Math.min(Math.max(rawWidth, Math.min(MENU_MIN_WIDTH, maxWidth)), maxWidth);

      const spaceBelow = viewportHeight - rect.bottom;
      const openUpward = spaceBelow < menuHeight + VIEWPORT_MARGIN && rect.top > spaceBelow;
      let top = openUpward
        ? rect.top - menuHeight - 6
        : rect.bottom + 6;
      top = Math.max(
        VIEWPORT_MARGIN,
        Math.min(top, Math.max(VIEWPORT_MARGIN, viewportHeight - menuHeight - VIEWPORT_MARGIN))
      );

      // In RTL, the trigger is typically on the left edge; align menu's left edge with button's left edge,
      // then strictly clamp within [VIEWPORT_MARGIN, viewportWidth - menuWidth - VIEWPORT_MARGIN].
      let left = rect.left;
      if (left + menuWidth > viewportWidth - VIEWPORT_MARGIN) {
        left = rect.right - menuWidth;
      }
      const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - menuWidth - VIEWPORT_MARGIN);
      left = Math.max(VIEWPORT_MARGIN, Math.min(left, maxLeft));

      setCoords({ top, left, maxWidth });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, visibleItems.length]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !buttonRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (visibleItems.length === 0) return null;

  const sizeCls = size === 'sm' ? 'h-8 w-8 text-base' : 'h-9 w-9 text-lg';

  const menuNode = open ? (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      style={
        coords
          ? {
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              minWidth: `${Math.min(MENU_MIN_WIDTH, coords.maxWidth)}px`,
              maxWidth: `${coords.maxWidth}px`,
            }
          : {
              visibility: 'hidden',
              top: 0,
              left: 0,
              maxWidth: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
            }
      }
      className="no-print fixed z-50 max-h-[calc(100dvh-20px)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 text-right shadow-lg ring-1 ring-black/5"
    >
      {visibleItems.map((item) => {
        const rowCls = `flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-right text-xs font-semibold transition ${
          item.disabled
            ? 'cursor-not-allowed text-slate-400'
            : item.danger
              ? 'text-red-700 hover:bg-red-50'
              : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
        }`;

        return (
          <div key={item.id}>
            {item.dividerBefore && <div className="my-1 border-t border-slate-100" role="separator" />}
            {item.href ? (
              <a
                role="menuitem"
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
                className={rowCls}
              >
                <span className="min-w-0 break-words">{item.label}</span>
                <span aria-hidden="true" className="shrink-0 text-slate-400">
                  ↗
                </span>
              </a>
            ) : (
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  item.onSelect?.();
                }}
                className={rowCls}
              >
                <span className="min-w-0 break-words">{item.label}</span>
                {item.badge && (
                  <span className="shrink-0 rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-indigo-800">
                    {item.badge}
                  </span>
                )}
              </button>
            )}
          </div>
        );
      })}
    </div>
  ) : null;

  return (
    <div className="inline-flex shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className={
          buttonClassName ??
          `inline-flex ${sizeCls} items-center justify-center rounded-xl border border-slate-200 bg-white font-bold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600`
        }
      >
        <span aria-hidden="true" className="leading-none">
          ⋮
        </span>
      </button>

      {menuNode && (typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode)}
    </div>
  );
}
