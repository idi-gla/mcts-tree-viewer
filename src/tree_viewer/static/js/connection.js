// @ts-check
//
// Websocket connection to the viewer server, with automatic reconnection.

const RECONNECT_DELAY_MS = 1000;

export class Connection {
  /**
   * @param {string} url
   * @param {{ onMessage: (msg: any) => void, onOpen: () => void, onClose: () => void }} handlers
   */
  constructor(url, handlers) {
    this.url = url;
    this.handlers = handlers;
    /** @type {WebSocket | null} */
    this.ws = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.retryTimer = null;
  }

  get isOpen() {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect() {
    // clear a pending retry timer, if any
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    // if there's an active socket that isn't closed already, bail out
    if (this.ws !== null && this.ws.readyState !== WebSocket.CLOSED) return;

    const ws = new WebSocket(this.url);
    this.ws = ws;

    // called when the connection is opened
    ws.onopen = () => this.handlers.onOpen();

    ws.onclose = (evt) => {
      if (this.ws !== ws) return;
      console.info(`websocket closed: code=${evt.code} reason="${evt.reason}"`);
      this.ws = null;
      this.handlers.onClose();
      this.retryTimer = setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
    };

    // errors are always followed by a close event, which does the work
    ws.onerror = () => {};

    ws.onmessage = (evt) => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        console.warn("ignoring non-JSON message", evt.data);
        return;
      }
      if (msg && typeof msg.type === "string") this.handlers.onMessage(msg);
    };
  }

  /**
   * Send a message, returning false if not connected.
   * @param {Record<string, unknown>} msg
   */
  send(msg) {
    if (!this.isOpen || this.ws === null) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }
}
