import test from "node:test";
import assert from "node:assert/strict";
import { KEYBOARD_ROWS, keySpec } from "../public/virtual-keyboard.js";
import { OsmiumRemoteSession } from "../public/relay-session.js";
import { buildControlSystemAction } from "../public/protocol.js";

test("Ctrl+Alt+Delete uses the secure system action", async () => {
  const packets = [];
  const session = { disposed: false, viewOnly: false, async _sendAppPacket(data) { packets.push(data); return true; } };
  for (const codes of [["ControlLeft", "AltLeft", "Delete"], ["AltRight", "Delete", "ControlRight"]]) {
    packets.length = 0;
    assert.equal(await OsmiumRemoteSession.prototype.sendKeyCombination.call(session, codes.map(keySpec)), true);
    assert.deepEqual(packets, [buildControlSystemAction(1)]);
  }
});

test("full keyboard entries have valid protocol mappings", () => {
  const codes = KEYBOARD_ROWS.flat().map(([, code]) => code);
  assert.ok(codes.length >= 100);
  for (const code of codes) assert.ok(keySpec(code), code);
  for (const code of ["KeyA", "F12", "NumpadEnter", "ControlLeft", "ArrowDown"]) assert.ok(codes.includes(code));
});

test("up to four keys press in order and release in reverse", async () => {
  const packets = [];
  const session = { disposed: false, viewOnly: false, async _sendAppPacket(data) { packets.push(data); return true; } };
  const keys = ["ControlLeft", "AltLeft", "ShiftLeft", "KeyA"].map(keySpec);
  assert.equal(await OsmiumRemoteSession.prototype.sendKeyCombination.call(session, keys), true);
  const events = packets.map(p => [new DataView(p.buffer).getUint16(4, true), p[8]]);
  assert.deepEqual(events, [[0xa2,1],[0xa4,1],[0xa0,1],[0x41,1],[0x41,0],[0xa0,0],[0xa4,0],[0xa2,0]]);
  assert.equal(await OsmiumRemoteSession.prototype.sendKeyCombination.call(session, [...keys, keySpec("KeyB")]), false);
});

test("a failed key press releases previously pressed keys", async () => {
  const packets = [];
  const session = { disposed: false, viewOnly: false, async _sendAppPacket(data) { packets.push(data); return packets.length !== 2; } };
  assert.equal(await OsmiumRemoteSession.prototype.sendKeyCombination.call(session, [keySpec("ControlLeft"), keySpec("KeyA")]), false);
  assert.deepEqual(packets.map(p => [new DataView(p.buffer).getUint16(4, true), p[8]]), [[0xa2,1],[0x41,1],[0xa2,0]]);
});

test("selecting the same key twice sends two separate presses", async () => {
  const packets = [];
  const session = { disposed: false, viewOnly: false, async _sendAppPacket(data) { packets.push(data); return true; } };
  assert.equal(await OsmiumRemoteSession.prototype.sendKeyCombination.call(session, [keySpec("AltLeft"), keySpec("AltLeft")]), true);
  assert.deepEqual(packets.map(p => [new DataView(p.buffer).getUint16(4, true), p[8]]),
    [[0xa4,1],[0xa4,0],[0xa4,1],[0xa4,0]]);
});
