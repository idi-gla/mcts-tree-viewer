// @ts-check
//
// Renders the generic chart types (see blocks.py: XYChart, BarChart) into an SVG element.
// Colours, labels and domains come from the server; this only does layout and scales via d3.

/** @typedef {import("./protocol.js").Chart} Chart */
/** @typedef {import("./protocol.js").XYChart} XYChart */
/** @typedef {import("./protocol.js").BarChart} BarChart */
/** @typedef {import("./protocol.js").Domain} Domain */

const d3 = /** @type {any} */ (globalThis).d3;

const MARGIN = { top: 22, right: 16, bottom: 34, left: 56 };

const SYMBOLS = {
  circle: d3.symbolCircle,
  cross: d3.symbolCross,
  square: d3.symbolSquare,
  diamond: d3.symbolDiamond,
  triangle: d3.symbolTriangle,
};

/**
 * Draw <chart> into <svgEl>, replacing its contents.
 * @param {SVGSVGElement} svgEl
 * @param {Chart | null} chart
 * @param {string} [emptyText] shown when chart is null
 */
export function renderChart(svgEl, chart, emptyText = "") {
  const svg = d3.select(svgEl);
  svg.selectAll("*").remove();
  svg.classed("chart", true);

  const rect = svgEl.getBoundingClientRect();
  const width = rect.width || 500;
  const height = rect.height || 220;
  svg.attr("viewBox", `0 0 ${width} ${height}`);

  if (!chart) {
    if (emptyText) {
      svg
        .append("text")
        .attr("class", "empty")
        .attr("x", width / 2)
        .attr("y", height / 2)
        .attr("text-anchor", "middle")
        .text(emptyText);
    }
    return;
  }

  const w = width - MARGIN.left - MARGIN.right;
  const h = height - MARGIN.top - MARGIN.bottom;
  if (w <= 0 || h <= 0) return;

  const g = svg.append("g").attr("transform", `translate(${MARGIN.left},${MARGIN.top})`);

  g.append("text").attr("class", "chart-title").attr("x", 0).attr("y", -8).text(chart.title);

  if (chart.kind === "xy") renderXY(g, chart, w, h);
  else if (chart.kind === "bar") renderBar(g, chart, w, h);
  else {
    g.append("text")
      .attr("class", "empty")
      .attr("x", w / 2)
      .attr("y", h / 2)
      .attr("text-anchor", "middle")
      .text(`(unsupported chart "${/** @type {any} */ (chart).kind}")`);
  }
}

/**
 * Combine a computed extent with an optional [min, max] override (null entries = computed).
 * @param {[number, number]} computed
 * @param {Domain | undefined} override
 * @returns {[number, number]}
 */
function resolveDomain(computed, override) {
  let [lo, hi] = computed;
  if (override?.[0] != null) lo = override[0];
  if (override?.[1] != null) hi = override[1];
  else if (Number.isFinite(hi) && Number.isFinite(lo)) hi += (hi - lo) * 0.05;
  if (!Number.isFinite(lo)) lo = 0;
  if (!Number.isFinite(hi) || hi <= lo) hi = lo + 1;
  return [lo, hi];
}

/** @param {number[]} values @returns {[number, number]} */
function extent(values) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v == null || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** @param {any} g @param {string | undefined} xLabel @param {string | undefined} yLabel @param {number} w @param {number} h */
function axisLabels(g, xLabel, yLabel, w, h) {
  if (xLabel) {
    g.append("text")
      .attr("class", "axis-label")
      .attr("x", w / 2)
      .attr("y", h + 30)
      .attr("text-anchor", "middle")
      .text(xLabel);
  }
  if (yLabel) {
    g.append("text")
      .attr("class", "axis-label")
      .attr("transform", "rotate(-90)")
      .attr("x", -h / 2)
      .attr("y", -44)
      .attr("text-anchor", "middle")
      .text(yLabel);
  }
}

