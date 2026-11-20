// @ts-check
//
// The "Controls" panel: progress bar, pause/continue, input widgets and the auto-skip
// event list, all built from the session description.

import { byId, el } from "./dom.js";

/** @typedef {import("./protocol.js").SessionMsg} SessionMsg */
/** @typedef {import("./protocol.js").EventMsg} EventMsg */
/** @typedef {import("./protocol.js").Progress} Progress */

const STORAGE_PREFIX = "tree_viewer.skip.";

export class Controls {
  /**
   * @param {{ onContinue: () => void, onPause: () => void, onSkipChange: () => void }} handlers
   */
  constructor(handlers) {
    this.handlers = handlers;

    this.progressGroup = byId("progress-group", HTMLDivElement);
    this.progressLabel = byId("progress-label", HTMLDivElement);
    this.progress = byId("progress", HTMLProgressElement);
    this.btnPause = byId("btn-pause", HTMLButtonElement);
    this.eventStatus = byId("event-status", HTMLDivElement);
    this.inputsEl = byId("inputs", HTMLDivElement);
    this.btnContinue = byId("btn-continue", HTMLButtonElement);
    this.skipGroup = byId("skip-group", HTMLDivElement);
    this.skipList = byId("skip-list", HTMLDivElement);

    /** @type {SessionMsg | null} */
    this.session = null;
    /** @type {Map<string, HTMLInputElement>} */
    this.skipBoxes = new Map();
    /** @type {Map<string, HTMLInputElement>} */
    this.inputBoxes = new Map();
    /** @type {Set<string>} inputs enabled by the pending event */
    this.enabledInputs = new Set();

    this.connected = false;
    this.paused = false;
    this.pauseRequested = false;
    /** @type {"running" | "paused" | "idle" | null} */
    this.state = null;
    /** @type {Progress | null} latest progress, applied once per animation frame */
    this.pendingProgress = null;

    this.btnContinue.addEventListener("click", () => this.handlers.onContinue());
    this.btnPause.addEventListener("click", () => {
      if (this.paused) {
        this.handlers.onContinue();
        return;
      }
      this.pauseRequested = true;
      this.handlers.onPause();
      this.updateButtons();
    });
    byId("btn-skip-all", HTMLButtonElement).addEventListener("click", () =>
      this.setAllSkipped(true),
    );
    byId("btn-skip-none", HTMLButtonElement).addEventListener("click", () =>
      this.setAllSkipped(false),
    );
    this.updateButtons();
  }

