// @ts-check
//
// Renders the generic display blocks (see blocks.py) into DOM elements.

import { el } from "./dom.js";

/** @typedef {import("./protocol.js").Block} Block */

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Render a list of blocks.
 * @param {Block[]} blocks
 * @returns {HTMLElement[]}
 */
export function renderBlocks(blocks) {
  return blocks.map(renderBlock);
}

/**
 * @param {Block} block
 * @returns {HTMLElement}
 */
function renderBlock(block) {
  switch (block.kind) {
    case "kv":
      return renderKV(block);
    case "table":
      return renderTable(block);
    case "sparkline":
      return renderSparkline(block);
    case "text":
      return el("div", { className: `block text-block text-${block.tone ?? "normal"}`, text: block.text });
    default:
      // unknown block kinds come from a newer server: show something rather than nothing
      return el("div", {
        className: "block text-muted",
        text: `(unsupported block "${/** @type {any} */ (block).kind}")`,
      });
  }
}

/** @param {string | undefined} title @param {string | undefined} [subtitle] */
function titles(title, subtitle) {
  return [
    title ? el("div", { className: "block-title", text: title }) : null,
    subtitle ? el("div", { className: "block-subtitle", text: subtitle }) : null,
  ];
}

/** @param {import("./protocol.js").KV} block */
function renderKV(block) {
  const highlight = new Set(block.highlight ?? []);
  return el("div", { className: "block" }, [
    ...titles(block.title),
    ...block.rows.map(([label, value], i) =>
      el("div", { className: highlight.has(i) ? "kv-row highlight" : "kv-row" }, [
        el("span", { className: "kv-label", text: label }),
        el("span", { className: "kv-value", text: value }),
      ]),
    ),
  ]);
}

/** @param {import("./protocol.js").Table} block */
function renderTable(block) {
  const ncols = block.columns.length;
  const highlight = new Set(block.highlight_rows ?? []);

  const thead = el("thead", {}, [
    el("tr", {}, block.columns.map((c) => el("th", { text: c }))),
  ]);
  const bodyRows = block.rows.map((row, i) =>
    el(
      "tr",
      { className: highlight.has(i) ? "highlight" : "" },
      row.map((cell) => el("td", { text: cell })),
    ),
  );

  // footer rows: label spans all but the last two columns, value spans the last two
  const valueSpan = Math.max(1, Math.min(2, ncols - 1));
  const labelSpan = Math.max(1, ncols - valueSpan);
  const footerRows = (block.footer ?? []).map(([label, value], i) =>
    el("tr", { className: i === 0 ? "footer first" : "footer" }, [
      el("td", { text: label, attrs: { colspan: String(labelSpan) } }),
      el("td", { className: "footer-value", text: value, attrs: { colspan: String(valueSpan) } }),
    ]),
  );

  const table = el("table", { className: "block-table" }, [
    thead,
    el("tbody", {}, [...bodyRows, ...footerRows]),
  ]);
  const body =
    block.max_height != null
      ? el("div", { className: "table-scroll", style: { "max-height": `${block.max_height}px` } }, [table])
      : table;

  return el("div", { className: "block" }, [...titles(block.title, block.subtitle), body]);
}

/** @param {import("./protocol.js").Sparkline} block */
function renderSparkline(block) {
  const w = 200;
  const h = 40;
  const pad = 4;
  const ys = block.values.filter((v) => v != null && Number.isFinite(v));

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "sparkline");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("preserveAspectRatio", "none");

  if (ys.length > 0) {
    const yMin = Math.min(...ys);
    const yMax = Math.max(...ys);
    const range = yMax - yMin || 1;
    const dx = ys.length > 1 ? (w - 2 * pad) / (ys.length - 1) : 0;
    const pts = ys
      .map((y, i) => {
        const px = pad + i * dx;
        const py = h - pad - ((y - yMin) / range) * (h - 2 * pad);
        return `${px.toFixed(1)},${py.toFixed(1)}`;
      })
      .join(" ");
    const line = document.createElementNS(SVG_NS, "polyline");
    line.setAttribute("points", pts);
    svg.append(line);
  }

  return el("div", { className: "block sparkline-row" }, [
    el("span", { className: "sparkline-label", text: block.label }),
    svg,
    block.range_label ? el("span", { className: "sparkline-range", text: block.range_label }) : null,
  ]);
}
