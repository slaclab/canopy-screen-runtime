// The legend row under a plot: the room below the x axis grows by the row's
// height, so the legend stands under the tick labels instead of over them.
import { describe, expect, it } from 'vitest';
import { LEGEND_ROW_HEIGHT, PLOT_COLORS, bottomLegend } from './plotTheme.js';

describe('bottomLegend', () => {
  it('draws no legend and keeps the room for a single curve', () => {
    expect(bottomLegend(0, 28)).toEqual({ legend: undefined, gridBottom: 28 });
    expect(bottomLegend(1, 28)).toEqual({ legend: undefined, gridBottom: 28 });
  });

  it('adds one legend row below the tick labels for more than one curve', () => {
    const { legend, gridBottom } = bottomLegend(2, 28);
    expect(gridBottom).toBe(28 + LEGEND_ROW_HEIGHT);
    expect(legend).toMatchObject({
      bottom: 0,
      height: LEGEND_ROW_HEIGHT,
      textStyle: { fontSize: 9, color: PLOT_COLORS.text },
    });
  });

  it('keeps the legend to one row however many curves there are', () => {
    // A wrapping legend would grow upward over the labels again.
    expect(bottomLegend(40, 28).legend?.type).toBe('scroll');
    expect(bottomLegend(40, 28).gridBottom).toBe(28 + LEGEND_ROW_HEIGHT);
  });
});
