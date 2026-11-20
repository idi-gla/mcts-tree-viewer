// @ts-check
//
// Draws a tree of nodes (see protocol.NodeView) with d3, and handles
// zooming, fitting, anchoring, hover tooltips and click selection.
// Node appearance is defined by the session's style palette.

import { el } from "./dom.js";

/** @typedef {import("./protocol.js").NodeRow} NodeRow */
/** @typedef {import("./protocol.js").NodeStyle} NodeStyle */
/** @typedef {import("./protocol.js").Emphasis} Emphasis */

const d3 = /** @type {any} */ (globalThis).d3;

const LAYOUT = {
  // default node radius when the style doesn't set one
  nodeRadius: 22,
  // minimum spacing between siblings / levels (grown to fit large nodes)
  spacingX: 70,
  spacingY: 80,
  labelFont: 10,
  minLabelFont: 6,
};

/** @type {NodeStyle} */
const DEFAULT_STYLE = { shape: "circle", fill: "#777777", text: "#ffffff" };

const DEFAULT_PATH_COLOR = "#ff4466";

const SHAPES = {
  circle: d3.symbolCircle,
  square: d3.symbolSquare,
  diamond: d3.symbolDiamond,
  triangle: d3.symbolTriangle,
};

/**
 * @typedef {{ currentId: number | null, path: number[], emphasis: string | null }} Highlight
 */

export class TreeRenderer {
  /**
   * @param {SVGSVGElement} svgEl
   * @param {HTMLElement} tooltipEl
   * @param {(row: NodeRow) => void} onSelect called when a node is clicked
   */
  constructor(svgEl, tooltipEl, onSelect) {
    this.svgEl = svgEl;
    this.tooltipEl = tooltipEl;
    this.onSelect = onSelect;

    this.topDown = true;
    this.showValues = true;
    this.autoFit = true;
    this.anchorSelected = false;

    /** @type {Record<string, NodeStyle>} */
    this.styles = {};
    /** @type {Record<string, Emphasis>} */
    this.emphases = {};

    /** @type {number | null} the node shown in the details panel, outlined in the tree */
    this.selectedId = null;

    /** @type {NodeRow[]} */
    this.rows = [];
    /** @type {Map<number, NodeRow>} */
    this.rowsById = new Map();
    /** @type {Highlight} */
    this.highlight = { currentId: null, path: [], emphasis: null };
    /** @type {any} d3 hierarchy root of the last render */
    this.root = null;
    /** @type {Set<number>} ids of the nodes on the highlighted path */
    this.pathSet = new Set();

    this.svg = d3.select(svgEl);
    this.gRoot = this.svg.append("g").attr("class", "tree-root");
    this.gLinks = this.gRoot.append("g");
    this.gNodes = this.gRoot.append("g");
    this.zoom = d3
      .zoom()
      .scaleExtent([0.05, 4])
      .on("zoom", (/** @type {any} */ e) => this.gRoot.attr("transform", e.transform));
    this.svg.call(this.zoom);
  }

  /**
   * @param {Record<string, NodeStyle>} styles
   * @param {Record<string, Emphasis>} emphases
   */
  setPalette(styles, emphases) {
    this.styles = styles ?? {};
    this.emphases = emphases ?? {};
  }

  /** @param {string} key */
  style(key) {
    return this.styles[key] ?? DEFAULT_STYLE;
  }

  clear() {
    this.gLinks.selectAll("*").remove();
    this.gNodes.selectAll("*").remove();
    this.rows = [];
    this.rowsById = new Map();
    this.root = null;
    this.pathSet = new Set();
    this.selectedId = null;
    this.highlight = { currentId: null, path: [], emphasis: null };
    this.hideTooltip();
  }

  /** @param {number} id */
  row(id) {
    return this.rowsById.get(id);
  }

  /**
   * Draw a tree.
   * @param {NodeRow[]} rows
   * @param {Highlight} highlight
   */
  render(rows, highlight) {
    this.rows = rows;
    this.rowsById = new Map(rows.map((r) => [r.id, r]));
    this.highlight = highlight;
    this.redraw();
  }