/** @param {any} g @param {XYChart} chart @param {number} w @param {number} h */
function renderXY(g, chart, w, h) {
  const xs = [];
  const ys = [];
  for (const layer of chart.layers) {
    xs.push(...layer.x);
    if (layer.type === "band") ys.push(...layer.lo, ...layer.hi);
    else ys.push(...layer.y);
  }
  const xScale = d3.scaleLinear().domain(resolveDomain(extent(xs), chart.x_domain)).range([0, w]);
  const yScale = d3.scaleLinear().domain(resolveDomain(extent(ys), chart.y_domain)).range([h, 0]);

  g.append("g").attr("class", "axis").attr("transform", `translate(0,${h})`).call(d3.axisBottom(xScale).ticks(6));
  g.append("g").attr("class", "axis").call(d3.axisLeft(yScale).ticks(5));
  axisLabels(g, chart.x_label, chart.y_label, w, h);

  const plot = g.append("g");
  // a point is drawn only if both coordinates are finite
  const ok = (/** @type {number} */ v) => v != null && Number.isFinite(v);

  for (const layer of chart.layers) {
    const idx = layer.x.map((_, i) => i);
    if (layer.type === "band") {
      const area = d3
        .area()
        .defined((/** @type {number} */ i) => ok(layer.x[i]) && ok(layer.lo[i]) && ok(layer.hi[i]))
        .x((/** @type {number} */ i) => xScale(layer.x[i]))
        .y0((/** @type {number} */ i) => yScale(layer.lo[i]))
        .y1((/** @type {number} */ i) => yScale(layer.hi[i]));
      plot.append("path").datum(idx).attr("d", area).attr("fill", layer.color).attr("opacity", layer.opacity ?? 0.2);
    } else if (layer.type === "line") {
      const line = d3
        .line()
        .defined((/** @type {number} */ i) => ok(layer.x[i]) && ok(layer.y[i]))
        .x((/** @type {number} */ i) => xScale(layer.x[i]))
        .y((/** @type {number} */ i) => yScale(layer.y[i]));
      plot
        .append("path")
        .datum(idx)
        .attr("d", line)
        .attr("fill", "none")
        .attr("stroke", layer.color)
        .attr("stroke-width", layer.width ?? 1.5)
        .attr("stroke-dasharray", layer.dash ?? null);
    } else if (layer.type === "points") {
      const symbol = d3.symbol().type(SYMBOLS[layer.symbol] ?? d3.symbolCircle).size(layer.size ?? 40);
      plot
        .selectAll(null)
        .data(idx.filter((i) => ok(layer.x[i]) && ok(layer.y[i])))
        .enter()
        .append("path")
        .attr("d", symbol)
        .attr("fill", layer.color)
        .attr("transform", (/** @type {number} */ i) => `translate(${xScale(layer.x[i])},${yScale(layer.y[i])})`);
    }
  }

  // legend for labelled layers, top right
  const labelled = chart.layers.filter((l) => l.label);
  const legend = g.append("g").attr("transform", `translate(${w - 110},0)`);
  labelled.forEach((layer, i) => {
    const row = legend.append("g").attr("transform", `translate(0,${i * 13})`);
    if (layer.type === "band") {
      row.append("rect").attr("width", 14).attr("height", 8).attr("y", -6).attr("fill", layer.color).attr("opacity", Math.max(layer.opacity ?? 0.2, 0.25));
    } else if (layer.type === "line") {
      row.append("line").attr("x1", 0).attr("x2", 14).attr("y1", -2).attr("y2", -2).attr("stroke", layer.color).attr("stroke-width", 2).attr("stroke-dasharray", layer.dash ?? null);
    } else {
      row.append("path").attr("d", d3.symbol().type(SYMBOLS[layer.symbol] ?? d3.symbolCircle).size(30)).attr("transform", "translate(7,-2)").attr("fill", layer.color);
    }
    row.append("text").attr("class", "legend-label").attr("x", 18).attr("y", 1).text(layer.label);
  });
}

/** @param {any} g @param {BarChart} chart @param {number} w @param {number} h */
function renderBar(g, chart, w, h) {
  const n = chart.categories.length;
  const indices = chart.categories.map((_, i) => i);
  const xScale = d3.scaleBand().domain(indices).range([0, w]).padding(0.2);
  const [vlo, vhi] = extent(chart.values);
  const yScale = d3
    .scaleLinear()
    .domain(resolveDomain([Math.min(0, vlo), Math.max(0, vhi)], chart.y_domain))
    .range([h, 0]);

  // category labels: thin out and rotate when there are many
  const step = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(w / 40))));
  const xAxis = d3
    .axisBottom(xScale)
    .tickValues(indices.filter((i) => i % step === 0))
    .tickFormat((/** @type {number} */ i) => truncate(chart.categories[i], 14));
  const xg = g.append("g").attr("class", "axis").attr("transform", `translate(0,${h})`).call(xAxis);
  if (n > 8) xg.selectAll("text").attr("transform", "rotate(-30)").attr("text-anchor", "end");
  g.append("g").attr("class", "axis").call(d3.axisLeft(yScale).ticks(5));
  axisLabels(g, undefined, chart.y_label, w, h);

  const highlight = new Set(chart.highlight ?? []);
  const y0 = yScale(0);
  const value = (/** @type {number} */ i) => (Number.isFinite(chart.values[i]) ? chart.values[i] : 0);
  g.selectAll(".bar")
    .data(indices)
    .enter()
    .append("rect")
    .attr("class", (/** @type {number} */ i) => (highlight.has(i) ? "bar highlight" : "bar"))
    .attr("x", (/** @type {number} */ i) => xScale(i))
    .attr("width", xScale.bandwidth())
    .attr("y", (/** @type {number} */ i) => Math.min(yScale(value(i)), y0))
    .attr("height", (/** @type {number} */ i) => Math.abs(yScale(value(i)) - y0))
    .attr("fill", (/** @type {number} */ i) => chart.colors?.[i] ?? "var(--default-series)")
    .append("title")
    .text((/** @type {number} */ i) => `${chart.categories[i]}: ${chart.value_labels?.[i] ?? chart.values[i]}`);

  if (chart.value_labels && xScale.bandwidth() > 18) {
    g.selectAll(".bar-value")
      .data(indices)
      .enter()
      .append("text")
      .attr("class", "bar-value")
      .attr("x", (/** @type {number} */ i) => (xScale(i) ?? 0) + xScale.bandwidth() / 2)
      .attr("y", (/** @type {number} */ i) => Math.min(yScale(value(i)), y0) - 3)
      .attr("text-anchor", "middle")
      .text((/** @type {number} */ i) => chart.value_labels?.[i] ?? "");
  }
}

/** @param {string} s @param {number} max */
function truncate(s, max) {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
