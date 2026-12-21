import { useCallback, useEffect, useRef, useState } from 'react';

// How far one key press moves an edge, and with Shift held.
export const RESIZE_STEP = 16;
export const RESIZE_STEP_LARGE = 64;

// useStoredWidth is a width in pixels that the operator chose for a panel, kept
// in this browser. Null is the panel's own width. The page works without
// storage: the choice then lasts for the visit.
export function useStoredWidth(key: string): [number | null, (w: number | null) => void] {
  const [value, setValue] = useState<number | null>(() => {
    try {
      const n = Number(window.localStorage.getItem(key));
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  });
  const set = useCallback(
    (w: number | null) => {
      setValue(w);
      try {
        if (w === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, String(Math.round(w)));
      } catch {
        // Not kept.
      }
    },
    [key],
  );
  return [value, set];
}

// useElementWidth follows the width of an element, so a panel can be kept
// narrower than the space it is in.
export function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.getBoundingClientRect().width || window.innerWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

export function clamp(w: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(w, min), Math.max(min, max)));
}

// ResizeHandle is the edge of a panel that the operator drags to change its
// width. It sits inside the panel, which must be positioned. The arrow keys move
// it too, Home and End go to the narrowest and the widest, and a double click
// gives the panel its own width again.
export function ResizeHandle({
  label,
  edge,
  width,
  min,
  max,
  onWidth,
  onReset,
}: {
  label: string;
  // The edge of the panel the handle is on: a panel on the left of the screen
  // grows to the right, one on the right grows to the left.
  edge: 'left' | 'right';
  // The width of the panel, or null when it has its own and the handle measures it.
  width: number | null;
  min: number;
  max: number;
  onWidth: (w: number) => void;
  onReset: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const current = useCallback(() => width ?? ref.current?.parentElement?.getBoundingClientRect().width ?? min, [width, min]);
  const grow = edge === 'right' ? 1 : -1;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, width: current() };
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    onWidth(clamp(d.width + grow * (e.clientX - d.x), min, max));
  };
  const end = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? RESIZE_STEP_LARGE : RESIZE_STEP;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = current() + grow * step;
    else if (e.key === 'ArrowLeft') next = current() - grow * step;
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    if (next === null) return;
    e.preventDefault();
    onWidth(clamp(next, min, max));
  };

  // While dragging, the page does not select text, and the pointer keeps its shape.
  useEffect(() => {
    if (!dragging) return;
    const { userSelect, cursor } = document.body.style;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    return () => {
      document.body.style.userSelect = userSelect;
      document.body.style.cursor = cursor;
    };
  }, [dragging]);

  const now = width ?? undefined;
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, Math.round(max))}
      aria-valuenow={now === undefined ? undefined : Math.round(now)}
      tabIndex={0}
      title={`${label}. Drag, or use the arrow keys. Double click for the usual width.`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className={`group absolute inset-y-0 z-30 w-2 cursor-col-resize touch-none outline-none ${edge === 'right' ? '-right-1' : '-left-1'}`}
    >
      <span
        aria-hidden
        className={`absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 transition-colors ${
          dragging ? 'bg-primary' : 'bg-transparent group-hover:bg-primary/60 group-focus-visible:w-1 group-focus-visible:bg-primary'
        }`}
      />
    </div>
  );
}