  /** Redraw the last tree, e.g. after a settings change */
  redraw() {
    const rows = this.rows;
    const rootRow = rows.find((r) => r.parent == null);
    if (!rootRow) {
      this.gLinks.selectAll("*").remove();
      this.gNodes.selectAll("*").remove();
      this.root = null;
      return;
    }

    /** @type {Map<number | null, NodeRow[]>} */
    const childrenOf = new Map();
    for (const r of rows) {
      const siblings = childrenOf.get(r.parent);
      if (siblings) siblings.push(r);
      else childrenOf.set(r.parent, [r]);
    }
    // nodes whose parent isn't in the tree (which shouldn't happen) are dropped here
    /** @param {NodeRow} r @returns {any} */
    const build = (r) => {
      const children = (childrenOf.get(r.id) ?? []).slice().sort((a, b) => a.order - b.order);
      return { row: r, children: children.map(build) };
    };
    const root = d3.hierarchy(build(rootRow));

    const { currentId, path, emphasis } = this.highlight;
    const pathSet = new Set(path);
    this.pathSet = pathSet;
    const emph = emphasis ? this.emphases[emphasis] : undefined;
    const radiusScale = emph?.radius_scale ?? 1;
    this.gRoot.style("--path-color", emph?.tint ?? DEFAULT_PATH_COLOR);

    /** @param {NodeRow} r */
    const radius = (r) => {
      const base = (this.style(r.style).radius ?? LAYOUT.nodeRadius) * (r.size > 0 ? r.size : 1);
      return emph && pathSet.has(r.id) ? base * radiusScale : base;
    };

    let maxR = LAYOUT.nodeRadius;
    for (const r of rows) maxR = Math.max(maxR, radius(r));
    d3
      .tree()
      .nodeSize([
        Math.max(LAYOUT.spacingX, 2 * maxR + 16),
        Math.max(LAYOUT.spacingY, 2 * maxR + 24),
      ])(root);
    this.root = root;

    // d3.tree gives x = across, y = along: swap for left-to-right layout
    const sx = this.topDown ? (/** @type {any} */ d) => d.x : (/** @type {any} */ d) => d.y;
    const sy = this.topDown ? (/** @type {any} */ d) => d.y : (/** @type {any} */ d) => d.x;
    const linkGen = this.topDown ? d3.linkVertical().x(sx).y(sy) : d3.linkHorizontal().x(sx).y(sy);

    // links
    const links = this.gLinks
      .selectAll(".link")
      .data(
        root.links(),
        (/** @type {any} */ d) => `${d.source.data.row.id}-${d.target.data.row.id}`,
      );
    links.exit().remove();
    links
      .enter()
      .append("path")
      .attr("class", "link")
      .merge(links)
      .classed(
        "on-path",
        (/** @type {any} */ d) =>
          pathSet.has(d.source.data.row.id) && pathSet.has(d.target.data.row.id),
      )
      .attr("d", linkGen);

    // nodes
    const nodes = this.gNodes
      .selectAll(".node")
      .data(root.descendants(), (/** @type {any} */ d) => d.data.row.id);
    nodes.exit().remove();
    const entered = nodes.enter().append("g").attr("class", "node");
    entered.append("path").attr("class", "node-shape");
    entered.append("text").attr("class", "label-primary").attr("text-anchor", "middle");
    entered.append("text").attr("class", "label-secondary").attr("text-anchor", "middle");

    const merged = entered
      .merge(nodes)
      .attr("transform", (/** @type {any} */ d) => `translate(${sx(d)},${sy(d)})`);

    merged
      .select(".node-shape")
      .attr("d", (/** @type {any} */ d) => {
        const r = radius(d.data.row);
        const shape = SHAPES[this.style(d.data.row.style).shape] ?? d3.symbolCircle;
        // d3 symbol sizes are areas: every shape gets the area of a circle of radius r
        return d3
          .symbol()
          .type(shape)
          .size(Math.PI * r * r)();
      })
      .attr("fill", (/** @type {any} */ d) => this.style(d.data.row.style).fill)
      .style("stroke", (/** @type {any} */ d) => this.strokeFor(d.data.row))
      .classed("on-path", (/** @type {any} */ d) => pathSet.has(d.data.row.id))
      .classed("current", (/** @type {any} */ d) => d.data.row.id === currentId)
      .classed("selected", (/** @type {any} */ d) => d.data.row.id === this.selectedId);

    const showSub = (/** @type {NodeRow} */ r) => this.showValues && r.sublabel != null;

    merged
      .select(".label-primary")
      .attr("dy", (/** @type {any} */ d) => (showSub(d.data.row) ? "-0.2em" : "0.35em"))
      .attr("fill", (/** @type {any} */ d) => this.style(d.data.row.style).text)
      .each(function (/** @type {any} */ d) {
        // @ts-ignore (d3 binds `this` to the element)
        fitLabel(this, d.data.row.label, radius(d.data.row));
      });

    merged
      .select(".label-secondary")
      .attr("dy", "1.1em")
      .attr("fill", (/** @type {any} */ d) => this.style(d.data.row.style).text)
      .style("display", (/** @type {any} */ d) => (showSub(d.data.row) ? null : "none"))
      .text((/** @type {any} */ d) => d.data.row.sublabel ?? "");

    merged
      .on("click", (/** @type {MouseEvent} */ evt, /** @type {any} */ d) => {
        evt.stopPropagation();
        this.onSelect(d.data.row);
      })
      .on("mouseenter", (/** @type {MouseEvent} */ evt, /** @type {any} */ d) =>
        this.showTooltip(evt, d.data.row),
      )
      .on("mousemove", (/** @type {MouseEvent} */ evt) => this.moveTooltip(evt))
      .on("mouseleave", () => this.hideTooltip());

    if (this.autoFit) this.fit();
    else if (this.anchorSelected && this.selectedId != null) this.centreOn(this.selectedId);
  }

