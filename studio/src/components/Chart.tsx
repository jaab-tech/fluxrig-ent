import { useEffect, useRef } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';

import { useTheme } from '../theme/ThemeProvider';

// What a chart is drawn with: it is made again when the theme or the shape of
// the series changes, and only its data is replaced when the numbers change.
export type ChartKind = 'bars' | 'line';

type Props = {
  kind: ChartKind;
  // The x values are positions (bars) or seconds (line); each series is its own y values.
  x: number[];
  y: number[];
  // For bars: the label under each bar.
  labels?: string[];
  yLabel: string;
  // The unit after each value of the vertical axis, such as "/s".
  yUnit?: string;
  height: number;
  label: string;
};

// The colours of the page in each theme, so a chart reads in both.
const INK = { light: { axis: '#6b7280', grid: '#e5e7eb', line: '#4f46e5', fill: 'rgba(79,70,229,0.55)' }, dark: { axis: '#9ca3af', grid: '#374151', line: '#818cf8', fill: 'rgba(129,140,248,0.6)' } };

// niceTop is the smallest of 1, 2 and 5 times a power of ten that is at least
// max, so the axis ends on a round value above the data.
export function niceTop(max: number): number {
  if (!(max > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 5, 10]) {
    if (m * pow >= max) return m * pow;
  }
  return 10 * pow;
}

// axisValue writes a value of the vertical axis with its unit.
export function axisValue(v: number, unit?: string): string {
  const n = Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(2)));
  return unit ? `${n} ${unit}` : n;
}

function options(p: Props, width: number, dark: boolean): uPlot.Options {
  const ink = INK[dark ? 'dark' : 'light'];
  const bars = p.kind === 'bars';
  const idx = p.x;
  return {
    width,
    height: p.height,
    legend: { show: false },
    cursor: { show: !bars },
    scales: {
      x: { time: false, ...(bars ? { range: [-0.5, Math.max(idx.length - 0.5, 0.5)] as [number, number] } : {}) },
      // From zero to a round value above the data, so a flat series still has
      // a value beside it.
      y: { range: (_u: uPlot, _min: number, max: number) => [0, niceTop(max)] as uPlot.Range.MinMax },
    },
    axes: [
      {
        stroke: ink.axis,
        grid: { stroke: ink.grid, width: 1 },
        ticks: { stroke: ink.grid },
        ...(bars
          ? { splits: () => idx, values: (_u: uPlot, vals: number[]) => vals.map((v) => p.labels?.[v] ?? ''), gap: 6 }
          : { incrs: [1, 2, 5, 10, 15, 30, 60, 120, 300], values: (_u: uPlot, vals: number[]) => vals.map((v) => `${v} s`) }),
      },
      {
        stroke: ink.axis,
        grid: { stroke: ink.grid, width: 1 },
        ticks: { stroke: ink.grid },
        label: p.yLabel,
        labelSize: 20,
        size: 72,
        // Three values whatever the height: zero, the middle and the top.
        splits: (u: uPlot) => {
          const top = u.scales.y.max ?? 1;
          return [0, top / 2, top];
        },
        values: (_u: uPlot, vals: number[]) => vals.map((v) => axisValue(v, p.yUnit)),
      },
    ],
    series: [
      {},
      bars
        ? { stroke: ink.line, fill: ink.fill, width: 1, paths: uPlot.paths.bars?.({ size: [0.8, 100] }), points: { show: false } }
        : { stroke: ink.line, width: 2, fill: ink.fill.replace(/0\.\d+\)/, '0.12)'), points: { show: false } },
    ],
  };
}

export function Chart(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const latest = useRef(props);
  const { theme } = useTheme();
  const shape = `${props.kind}|${props.labels?.join(',') ?? ''}|${props.x.length}`;

  useEffect(() => {
    latest.current = props;
  });

  // Made again for another theme or another set of bars.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const p = latest.current;
    const u = new uPlot(options(p, Math.max(el.clientWidth, 200), theme === 'dark'), [p.x, p.y], el);
    plot.current = u;
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => u.setSize({ width: Math.max(el.clientWidth, 200), height: latest.current.height }));
    watcher?.observe(el);
    return () => {
      watcher?.disconnect();
      u.destroy();
      plot.current = null;
    };
  }, [theme, shape]);

  // Only the numbers change while the series stays as it is.
  useEffect(() => {
    plot.current?.setData([props.x, props.y]);
  }, [props.x, props.y]);

  return <div ref={host} role="img" aria-label={props.label} className="w-full" />;
}
