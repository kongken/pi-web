// OpenUI's charts, with what its wrappers leave at a default: its series colors are steps of one
// blue, which nobody can tell apart in a legend, and its horizontal bars scroll after four rows.
import { defineComponent } from "@openuidev/react-lang";
import { openuiLibrary } from "@openuidev/react-ui/genui-lib";
import { cloneElement } from "react";
import { z } from "zod/v4";

const official = openuiLibrary.components;

// The order is what keeps neighbours apart for color-blind readers too; theme.css has the values.
// After the eighth they come again, paler each time.
const color = (index) => {
  const hue = `var(--pi-series-${(index % 8) + 1})`;
  const strength = [100, 55, 30][Math.min(2, Math.floor(index / 8))];
  return strength === 100 ? hue : `color-mix(in srgb, ${hue} ${strength}%, var(--bg))`;
};

/** OpenUI hands a palette out from its middle; turned like this, the nth series gets the nth color. */
function paletteFor(count) {
  const colors = Array.from({ length: count }, (_, index) => color(index));
  return count % 2 === 1 || count < 4 ? colors : [colors[count - 1], ...colors.slice(0, -1)];
}

function chart(name, { change, ...overrides } = {}) {
  const { description, props, component } = official[name];
  return defineComponent({
    name,
    description,
    props,
    ...overrides,
    component: (input) => {
      const drawn = component(input);
      const { data, categoryKey } = drawn?.props ?? {};
      if (!Array.isArray(data)) return drawn;
      const series = name === "PieChart" ? data.length : new Set(data.flatMap(Object.keys)).size - 1;
      return cloneElement(drawn, { categoryKey, customPalette: paletteFor(series), internalLine: false, ...change?.(input.props, data.length, series) });
    },
  });
}

const MAX_HEIGHT = 800; // Taller than this, the rows scroll inside the chart.

export const charts = {
  BarChart: chart("BarChart", { description: `${official.BarChart.description}; they share one axis, so give them one unit` }),
  LineChart: chart("LineChart", { description: `${official.LineChart.description}; the lines share one axis, so give them one unit` }),
  AreaChart: chart("AreaChart"),
  PieChart: chart("PieChart"),
  HorizontalBarChart: chart("HorizontalBarChart", {
    description: "Horizontal bars; prefer when category labels are long or for ranked lists. valueLabel says what the bars measure",
    // Theirs takes an xLabel and a yLabel, and a model cannot know which of them is the values'.
    props: official.HorizontalBarChart.props.omit({ xLabel: true, yLabel: true }).extend({ valueLabel: z.string().optional() }),
    change: ({ variant, valueLabel }, rows, series) => {
      const bars = variant === "stacked" ? 1 : series;
      // A row is its label, its bars and the space below them; the axis is 40.
      return { xAxisLabel: valueLabel, fitLegendInHeight: false, height: Math.min(MAX_HEIGHT, Math.max(2, rows) * (bars * 26 + 32) + 40) };
    },
  }),
};