  /**
   * The style's own outline colour, unless an interaction outline (CSS classes for the
   * path/selection) should show instead.
   * @param {NodeRow} row
   */
  strokeFor(row) {
    if (this.pathSet.has(row.id) || row.id === this.selectedId) return null;
    return this.style(row.style).stroke ?? null;
  }

  /**
   * Change the outlined node without a full redraw.
   * @param {number | null} id
   */
  setSelected(id) {
    this.selectedId = id;
    this.gNodes
      .selectAll(".node-shape")
      .classed("selected", (/** @type {any} */ d) => d.data.row.id === id)
      .style("stroke", (/** @type {any} */ d) => this.strokeFor(d.data.row));
    if (this.anchorSelected && id != null) this.centreOn(id);
  }

  /** @param {number} factor */
  zoomBy(factor) {
    this.svg.call(this.zoom.scaleBy, factor);
  }

  /** Fit the whole tree into the viewport */
  fit() {
    if (!this.root) return;
    const nodes = this.root.descendants();
    const sx = this.topDown ? (/** @type {any} */ d) => d.x : (/** @type {any} */ d) => d.y;
    const sy = this.topDown ? (/** @type {any} */ d) => d.y : (/** @type {any} */ d) => d.x;
    const xs = nodes.map(sx);
    const ys = nodes.map(sy);
    const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
    const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];

    const rect = this.svgEl.getBoundingClientRect();
    const padding = 60;
    const scale = Math.min(
      (rect.width - padding * 2) / (maxX - minX || 1),
      (rect.height - padding * 2) / (maxY - minY || 1),
      1.5,
    );
    this.svg.call(
      this.zoom.transform,
      d3.zoomIdentity
        .translate(rect.width / 2, rect.height / 2)
        .scale(Math.max(scale, 0.05))
        .translate(-(minX + maxX) / 2, -(minY + maxY) / 2),
    );
  }

  /**
   * Pan so node <id> is centred, keeping the zoom level.
   * @param {number} id
   */
  centreOn(id) {
    if (!this.root) return;
    const node = this.root.descendants().find((/** @type {any} */ d) => d.data.row.id === id);
    if (!node) return;
    const x = this.topDown ? node.x : node.y;
    const y = this.topDown ? node.y : node.x;
    const rect = this.svgEl.getBoundingClientRect();
    const k = d3.zoomTransform(this.svgEl).k;
    this.svg.call(
      this.zoom.transform,
      d3.zoomIdentity
        .translate(rect.width / 2, rect.height / 2)
        .scale(k)
        .translate(-x, -y),
    );
  }

  /** @param {MouseEvent} evt @param {NodeRow} row */
  showTooltip(evt, row) {
    const title = row.sublabel != null ? `${row.label} · ${row.sublabel}` : row.label;
    this.tooltipEl.replaceChildren(
      el("div", { className: "tip-title", text: title }),
      ...row.tooltip.map(([label, value]) =>
        el("div", {}, [el("span", { className: "tip-label", text: `${label}: ` }), value]),
      ),
    );
    this.tooltipEl.style.display = "block";
    this.moveTooltip(evt);
  }

  /** @param {MouseEvent} evt */
  moveTooltip(evt) {
    this.tooltipEl.style.left = `${evt.clientX + 12}px`;
    this.tooltipEl.style.top = `${evt.clientY + 12}px`;
  }

  hideTooltip() {
    this.tooltipEl.style.display = "none";
  }
}

/**
 * Set a node label, shrinking the font (down to a minimum) and then truncating so it fits
 * inside the node. Character widths are estimated rather than measured, for speed.
 *
 * @param {SVGTextElement} textEl
 * @param {string} label
 * @param {number} r node radius
 */
function fitLabel(textEl, label, r) {
  const available = 2 * r * 0.85;
  const charWidth = 0.6; // approx. width of a monospace character, in ems
  let font = LAYOUT.labelFont;
  if (label.length * charWidth * font > available) {
    font = Math.max(LAYOUT.minLabelFont, available / (label.length * charWidth));
  }
  const maxChars = Math.max(1, Math.floor(available / (charWidth * font)));
  textEl.style.fontSize = `${font}px`;
  textEl.textContent =
    label.length > maxChars ? label.slice(0, Math.max(1, maxChars - 1)) + "…" : label;
}
