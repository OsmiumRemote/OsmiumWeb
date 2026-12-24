import test from "node:test";
import assert from "node:assert/strict";
import { APP_PKT, cursorCssForShapePacket } from "../public/protocol.js";
import { OsmiumRemoteSession } from "../public/relay-session.js";

function packet(id) {
  const bytes = new Uint8Array(8);
  bytes[0] = APP_PKT.HOST_CURSOR_SHAPE;
  new DataView(bytes.buffer).setUint16(4, id, true);
  return bytes;
}

test("remote cursor shape packet maps resize and standard cursors", () => {
  for (const [id, expected] of [[32642, "nwse-resize"], [32643, "nesw-resize"],
    [32644, "ew-resize"], [32645, "ns-resize"], [32513, "text"], [32649, "pointer"],
    [0, "none"], [999, "default"]]) assert.equal(cursorCssForShapePacket(packet(id)), expected);
  assert.equal(cursorCssForShapePacket(new Uint8Array([0x42])), null);
});

test("cursor packets update the active remote canvas", async () => {
  let shape = packet(32644);
  const route = { lastSequence: 0n, lowestSequence: null, highestSequence: 0n, received: 0 };
  const session = { disposed: false, cipher: { decodePacket: async () => shape },
    rxBytesWindow: 0, canvas: { style: {} }, relayRoutes: { video: route }, relayReceiveTail: Promise.resolve(),
    _processIncomingPlain: OsmiumRemoteSession.prototype._processIncomingPlain };
  await OsmiumRemoteSession.prototype._handleIncomingWire.call(session, new Uint8Array(40), route);
  assert.equal(session.canvas.style.cursor, "ew-resize");
  shape = packet(32645);
  await OsmiumRemoteSession.prototype._handleIncomingWire.call(session, new Uint8Array(40), route);
  assert.equal(session.canvas.style.cursor, "ns-resize");
});
