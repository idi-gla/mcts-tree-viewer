// @ts-check
//
// Viewer entry point: wires up connection, tree renderer, controls and panels together and
// dispatches server messages. See protocol.js for the message types.
//
// The viewer keeps no knowledge of what the source's nodes, events or values mean; it only
// tracks UI state (what's selected, which tab is open, whether we're paused).

import { renderBlocks } from "./blocks.js";
import { renderChart } from "./charts.js";
import { Connection } from "./connection.js";
import { Controls } from "./controls.js";
import { byId, el, muted } from "./dom.js";
import { PROTOCOL_VERSION, treeRows } from "./protocol.js";
import { TreeRenderer } from "./tree.js";

/** @typedef {import("./protocol.js").SessionMsg} SessionMsg */
/** @typedef {import("./protocol.js").EventMsg} EventMsg */
/** @typedef {import("./protocol.js").NodeInfoMsg} NodeInfoMsg */
/** @typedef {import("./protocol.js").NodeRow} NodeRow */
/** @typedef {import("./protocol.js").Chart} Chart */

const d3 = /** @type {any} */ (globalThis).d3;

const MAX_LOG_ENTRIES = 1000;
const LOG_TAB = "__log__";
const SETTINGS_KEY = "tree_viewer.settings";

// ------------------------------------------------------------------ elements

const titleEl = byId("title", HTMLHeadingElement);
const subtitleEl = byId("subtitle", HTMLSpanElement);
const connectionEl = byId("connection", HTMLSpanElement);
const stateBadge = byId("state-badge", HTMLSpanElement);
const btnReconnect = byId("btn-reconnect", HTMLButtonElement);
const bannerEl = byId("banner", HTMLDivElement);
const treePanel = byId("tree-panel", HTMLDivElement);
const treeTitleEl = byId("tree-title", HTMLDivElement);
const legendEl = byId("legend", HTMLDivElement);
const eventDetailsEl = byId("event-details", HTMLDivElement);
const nodeTitleEl = byId("node-title", HTMLHeadingElement);
const nodeDetailsEl = byId("node-details", HTMLDivElement);
const bottomPanel = byId("bottom-panel", HTMLDivElement);
const bottomHeader = byId("bottom-header", HTMLDivElement);
const bottomTabs = byId("bottom-tabs", HTMLDivElement);
const chartStatus = byId("chart-status", HTMLSpanElement);
const chartSvg = byId("chart-svg", SVGSVGElement);
const eventLogEl = byId("event-log", HTMLDivElement);

const showValuesBox = byId("show-values", HTMLInputElement);
const autoFitBox = byId("auto-fit", HTMLInputElement);
const anchorBox = byId("anchor-selected", HTMLInputElement);
const topDownBox = byId("top-down-layout", HTMLInputElement);

// ------------------------------------------------------------------ state

/** @type {SessionMsg | null} */
let session = null;
// set when the server speaks a protocol version we don't understand
let incompatible = false;
/** @type {number | null} */
let treeId = null;
/** @type {"running" | "paused" | "idle" | null} */
let serverState = null;
/** @type {EventMsg | null} the blocking event we're paused on */
let pending = null;
// node info request counter: replies to anything but the latest request are dropped
let nodeReq = 0;
/** @type {number | null} */
let requestedNode = null;
/** @type {Chart[]} charts from the latest node info */
let charts = [];
/** @type {string} id of the active bottom tab (a chart id or LOG_TAB) */
let activeTab = LOG_TAB;

// ------------------------------------------------------------------ components

const connection = new Connection(/** @type {any} */ (globalThis).VIEWER_CONFIG?.wsUrl ?? "", {
  onMessage: handleMessage,
  onOpen: handleOpen,
  onClose: handleClose,
});

const tree = new TreeRenderer(
  byId("tree-svg", SVGSVGElement),
  byId("tooltip", HTMLDivElement),
  (row) => selectNode(row, true),
);

