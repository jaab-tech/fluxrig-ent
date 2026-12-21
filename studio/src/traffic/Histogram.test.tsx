import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { addCounts, HISTOGRAM_SECONDS } from './data';
import { Histogram } from './Histogram';

afterEach(() => vi.restoreAllMocks());

describe('the histogram of received messages', () => {
  it('adds the counts of a batch and forgets the seconds out of the window', () => {
    const now = 1_000_000;
    const prev = new Map([
      [now - HISTOGRAM_SECONDS, 9],
      [now - 1, 2],
    ]);
    const out = addCounts(prev, new Map([[now - 1, 3], [now, 1]]), now);
    expect([...out.entries()]).toEqual([
      [now - 1, 5],
      [now, 1],
    ]);
  });

  it('draws one column a second, the newest on the right, with the rate and the peak', () => {
    const now = 1_797_600_000;
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
    render(
      <Histogram
        perSecond={
          new Map([
            [now - 1, 18],
            [now - 30, 24],
            [now - HISTOGRAM_SECONDS - 5, 99],
          ])
        }
      />,
    );
    const fig = screen.getByRole('figure', { name: 'Messages received per second' });
    expect(within(fig).getByText('last second 18')).toBeTruthy();
    expect(within(fig).getByText('peak 24')).toBeTruthy();
    expect(within(fig).getByText('42 in the last 2 minutes')).toBeTruthy();
    const plot = within(fig).getByRole('img');
    expect(plot.children).toHaveLength(HISTOGRAM_SECONDS);
    const peak = plot.children[HISTOGRAM_SECONDS - 31].firstElementChild as HTMLElement;
    expect(peak.style.height).toBe('max(2px, 100%)');
    expect((plot.children[HISTOGRAM_SECONDS - 3].firstElementChild as HTMLElement).style.height).toBe('0px');
  });
});