  /**
   * Build the controls for a session, based on the session message passed from the server.
   * @param {SessionMsg} session
   */
  configure(session) {
    this.session = session;
    // hidden until the source reports progress (see showProgress)
    this.progressGroup.hidden = true;

    // auto-skip checkboxes, restoring the user's previous choices for this source
    const saved = this.loadSkipChoices(session.title);
    this.skipBoxes.clear();
    /** @type {HTMLElement[]} */
    const rows = [];
    /** @type {number | null} */
    let lastGroup = null;

    // iterate over the events defined by the session and create a list of checkboxes
    // for them, so the user can toggle pausing on them on/off
    for (const spec of session.events ?? []) {
      if (!spec.skippable) continue;
      if (lastGroup !== null && spec.group !== lastGroup)
        rows.push(el("div", { className: "skip-gap" }));
      lastGroup = spec.group;

      const box = /** @type {HTMLInputElement} */ (
        el("input", { attrs: { type: "checkbox", id: `skip-${spec.id}` } })
      );
      box.checked = saved[spec.id] ?? !spec.pause_default;
      box.addEventListener("change", () => this.skipChanged());
      this.skipBoxes.set(spec.id, box);
      rows.push(
        el("div", { className: "check-row" }, [
          box,
          el("label", { text: spec.label, attrs: { for: `skip-${spec.id}` } }),
        ]),
      );
    }
    this.skipList.replaceChildren(...rows);
    this.skipGroup.hidden = this.skipBoxes.size === 0;

    // input widgets (to allow values to be overridden/edited)
    this.inputBoxes.clear();
    this.inputsEl.replaceChildren(
      ...(session.inputs ?? []).map((spec) => {
        /** @type {Record<string, string>} */
        const attrs = { type: spec.kind === "text" ? "text" : "number", id: `input-${spec.id}` };
        if (spec.min != null) attrs.min = String(spec.min);
        if (spec.max != null) attrs.max = String(spec.max);
        if (spec.step != null) attrs.step = String(spec.step);
        if (spec.placeholder) attrs.placeholder = spec.placeholder;
        const input = /** @type {HTMLInputElement} */ (el("input", { attrs }));
        input.disabled = true;
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") this.handlers.onContinue();
        });
        this.inputBoxes.set(spec.id, input);
        return el("div", { className: "input-row" }, [
          el("label", { text: spec.label, attrs: { for: `input-${spec.id}` } }),
          input,
        ]);
      }),
    );

    this.setPaused(null);
    this.setProgress(null);
  }

  /** @returns {string[]} ids of the events being auto-skipped */
  skippedEvents() {
    return [...this.skipBoxes].filter(([, box]) => box.checked).map(([id]) => id);
  }

  /** @param {string} eventId */
  isSkipped(eventId) {
    return this.skipBoxes.get(eventId)?.checked ?? false;
  }

  /** @param {boolean} skipped */
  setAllSkipped(skipped) {
    for (const box of this.skipBoxes.values()) box.checked = skipped;
    this.skipChanged();
  }

  /** record current skipped event choices in local storage */
  skipChanged() {
    if (this.session) {
      /** @type {Record<string, boolean>} */
      const choices = {};
      for (const [id, box] of this.skipBoxes) choices[id] = box.checked;
      try {
        localStorage.setItem(STORAGE_PREFIX + this.session.title, JSON.stringify(choices));
      } catch {
        // storage may be unavailable (private/incognito mode etc.), just skip the attempt
      }
    }
    this.handlers.onSkipChange();
  }

  /** @param {string} title @returns {Record<string, boolean>} */
  loadSkipChoices(title) {
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + title);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * Show the paused event (or clear the paused state with null).
   * @param {EventMsg | null} event
   */
  setPaused(event) {
    this.paused = event !== null;
    if (event) this.pauseRequested = false;
    this.enabledInputs = new Set(event?.inputs_enabled ?? []);
    for (const [id, input] of this.inputBoxes) {
      input.disabled = !this.enabledInputs.has(id);
      if (input.disabled) input.value = "";
    }
    this.eventStatus.textContent = event ? event.log : "";
    this.updateButtons();
  }

  /** @returns {Record<string, string>} values of the enabled, non-empty inputs */
  collectInputs() {
    /** @type {Record<string, string>} */
    const values = {};
    for (const id of this.enabledInputs) {
      const input = this.inputBoxes.get(id);
      if (input && input.value.trim() !== "") values[id] = input.value.trim();
    }
    return values;
  }

  /**
   * @param {"running" | "paused" | "idle" | null} state
   * @param {string | undefined} message
   */
  setState(state, message) {
    this.state = state;
    if (state !== "running") this.pauseRequested = false;
    if (!this.paused) this.eventStatus.textContent = message ?? "";
    this.updateButtons();
  }

  /** @param {boolean} connected */
  setConnected(connected) {
    this.connected = connected;
    if (!connected) {
      this.setPaused(null);
      this.state = null;
    }
    this.updateButtons();
  }

  updateButtons() {
    this.btnContinue.disabled = !this.paused;
    this.btnContinue.classList.toggle("required", this.paused);
    if (this.paused) {
      this.btnPause.textContent = "Resume";
      this.btnPause.disabled = false;
    } else if (this.pauseRequested) {
      this.btnPause.textContent = "Pausing…";
      this.btnPause.disabled = true;
    } else {
      this.btnPause.textContent = "Pause";
      this.btnPause.disabled = !this.connected || this.state !== "running";
    }
  }

  /**
   * Show the progress bar and Pause button. Called once the source reports progress (a tree
   * with a known simulation total, or a progress update); they stay visible for the rest of
   * the session.
   */
  showProgress() {
    this.progressGroup.hidden = false;
  }

  /**
   * Update the progress bar (at most once per animation frame).
   * @param {Progress | null | undefined} progress
   */
  setProgress(progress) {
    if (progress === null) {
      this.pendingProgress = null;
      this.progress.value = 0;
      this.progressLabel.textContent = "Waiting…";
      return;
    }
    if (!progress || !progress.total) return;
    this.showProgress();
    const scheduled = this.pendingProgress !== null;
    this.pendingProgress = progress;
    if (scheduled) return;
    requestAnimationFrame(() => {
      const p = this.pendingProgress;
      this.pendingProgress = null;
      if (!p) return;
      this.progress.max = p.total;
      this.progress.value = p.done;
      this.progressLabel.textContent = p.label ?? `${p.done} / ${p.total}`;
    });
  }
}