const controls = new Controls({
  onContinue: sendContinue,
  onPause: () => connection.send({ type: "pause" }),
  onSkipChange: sendSkipSet,
});

// ------------------------------------------------------------------ connection

/** connection to the server succeeded */
function handleOpen() {
  connectionEl.textContent = "Connected";
  connectionEl.className = "connected";
  btnReconnect.disabled = true;
  controls.setConnected(true);
  // the server sends the session (and current state) as soon as we connect
}

/** disconnected from the server */
function handleClose() {
  connectionEl.textContent = "Disconnected – waiting for a source…";
  connectionEl.className = "disconnected";
  btnReconnect.disabled = false;
  // the server keeps a paused source waiting briefly and re-sends the event on reconnect
  pending = null;
  setServerState(null);
  treePanel.classList.remove("waiting");
  controls.setConnected(false);
}

btnReconnect.addEventListener("click", () => connection.connect());

/** 
 * Handle messages from the server
 * @param {any} msg
 */
function handleMessage(msg) {
  if (msg.type === "session") {
    handleSession(msg);
    return;
  }
  if (incompatible || session === null) return;

  switch (msg.type) {
    case "tree_begin":
      handleTreeBegin(msg);
      break;
    case "tree":
      handleTree(msg);
      break;
    case "event":
      handleEvent(msg);
      break;
    case "status":
      setServerState(msg.state, msg.message);
      break;
    case "node_info":
      handleNodeInfo(msg);
      break;
    default:
      console.warn("unknown message type", msg.type);
  }
}

/** tell the server the set of events to skip has been changed */
function sendSkipSet() {
  connection.send({ type: "set_skip", events: controls.skippedEvents() });
}

/** 
 * tell the server it can continue (after being blocked on a non-skipped event). this
 * method also passes along any overrides/inputs associated with the event */
function sendContinue() {
  if (!pending) return;
  connection.send({ type: "response", seq: pending.seq, inputs: controls.collectInputs() });
  // the server confirms with a status message; clear the paused UI straight away
  leavePaused();
}

// ------------------------------------------------------------------ handlers

/** 
 * Handle the "session" message, telling the viewer what its working with for the
 * current session (title, list of events, list of inputs, styles, etc)
 * @param {SessionMsg} msg */
function handleSession(msg) {
  if (msg.protocol !== PROTOCOL_VERSION) {
    incompatible = true;
    bannerEl.hidden = false;
    bannerEl.textContent =
      `This viewer speaks protocol version ${PROTOCOL_VERSION} but the server sent ` +
      `version ${msg.protocol}. Use the viewer that ships with the server's tree_viewer package.`;
    return;
  }
  incompatible = false;
  bannerEl.hidden = true;

  const sameSession = session !== null && session.session_id === msg.session_id;
  session = msg;

  titleEl.textContent = msg.title;
  subtitleEl.textContent = msg.subtitle ?? "";
  document.title = `${msg.title} – Tree Viewer`;

  tree.setPalette(msg.styles, msg.emphases);
  renderLegend(msg);
  controls.configure(msg);
  sendSkipSet();

  if (!sameSession) {
    // a new run: forget everything from the previous one
    eventLogEl.replaceChildren();
    logBuffer.length = 0;
  }
  resetTree("");
  eventDetailsEl.replaceChildren(muted("Waiting for a tree…"));
}

/** @param {SessionMsg} msg */
function renderLegend(msg) {
  legendEl.replaceChildren(
    ...(msg.legend ?? []).map((entry) => {
      const style = msg.styles[entry.style];
      const swatch = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      swatch.setAttribute("viewBox", "-8 -8 16 16");
      const shapes = {
        circle: d3.symbolCircle,
        square: d3.symbolSquare,
        diamond: d3.symbolDiamond,
        triangle: d3.symbolTriangle,
      };
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute(
        "d",
        d3
          .symbol()
          .type(shapes[style?.shape ?? "circle"] ?? d3.symbolCircle)
          .size(100)(),
      );
      path.setAttribute("fill", style?.fill ?? "#777");
      if (style?.stroke) path.setAttribute("stroke", style.stroke);
      swatch.append(path);
      return el("div", { className: "legend-row" }, [swatch, entry.label]);
    }),
  );
}

