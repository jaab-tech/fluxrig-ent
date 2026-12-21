import { useEffect } from 'react';

import { ResizeHandle } from '../components/resize';
import { mayLeave } from '../leave';
import { CloseIcon, DockIcon, FullIcon, WidenIcon } from './icons';

// The usual width of a docked sheet. The canvas ends where it starts.
const DOCKED_WIDTH = 'w-[max(50%,28rem)]';
export const BESIDE_DOCKED = 'right-[max(50%,28rem)]';
// The narrowest a sheet can be made.
export const SHEET_MIN = 360;

// An Escape that belongs to something inside the sheet: an open dialog, a menu,
// or the editor, which uses the key for its own panels.
function ownedByInner(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('[role="dialog"], dialog[open], .cm-editor, details[open], select') !== null;
}

// The sheet shows a page over the canvas. Wide, it leaves a strip of the canvas
// in view; docked, it takes the right half so the diagram can be read beside it;
// full, it takes the whole width beside the rail, for long lines such as the
// logs.
export function Sheet({
  docked,
  onDock,
  full,
  onFull,
  onClose,
  left,
  fullLeft,
  width,
  maxWidth,
  onWidth,
  phone = false,
  children,
}: {
  docked: boolean;
  onDock: (docked: boolean) => void;
  full: boolean;
  onFull: (full: boolean) => void;
  onClose: () => void;
  // Wide with its usual width, the sheet starts here, with a strip of the
  // canvas left in view.
  left: number;
  // Full width, the sheet starts here, after the rail.
  fullLeft: number;
  // The width the operator gave the sheet in this mode, or null for the usual.
  width: number | null;
  maxWidth: number;
  onWidth: (w: number | null) => void;
  // On a phone the sheet always takes the whole width, so it offers no other.
  phone?: boolean;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || ownedByInner(e.target)) return;
      if (document.querySelector('.modal-open, dialog[open]')) return;
      if (mayLeave()) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="region"
      aria-label="Sheet"
      className={`absolute inset-y-0 right-0 z-20 flex flex-col border-l border-base-300 bg-base-100 shadow-2xl ${!full && docked && width === null ? DOCKED_WIDTH : ''}`}
      style={full ? { left: fullLeft } : width !== null ? { width } : docked ? undefined : { left }}
    >
      {full ? null : (
        <ResizeHandle label="Resize the sheet" edge="left" width={width} min={SHEET_MIN} max={maxWidth} onWidth={onWidth} onReset={() => onWidth(null)} />
      )}
      <div className="flex shrink-0 items-center justify-end gap-1 border-b border-base-300 px-2 py-1">
        {full ? null : (
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1"
            aria-pressed={docked}
            onClick={() => onDock(!docked)}
            title={docked ? 'Widen the sheet' : 'Dock the sheet to the side, to read the canvas beside it'}
          >
            {docked ? <WidenIcon className="h-4 w-4" /> : <DockIcon className="h-4 w-4" />}
            {docked ? 'Widen' : 'Dock to the side'}
          </button>
        )}
        {phone ? null : (
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1"
            aria-pressed={full}
            onClick={() => onFull(!full)}
            title={full ? 'Give the canvas its place back' : 'Use the whole width beside the rail'}
          >
            <FullIcon className="h-4 w-4" />
            {full ? 'Exit full width' : 'Full width'}
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-xs gap-1" onClick={() => mayLeave() && onClose()} title="Close (Escape)">
          <CloseIcon className="h-4 w-4" />
          Close
        </button>
      </div>
      <div className={`min-h-0 flex-1 overflow-auto ${phone ? 'p-3' : 'p-6'}`}>{children}</div>
    </div>
  );
}
