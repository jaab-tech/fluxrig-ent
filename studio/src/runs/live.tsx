import { createContext, useContext } from 'react';

import { useLiveRuns, type Live } from './data';
import type { LiveRun } from './types';

// One stream of the runs going on for all of Studio: the canvas marks the
// gears of a run and the runs section lists it, from the same events.
const LiveContext = createContext<Live>({
  connected: false,
  runs: [],
  dropped: 0,
});

// A read session follows no run: the Mixer refuses it the stream.
export function LiveRunsProvider({ enabled = true, children }: { enabled?: boolean; children: React.ReactNode }) {
  const live = useLiveRuns(enabled);
  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

// useLive reads the runs going on. Outside LiveRunsProvider no run reports.
export function useLive(): Live {
  return useContext(LiveContext);
}

// The address of a run that reports, in the sheet.
export function livePath(r: Pick<LiveRun, 'controller' | 'run_id'>): string {
  return `/runs/live/${encodeURIComponent(r.controller)}/${encodeURIComponent(r.run_id)}`;
}

// going says a run still sends or is about to stop, as opposed to one that ended.
export const going = (r: Pick<LiveRun, 'state'>): boolean => r.state !== 'ended';
