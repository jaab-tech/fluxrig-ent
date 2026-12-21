import { useEffect, useState } from 'react';

import { api } from '../api/client';
import type { components } from '../api/schema';

export type TapStorage = components['schemas']['api.TapStorageResponse'];

// readTapStorage reads what the Mixer stores of the taps opened with a keep.
// It gives null when the Mixer stores no tap records (tap.store.enabled is off)
// or did not answer.
export async function readTapStorage(): Promise<TapStorage | null> {
  const r = await api.GET('/taps/storage').catch(() => null);
  return r?.data ?? null;
}

// useTapStorage reads the storage once, and again each time reload changes.
// undefined while the first read is in flight.
export function useTapStorage(reload = 0): TapStorage | null | undefined {
  const [storage, setStorage] = useState<TapStorage | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void readTapStorage().then((s) => live && setStorage(s));
    return () => {
      live = false;
    };
  }, [reload]);
  return storage;
}

// durationMs reads a Go duration such as 24h, 1h30m or 45m0s, in ms. It gives
// 0 for a text it cannot read.
export function durationMs(text: string | undefined): number {
  if (!text) return 0;
  const re = /(\d+(?:\.\d+)?)(h|ms|m|s)/g;
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let ms = 0;
  let read = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    ms += Number(m[1]) * unit[m[2]];
    read += m[0].length;
  }
  return read === text.length ? ms : 0;
}

// The keeps Studio offers when it opens a tap, in Go duration text. Only those
// within the Mixer's tap.store.max_keep are offered, and that maximum too.
export const KEEP_CHOICES = ['15m', '1h', '8h', '24h'];

export function keepChoices(maxKeep: string | undefined): string[] {
  const max = durationMs(maxKeep);
  if (max <= 0) return [];
  const out = KEEP_CHOICES.filter((k) => durationMs(k) < max);
  out.push(KEEP_CHOICES.find((k) => durationMs(k) === max) ?? maxKeep!);
  return out;
}