/** 
 * Handle the "fresh tree created" message, containing a tree id and title among other things.
 * @param {import("./protocol.js").TreeBeginMsg} msg */
function handleTreeBegin(msg) {
  treeId = msg.tree_id;
  resetTree(msg.title);
  controls.setProgress(null);
  if (msg.total_simulations) controls.showProgress();
  eventDetailsEl.replaceChildren(muted("Waiting for events…"));
}

/** Clear the tree and everything tied to its nodes */
function resetTree(/** @type {string} */ title) {
  pending = null;
  tree.clear();
  treeTitleEl.textContent = title;
  nodeTitleEl.textContent = "Node";
  nodeDetailsEl.replaceChildren(muted("Click a node to inspect it"));
  requestedNode = null;
  setCharts([], "");
  controls.setPaused(null);
  treePanel.classList.remove("waiting");
}

/** 
 * Handle a tree snapshot message.
 * @param {import("./protocol.js").TreeMsg} msg */
function handleTree(msg) {
  if (msg.tree_id !== treeId) return;
  controls.setProgress(msg.progress);
  // while paused the event's own snapshot stays on screen
  if (pending) return;
  tree.render(treeRows(msg.nodes), { currentId: null, path: [], emphasis: null });
  refreshSelectedQuickInfo();
}

/** 
 * Handle an Event message, as triggered by server.emit(...).
 * @param {EventMsg} msg */
function handleEvent(msg) {
  if (msg.tree_id != null && msg.tree_id !== treeId) return;
  controls.setProgress(msg.progress);
  appendLog(msg.log, msg.await_response);

  if (!msg.await_response) return;

  // the user may have ticked this event's skip box while the event was in flight,
  // so check the local state to be sure
  const spec = session?.events.find((e) => e.id === msg.event);
  if (spec?.skippable && controls.isSkipped(msg.event)) {
    connection.send({ type: "response", seq: msg.seq, inputs: {} });
    return;
  }

  pending = msg;
  treePanel.classList.add("waiting");
  controls.setPaused(msg);
  eventDetailsEl.replaceChildren(
    el("div", { className: "kv-row" }, [
      el("span", { className: "kv-label", text: "Event" }),
      el("span", { className: "kv-value", text: spec?.label ?? msg.event }),
    ]),
    ...renderBlocks(msg.blocks ?? []),
  );

  if (msg.tree) {
    tree.render(treeRows(msg.tree), {
      currentId: msg.current ?? null,
      path: msg.path ?? [],
      emphasis: msg.emphasis ?? null,
    });
  }

  // show the event's node, unless the user has anchored a node of their own
  const keep = tree.anchorSelected && tree.selectedId != null && tree.row(tree.selectedId);
  const target = keep ? tree.selectedId : (msg.current ?? tree.selectedId);
  const row = target != null ? tree.row(target) : undefined;
  if (row) selectNode(row, false);
}

/**
 * Handle the message containing the server's current state.
 * @param {"running" | "paused" | "idle" | null} state
 * @param {string} [message]
 */
function setServerState(state, message) {
  const previous = serverState;
  serverState = state;
  stateBadge.className = `state-${state ?? "none"}`;
  stateBadge.textContent = state ?? "";
  if (state !== "paused" && pending) leavePaused();
  controls.setState(state, message);

  // node details can be fetched again once the source stops running
  if (state === "idle" && previous !== "idle" && tree.selectedId != null) {
    requestNode(tree.selectedId);
  }
}

function leavePaused() {
  pending = null;
  treePanel.classList.remove("waiting");
  controls.setPaused(null);
}

// ------------------------------------------------------------------ nodes

/**
 * Select a node: outline it, show its quick info and request its full details.
 * @param {NodeRow} row
 * @param {boolean} byUser true for clicks (expands the chart panel)
 */
