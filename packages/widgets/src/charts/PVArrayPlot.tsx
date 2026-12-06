// ECharts bar or line plot of scalar PVs gathered into arrays: each curve lists
// one channel per sample (`y_channels`), so a BPM row or a magnet family plots
// as one series. A disconnected, missing or non-numeric channel is a gap
// (`null`), never a stale or zero value. The samples stand at equal steps,
// numbered from 1, unless `xValues` gives each sample slot its place on the x
// axis (a position along a line, say); a slot with no usable place is not
// drawn. The root element carries the values as drawn in `data-plot-values`,
// the hook a headless walk samples, and with `xValues` the places in
// `data-plot-x`.
//
// With `xValues`, `xRange` (`[lowest, highest]`) fixes the x axis: the plot
// area spans exactly that range from its left edge to its right edge, and
// those edges stand PLOT_AREA_LEFT and PLOT_AREA_RIGHT px inside the widget's
// box whatever the tick labels, axis names, title or legend are. The x of a
// value `v` is then
//   box.x + PLOT_AREA_LEFT
//     + (v - lowest) / (highest - lowest) * (box.width - PLOT_AREA_LEFT - PLOT_AREA_RIGHT)
// so a screen can line other widgets up with the samples. The range in force
// is published in `data-plot-x-range`. Without `xRange` the axis spans the
// places given and ECharts may move the plot area's edges to fit its labels.

import type { ComponentType, CSSProperties } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
// echarts-for-react is CJS; under NodeNext + verbatimModuleSyntax its default
// import isn't typed as a callable component, so resolve it at runtime below.
import * as EChartsReactModule from 'echarts-for-react';
import { usePV } from '@slaclab/canopy-react';
import { useChartFont } from '@slaclab/canopy-shell';

interface EChartsProps {
  option: unknown;
  style?: CSSProperties;
  opts?: { renderer?: 'svg' | 'canvas' };
  notMerge?: boolean;
}
const _mod = EChartsReactModule as unknown as { default?: unknown };
const ReactECharts = (_mod.default ?? EChartsReactModule) as ComponentType<EChartsProps>;
import type { WidgetRendererProps } from '../registry/WidgetRegistry.js';
import { PLOT_COLORS, bottomLegend, emphasisFor, themedAxisParts } from './plotTheme.js';

interface ArrayCurveConfig {
  name?: string;
  color?: string;
  y_channels?: unknown;
}

interface AxisConfig {
  name?: string;
  label?: string;
}

function asCurves(value: unknown): ArrayCurveConfig[] {
  if (!Array.isArray(value)) return [];
  return value.filter((c): c is ArrayCurveConfig => typeof c === 'object' && c !== null);
}

function asAxes(value: unknown): AxisConfig[] {
  if (!Array.isArray(value)) return [];
  return value.filter((a): a is AxisConfig => typeof a === 'object' && a !== null);
}

/** A curve's channel list; a non-string or empty entry keeps its slot as a gap. */
function channelsOf(curve: ArrayCurveConfig): (string | undefined)[] {
  if (!Array.isArray(curve.y_channels)) return [];
  return curve.y_channels.map((ch) => (typeof ch === 'string' && ch !== '' ? ch : undefined));
}

/** The display name of a curve, also its key in `data-plot-values`. */
export function arrayCurveName(curve: ArrayCurveConfig, index: number): string {
  return curve.name || `Curve ${index + 1}`;
}

/** One sample from a PV value: a finite number or numeric string, else a gap. */
export function toScalarSample(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Px from the widget's left edge to the plot area's left edge. */
export const PLOT_AREA_LEFT = 48;
/** Px from the plot area's right edge to the widget's right edge. */
export const PLOT_AREA_RIGHT = 16;

// ECharts keeps axis labels and names inside the grid's outer bounds by
// shrinking the plot area. Bounds this far outside the box on the left and
// right are never reached, so those two edges stay where `grid` puts them.
const OUT_OF_REACH = -100000;

/**
 * The fixed x range from the `xRange` prop: `[lowest, highest]`, two finite
 * numbers or numeric strings with lowest < highest. Anything else is
 * `undefined`, which means the plot picks its own range.
 */
export function xRangeOf(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const lowest = toScalarSample(value[0]);
  const highest = toScalarSample(value[1]);
  if (lowest === null || highest === null || lowest >= highest) return undefined;
  return [lowest, highest];
}

/**
 * The x value of each sample slot from the `xValues` prop: a finite number or
 * numeric string, else `null` (no place). `undefined` when the prop is absent,
 * empty or not a list, which means equal steps.
 */
export function xValuesOf(value: unknown): (number | null)[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return value.map(toScalarSample);
}

// PyDM-style titles are sometimes HTML; ECharts wants plain text.
function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, '').trim();
}

