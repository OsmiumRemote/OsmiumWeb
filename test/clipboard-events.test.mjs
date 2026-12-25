import test from "node:test";
import assert from "node:assert/strict";
import { OsmiumRemoteSession } from "../public/relay-session.js";

test("clipboard synchronization follows events and only reads with permission and focus", async () => {
  const oldWindow = globalThis.window, oldDocument = globalThis.document;
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const clipboard = new EventTarget();
  let text = "first", permission = "granted", focused = true, reads = 0;
  clipboard.readText = async () => { reads++; return text; };
  const win = new EventTarget();
  globalThis.window = win;
  globalThis.document = { hasFocus: () => focused };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    clipboard, permissions: { query: async () => ({ state: permission }) }
  } });
  const sent = [];
  const session = {
    clipboardEventsStarted: false, clipboardReadPending: false, lastClipboardText: null,
    settings: { clipboardEnabled: true }, disposed: false, viewOnly: false,
    _addEvt: (target, name, fn) => target.addEventListener(name, fn),
    sendClipboardText(value) { sent.push(value); this.lastClipboardText = value; }
  };
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    OsmiumRemoteSession.prototype._startClipboardEvents.call(session);
    await flush();
    assert.deepEqual(sent, ["first"]);
    clipboard.dispatchEvent(new Event("clipboardchange"));
    await flush();
    assert.deepEqual(sent, ["first"]);
    text = "second"; focused = false;
    clipboard.dispatchEvent(new Event("clipboardchange"));
    await flush();
    assert.equal(reads, 2);
    focused = true; win.dispatchEvent(new Event("focus"));
    await flush();
    assert.deepEqual(sent, ["first", "second"]);
    permission = "denied"; text = "third";
    clipboard.dispatchEvent(new Event("clipboardchange"));
    await flush();
    assert.deepEqual(sent, ["first", "second"]);
    session.disposed = true;
  } finally {
    globalThis.window = oldWindow; globalThis.document = oldDocument;
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator);
    else delete globalThis.navigator;
  }
});