function selectNode(row, byUser) {
  tree.setSelected(row.id);
  showQuickInfo(row);
  requestNode(row.id);
  if (byUser) openBottomPanel();
}

/** Node panel content available without asking the server: label + tooltip rows */
function showQuickInfo(/** @type {NodeRow} */ row) {
  nodeTitleEl.textContent = row.sublabel != null ? `${row.label} · ${row.sublabel}` : row.label;
  nodeDetailsEl.replaceChildren(
    ...renderBlocks([
      { kind: "kv", rows: [["ID", String(row.id)], ...row.tooltip], highlight: [] },
    ]),
  );
}

/** Keep the quick info of the selected node in sync with periodic tree updates */
function refreshSelectedQuickInfo() {
  if (tree.selectedId == null || requestedNode !== null) return;
  const row = tree.row(tree.selectedId);
  if (row) showQuickInfo(row);
}

/** @param {number} nodeId */
function requestNode(nodeId) {
  if (treeId == null) return;
  nodeReq += 1;
  requestedNode = nodeId;
  chartStatus.textContent = "Loading…";
  connection.send({ type: "request_node", tree_id: treeId, node_id: nodeId, req: nodeReq });
}

/** 
 * The handler for messages coming back from the server in response to clicking on a node
 * in the current tree.
 * @param {NodeInfoMsg} msg */
function handleNodeInfo(msg) {
  if (msg.req !== nodeReq) return;
  requestedNode = null;

  if (msg.error) {
    // keep the quick info and explain why there's nothing more
    nodeDetailsEl.querySelector(".text-error")?.remove();
    nodeDetailsEl.append(el("div", { className: "text-error", text: msg.error }));
    chartStatus.textContent = "";
    return;
  }

  if (msg.title) nodeTitleEl.textContent = msg.title;
  nodeDetailsEl.replaceChildren(...renderBlocks(msg.blocks ?? []));
  setCharts(msg.charts ?? [], `Node ${msg.node_id}`);
}

// ------------------------------------------------------------------ bottom panel

/**
 * @param {Chart[]} newCharts
 * @param {string} status
 */
function setCharts(newCharts, status) {
  charts = newCharts;
  chartStatus.textContent = newCharts.length > 0 ? status : "";
  // keep the same chart tab open if the new node has it
  if (activeTab !== LOG_TAB && !charts.some((c) => c.id === activeTab)) {
    activeTab = charts.length > 0 ? charts[0].id : LOG_TAB;
  }
  renderTabs();
}

function renderTabs() {
  const tabs = [
    ...charts.map((c) => ({ id: c.id, label: c.title })),
    { id: LOG_TAB, label: "Event log" },
  ];
  // with no charts yet, show an empty chart tab so the panel layout is stable
  bottomTabs.replaceChildren(
    ...tabs.map((t) => {
      const btn = el("button", {
        className: t.id === activeTab ? "tab active" : "tab",
        text: t.label,
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        activeTab = t.id;
        renderTabs();
        openBottomPanel();
      });
      return btn;
    }),
  );

  const showLog = activeTab === LOG_TAB;
  eventLogEl.classList.toggle("active", showLog);
  chartSvg.classList.toggle("active", !showLog);
  if (showLog) flushLog();
  else renderActiveChart();
}

function renderActiveChart() {
  if (bottomPanel.classList.contains("panel-collapsed")) return;
  const chart = charts.find((c) => c.id === activeTab) ?? null;
  renderChart(chartSvg, chart, "Click a node to see its charts");
}

function openBottomPanel() {
  if (!bottomPanel.classList.contains("panel-collapsed")) return;
  bottomPanel.classList.replace("panel-collapsed", "panel-expanded");
  // the chart needs its final size before it's drawn
  requestAnimationFrame(() => (activeTab === LOG_TAB ? flushLog() : renderActiveChart()));
}