interface SampleSubscriberProps {
  slot: string;
  channel: string | undefined;
  onSample: (slot: string, value: number | null) => void;
}

// One stable component per channel (not usePV in a loop) so the hook count is
// constant across renders. The connection state decides a gap: the client
// keeps a disconnected PV's last kind with an empty value (a scalar reads 0),
// so the value alone cannot tell a real 0 from a dead channel.
function SampleSubscriber({ slot, channel, onSample }: SampleSubscriberProps): null {
  const pv = usePV(channel);
  const sample = channel !== undefined && pv.connected ? toScalarSample(pv.value) : null;
  useEffect(() => {
    onSample(slot, sample);
  }, [slot, sample, onSample]);
  return null;
}

export function PVArrayPlot({ layout, props }: WidgetRendererProps) {
  const rawCurves = props.curves;
  const rawYAxes = props.yAxes;
  const rawXLabels = props.xLabels;
  const rawXValues = props.xValues;
  const rawXRange = props.xRange;
  const title = typeof props.title === 'string' ? props.title : undefined;
  const mode = props.mode === 'bar' ? 'bar' : 'line';
  const scale = typeof props.scale === 'number' && Number.isFinite(props.scale) ? props.scale : 1;

  const curves = useMemo(() => asCurves(rawCurves), [rawCurves]);
  const channels = useMemo(() => curves.map(channelsOf), [curves]);

  // Latest sample per slot `<curve>:<index>`; an absent slot is a gap.
  const [samples, setSamples] = useState<Record<string, number | null>>({});
  const handleSample = useCallback((slot: string, value: number | null) => {
    setSamples((prev) =>
      prev[slot] === value && slot in prev ? prev : { ...prev, [slot]: value }
    );
  }, []);

  // The values as drawn: scaled, one entry per channel slot, null for a gap.
  const drawn = useMemo(
    () =>
      channels.map((list, ci) =>
        list.map((ch, j) => {
          const v = ch === undefined ? null : (samples[`${ci}:${j}`] ?? null);
          return v === null ? null : v * scale;
        })
      ),
    [channels, samples, scale]
  );

  const plotValues = useMemo(() => {
    const out: Record<string, (number | null)[]> = {};
    curves.forEach((c, i) => {
      out[arrayCurveName(c, i)] = drawn[i] ?? [];
    });
    return JSON.stringify(out);
  }, [curves, drawn]);

  // With `xValues`: the place of every sample slot of the longest curve, null
  // where the list has none. Without: undefined, and the plot stands at steps.
  const places = useMemo(() => {
    const xs = xValuesOf(rawXValues);
    if (xs === undefined) return undefined;
    const length = channels.reduce((m, list) => Math.max(m, list.length), 0);
    return Array.from({ length }, (_v, j) => xs[j] ?? null);
  }, [rawXValues, channels]);
  const plotX = useMemo(() => (places ? JSON.stringify(places) : undefined), [places]);

  // The fixed x range, in force only with places: samples at equal steps have
  // no x for a range to span. Held as its two numbers so a new list with the
  // same ends does not rebuild the option.
  const stated = places ? xRangeOf(rawXRange) : undefined;
  const xLowest = stated?.[0];
  const xHighest = stated?.[1];
  const plotXRange =
    xLowest !== undefined && xHighest !== undefined
      ? JSON.stringify([xLowest, xHighest])
      : undefined;

  // Chart text does not inherit CSS: draw with the wrapper's own family, named
  // only once it has loaded so the option changes (and the chart redraws) then.
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { fontFamily, ready } = useChartFont(wrapperRef);
  const chartFont = ready ? fontFamily : undefined;

  const option = useMemo(() => {
    const yAxes = asAxes(rawYAxes);
    const xLabels = Array.isArray(rawXLabels) ? rawXLabels : [];
    const xName = typeof xLabels[0] === 'string' ? xLabels[0] : '';
    const length = drawn.reduce((m, d) => Math.max(m, d.length), 0);
    const series = curves.map((c, i) => ({
      name: arrayCurveName(c, i),
      type: mode,
      data: places
        ? (drawn[i] ?? []).map((v, j) => {
            const x = places[j] ?? null;
            return x === null ? [null, null] : [x, v];
          })
        : (drawn[i] ?? []),
      ...(mode === 'line' ? { showSymbol: true, symbolSize: 4, connectNulls: false } : {}),
      lineStyle: mode === 'line' ? { color: c.color, width: 1 } : undefined,
      itemStyle: { color: c.color },
      ...(emphasisFor(c.color) ? { emphasis: emphasisFor(c.color) } : {}),
    }));
    const { legend, gridBottom } = bottomLegend(series.length, 28);
    const fixed = xLowest !== undefined && xHighest !== undefined;
    return {
      backgroundColor: 'transparent',
      animation: false,
      textStyle: { fontFamily: chartFont },
      title: title
        ? {
            text: stripHtml(title),
            left: 'center',
            textStyle: { fontSize: 11, color: PLOT_COLORS.title },
          }
        : undefined,
      grid: {
        left: PLOT_AREA_LEFT,
        right: PLOT_AREA_RIGHT,
        top: title ? 32 : 16,
        bottom: gridBottom,
        // Top and bottom still make room for names and labels, as without a range.
        ...(fixed
          ? { outerBounds: { left: OUT_OF_REACH, right: OUT_OF_REACH, top: 0, bottom: 0 } }
          : {}),
      },
      tooltip: { trigger: 'axis' as const },
      xAxis: {
        ...(fixed
          ? {
              type: 'value' as const,
              min: xLowest,
              max: xHighest,
              // ECharts widens a value axis to hold its edge bars whole; the
              // stated range is exact, and a bar past an edge is cut there.
              containShape: false,
              // The name stands under the axis: past the right end it would be
              // cut off, now that the plot area no longer shrinks to hold it.
              nameLocation: 'middle' as const,
            }
          : places
            ? // `scale`: the axis spans the places given, it does not reach back to 0.
              { type: 'value' as const, scale: true }
            : {
                type: 'category' as const,
                data: Array.from({ length }, (_v, j) => String(j + 1)),
              }),
        name: xName,
        ...themedAxisParts(),
        axisLabel: { fontSize: 9, color: PLOT_COLORS.text },
      },
      yAxis: {
        type: 'value' as const,
        name: yAxes[0]?.label ?? yAxes[0]?.name ?? '',
        ...themedAxisParts(),
        // The name starts at the box's left edge: centred over the axis line it
        // would be cut off there, now that the plot area no longer moves right.
        ...(fixed
          ? {
              nameTextStyle: {
                color: PLOT_COLORS.text,
                align: 'left' as const,
                padding: [0, 0, 0, -PLOT_AREA_LEFT],
              },
            }
          : {}),
        axisLabel: { fontSize: 9, color: PLOT_COLORS.text },
      },
      legend,
      series,
    };
  }, [curves, drawn, places, xLowest, xHighest, mode, rawYAxes, rawXLabels, title, chartFont]);

  return (
    <div
      ref={wrapperRef}
      data-plot-values={plotValues}
      data-plot-x={plotX}
      data-plot-x-range={plotXRange}
      style={{ width: layout.width, height: layout.height, overflow: 'hidden' }}
    >
      {channels.map((list, ci) =>
        list.map((ch, j) => (
          <SampleSubscriber
            key={`${ci}:${j}`}
            slot={`${ci}:${j}`}
            channel={ch}
            onSample={handleSample}
          />
        ))
      )}
      <ReactECharts
        option={option}
        style={{ width: '100%', height: '100%' }}
        opts={{ renderer: 'svg' }}
        notMerge
      />
    </div>
  );
}
