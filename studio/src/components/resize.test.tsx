import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { clamp, RESIZE_STEP, RESIZE_STEP_LARGE, ResizeHandle, useStoredWidth } from './resize';

const KEY = 'test.panel.width';

// A panel on one side of the screen, with its handle, as the shell puts them.
function Panel({ edge }: { edge: 'left' | 'right' }) {
  const [stored, setWidth] = useStoredWidth(KEY);
  const width = clamp(stored ?? 300, 200, 600);
  return (
    <div style={{ position: 'relative', width }} data-testid="panel">
      <ResizeHandle label="Resize the panel" edge={edge} width={width} min={200} max={600} onWidth={setWidth} onReset={() => setWidth(null)} />
    </div>
  );
}

const handle = () => screen.getByRole('separator', { name: 'Resize the panel' });
const width = () => screen.getByTestId('panel').style.width;

afterEach(() => {
  window.localStorage.clear();
});

describe('a resizable panel', () => {
  it('says its width and its bounds', () => {
    render(<Panel edge="right" />);
    expect(handle()).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle()).toHaveAttribute('aria-valuenow', '300');
    expect(handle()).toHaveAttribute('aria-valuemin', '200');
    expect(handle()).toHaveAttribute('aria-valuemax', '600');
  });

  it('grows towards the side it opens to, when dragged', () => {
    render(<Panel edge="right" />);
    fireEvent.pointerDown(handle(), { button: 0, clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 380, pointerId: 1 });
    expect(width()).toBe('380px');
    fireEvent.pointerMove(handle(), { clientX: 2000, pointerId: 1 });
    expect(width()).toBe('600px');
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 100, pointerId: 1 });
    expect(width()).toBe('600px');
    expect(window.localStorage.getItem(KEY)).toBe('600');
  });

  it('on the right of the screen, grows to the left', () => {
    render(<Panel edge="left" />);
    fireEvent.pointerDown(handle(), { button: 0, clientX: 1000, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 950, pointerId: 1 });
    expect(width()).toBe('350px');
  });

  it('moves with the keys, and goes back to its own width on a double click', () => {
    render(<Panel edge="right" />);
    fireEvent.keyDown(handle(), { key: 'ArrowRight' });
    expect(width()).toBe(`${300 + RESIZE_STEP}px`);
    fireEvent.keyDown(handle(), { key: 'ArrowLeft', shiftKey: true });
    expect(width()).toBe(`${300 + RESIZE_STEP - RESIZE_STEP_LARGE}px`);
    fireEvent.keyDown(handle(), { key: 'End' });
    expect(width()).toBe('600px');
    fireEvent.keyDown(handle(), { key: 'Home' });
    expect(width()).toBe('200px');
    fireEvent.doubleClick(handle());
    expect(width()).toBe('300px');
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps the width chosen in this browser', () => {
    window.localStorage.setItem(KEY, '420');
    render(<Panel edge="right" />);
    expect(width()).toBe('420px');
  });

  it('ignores a width that is not one', () => {
    window.localStorage.setItem(KEY, 'wide');
    render(<Panel edge="right" />);
    expect(width()).toBe('300px');
  });
});
