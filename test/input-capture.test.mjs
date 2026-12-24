import test from "node:test";
import assert from "node:assert/strict";
import { OsmiumRemoteSession } from "../public/relay-session.js";

test("releasing input capture releases held input", async () => {
  const previous = globalThis.document;
  const canvas = { style: {} };
  let pointerExited = 0, inputsReleased = 0;
  globalThis.document = { fullscreenElement: {}, pointerLockElement: canvas,
    exitPointerLock() { pointerExited++; this.pointerLockElement = null; } };
  const events = [];
  const session = { disposed: false, viewOnly: false, inputCaptured: true,
    canvas, settings: {}, caps: {},
    _releaseAllHeldInputs() { inputsReleased++; },
    _emit(name, value) { events.push([name, value]); } };
  try {
    OsmiumRemoteSession.prototype.setInputCapture.call(session, false);
    assert.equal(session.inputCaptured, false);
    assert.equal(inputsReleased, 1);
    assert.equal(pointerExited, 0);
    assert.deepEqual(events, [["inputCapture", false]]);
    OsmiumRemoteSession.prototype.setInputCapture.call(session, false);
    assert.equal(inputsReleased, 1);
  } finally { globalThis.document = previous; }
});

test("entering the canvas captures input and leaving releases held keys", () => {
  const oldWindow = globalThis.window, oldDocument = globalThis.document;
  const win = new EventTarget(), doc = new EventTarget(), canvas = new EventTarget();
  canvas.style = {};
  doc.fullscreenElement = null; doc.pointerLockElement = null; doc.activeElement = null;
  canvas.width = 100; canvas.height = 100;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  globalThis.window = win; globalThis.document = doc;
  const packets = [];
  const session = Object.assign(Object.create(OsmiumRemoteSession.prototype), {
    canvas, disposed: false, viewOnly: false, inputCaptured: false, mouseRelative: false,
    keyboardLocked: false, settings: {}, caps: {}, heldKeys: new Set(), heldButtons: new Set(),
    _boundEvents: [], callbacks: {}, _sendAppPacket: data => packets.push(data)
  });
  const event = (name, properties = {}) => Object.assign(new Event(name, { cancelable: true }), properties);
  try {
    session._bindInputHandlers();
    win.dispatchEvent(event("keydown", { code: "KeyA" }));
    assert.equal(packets.length, 0);
    canvas.dispatchEvent(event("mouseenter"));
    assert.equal(session.inputCaptured, true);
    canvas.dispatchEvent(event("mousedown", { button: 0, clientX: 20, clientY: 30 }));
    win.dispatchEvent(event("keydown", { code: "KeyA" }));
    assert.equal(session.heldKeys.has("KeyA"), true);
    canvas.dispatchEvent(event("mouseleave"));
    assert.equal(session.inputCaptured, false);
    assert.equal(session.heldKeys.size, 0);
    assert.equal(session.heldButtons.size, 0);
    const count = packets.length;
    win.dispatchEvent(event("keydown", { code: "KeyB" }));
    assert.equal(packets.length, count);
  } finally { globalThis.window = oldWindow; globalThis.document = oldDocument; }
});
