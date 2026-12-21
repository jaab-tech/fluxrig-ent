import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { axisValue, niceTop } from '../components/Chart';
import { mergeBars, pickInterval, portsOf, StoredHistory, storedOf } from './StoredHistory';

describe('the stored history of the watched ports', () => {
  it('picks the narrowest interval that draws the span in at most 120 bars', () => {
    expect(pickInterval(30 * 60_000)).toBe(60);
    expect(pickInterval(3 * 3_600_000)).toBe(300);
    expect(pickInterval(30 * 3_600_000)).toBe(900);
    expect(pickInterval(400 * 24 * 3_600_000)).toBe(21600);
  });

  it('reads the ports of one Rack and of every Rack', () => {
    expect(portsOf('rack-1', ['codec.in', 'bad'])).toEqual([{ rack: 'rack-1', gear: 'codec', port: 'in' }]);
    expect(portsOf('', ['rack-2/codec.out', 'codec.in'])).toEqual([{ rack: 'rack-2', gear: 'codec', port: 'out' }]);
  });

  it('sums the records of the watched ports and finds the oldest', () => {
    const storage = {
      ports: [
        { rack: 'rack-1', gear: 'codec', port: 'in', rows: 10, oldest: '2026-12-20T10:00:00Z' },
        { rack: 'rack-1', gear: 'codec', port: 'out', rows: 5, oldest: '2026-12-20T09:00:00Z' },
        { rack: 'rack-1', gear: 'other', port: 'in', rows: 99, oldest: '2026-12-01T00:00:00Z' },
      ],
    };
    const watched = portsOf('rack-1', ['codec.in', 'codec.out']);
    expect(storedOf(storage as never, watched)).toEqual({ rows: 15, oldest: '2026-12-20T09:00:00Z' });
    expect(storedOf(undefined, watched)).toEqual({ rows: 0, oldest: undefined });
  });

  it('adds the counts of several ports by interval, oldest first', () => {
    const bars = mergeBars([
      [
        { at: '2026-12-20T10:01:00Z', count: 2 },
        { at: '2026-12-20T10:00:00Z', count: 1 },
      ],
      [{ at: '2026-12-20T10:01:00Z', count: 3 }, { at: 'not a time' }],
    ]);
    expect(bars).toEqual([
      { at: Date.parse('2026-12-20T10:00:00Z'), count: 1 },
      { at: Date.parse('2026-12-20T10:01:00Z'), count: 5 },
    ]);
  });

  it('draws a bar per interval up to the read, and a bar loads the messages before its end', async () => {
    const at = Date.parse('2026-12-20T10:00:00Z');
    const onPick = vi.fn();
    render(
      <StoredHistory
        bars={[
          { at, count: 4 },
          { at: at + 120_000, count: 2 },
        ]}
        interval={60}
        readAt={at + 4 * 60_000}
        total={6}
        onPick={onPick}
      />,
    );
    const fig = screen.getByRole('figure', { name: 'Messages stored' });
    expect(fig.textContent).toContain('one bar each 1 min');
    // Two intervals hold records, so two bars load messages; the empty ones draw nothing to press.
    const buttons = screen.getAllByRole('button', { name: /Load the messages stored/ });
    expect(buttons).toHaveLength(2);
    await userEvent.click(buttons[1]);
    expect(onPick).toHaveBeenCalledWith(new Date(at + 180_000).toISOString());
  });

  it('draws nothing while nothing is stored', () => {
    const { container } = render(<StoredHistory bars={[]} interval={60} readAt={0} total={0} onPick={() => {}} />);
    expect(container.textContent).toBe('');
  });
});

describe('the vertical axis of a chart', () => {
  it('rounds the top to 1, 2 or 5 times a power of ten', () => {
    expect(niceTop(0)).toBe(1);
    expect(niceTop(0.3)).toBe(0.5);
    expect(niceTop(1)).toBe(1);
    expect(niceTop(1.2)).toBe(2);
    expect(niceTop(37)).toBe(50);
    expect(niceTop(51)).toBe(100);
  });

  it('writes a value with its unit', () => {
    expect(axisValue(50, '/s')).toBe('50 /s');
    expect(axisValue(0.25)).toBe('0.25');
    expect(axisValue(1 / 3, '/s')).toBe('0.33 /s');
  });
});