// clicking the header (but not a tab) toggles the panel
bottomHeader.addEventListener("click", () => {
  if (bottomPanel.classList.contains("panel-expanded")) {
    bottomPanel.classList.replace("panel-expanded", "panel-collapsed");
  } else {
    openBottomPanel();
  }
});

new ResizeObserver(() => {
  if (activeTab !== LOG_TAB) renderActiveChart();
}).observe(chartSvg);

// ------------------------------------------------------------------ event log

/** @type {{ text: string, paused: boolean }[]} log entries waiting to be added to the DOM */
const logBuffer = [];
let logFlushScheduled = false;

/**
 * Add a line to the event log. Skipped events can arrive thousands of times per second,
 * so entries are buffered and added to the DOM at most once per frame.
 * @param {string} text
 * @param {boolean} paused
 */
function appendLog(text, paused) {
  logBuffer.push({ text, paused });
  if (logBuffer.length > MAX_LOG_ENTRIES) logBuffer.splice(0, logBuffer.length - MAX_LOG_ENTRIES);
  if (logFlushScheduled) return;
  logFlushScheduled = true;
  requestAnimationFrame(flushLog);
}

function flushLog() {
  logFlushScheduled = false;
  if (logBuffer.length === 0) return;
  const entries = logBuffer.splice(0, logBuffer.length);
  eventLogEl.append(
    ...entries.map((e) =>
      el("div", { className: e.paused ? "log-entry paused" : "log-entry", text: e.text }),
    ),
  );
  const excess = eventLogEl.childElementCount - MAX_LOG_ENTRIES;
  for (let i = 0; i < excess; i++) eventLogEl.firstElementChild?.remove();
  eventLogEl.scrollTop = eventLogEl.scrollHeight;
}

// ------------------------------------------------------------------ settings + zoom

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    for (const [box, key] of /** @type {[HTMLInputElement, string][]} */ ([
      [showValuesBox, "showValues"],
      [autoFitBox, "autoFit"],
      [anchorBox, "anchorSelected"],
      [topDownBox, "topDown"],
    ])) {
      if (typeof saved[key] === "boolean") box.checked = saved[key];
    }
  } catch {
    // ignore unreadable settings
  }
  if (autoFitBox.checked && anchorBox.checked) anchorBox.checked = false;
  applySettings();
}

function applySettings() {
  tree.showValues = showValuesBox.checked;
  tree.autoFit = autoFitBox.checked;
  tree.anchorSelected = anchorBox.checked;
  tree.topDown = topDownBox.checked;
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        showValues: tree.showValues,
        autoFit: tree.autoFit,
        anchorSelected: tree.anchorSelected,
        topDown: tree.topDown,
      }),
    );
  } catch {
    // not important
  }
}

showValuesBox.addEventListener("change", () => {
  applySettings();
  tree.redraw();
});
topDownBox.addEventListener("change", () => {
  applySettings();
  tree.redraw();
});
// auto-fit and anchoring both move the viewport, so only one can be on
autoFitBox.addEventListener("change", () => {
  if (autoFitBox.checked) anchorBox.checked = false;
  applySettings();
  if (tree.autoFit) tree.fit();
});
anchorBox.addEventListener("change", () => {
  if (anchorBox.checked) autoFitBox.checked = false;
  applySettings();
  if (tree.anchorSelected && tree.selectedId != null) tree.centreOn(tree.selectedId);
});

byId("btn-zoom-in", HTMLButtonElement).addEventListener("click", () => tree.zoomBy(1.25));
byId("btn-zoom-out", HTMLButtonElement).addEventListener("click", () => tree.zoomBy(1 / 1.25));
byId("btn-zoom-fit", HTMLButtonElement).addEventListener("click", () => tree.fit());

// ------------------------------------------------------------------ start

loadSettings();
renderTabs();
if (!(/** @type {any} */ (globalThis).VIEWER_CONFIG?.wsUrl)) {
  connectionEl.textContent =
    "No websocket URL: serve the viewer with `python -m tree_viewer serve`";
} else {
  connection.connect();
}
