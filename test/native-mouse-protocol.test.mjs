import test from "node:test";
import assert from "node:assert/strict";
import { APP_PKT, buildControlNativeMouseCursor } from "../public/protocol.js";

test("native mouse cursor control matches the host packet layout", () => {
  for (const enabled of [false, true]) {
    const packet = buildControlNativeMouseCursor(enabled);
    assert.equal(packet.length, 8);
    assert.equal(packet[0], APP_PKT.CONTROL_NATIVE_MOUSE_CURSOR);
    assert.equal(new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getInt32(4, true), Number(enabled));
  }
});
