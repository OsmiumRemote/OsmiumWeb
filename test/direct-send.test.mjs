import test from "node:test";
import assert from "node:assert/strict";
import { OsmiumRemoteSession } from "../public/relay-session.js";

test("direct data channels send encrypted packets without relay framing", async () => {
  const sent = [];
  const channel = { readyState: "open", send: wire => sent.push([...wire]) };
  const session = { disposed: false, directAttempt: true, ctrlDc: channel,
    cipher: { encodePacket: async plain => new Uint8Array([9, ...plain]) },
    _sendDirectPacket: OsmiumRemoteSession.prototype._sendDirectPacket };
  assert.equal(await OsmiumRemoteSession.prototype._sendAppPacket.call(session, new Uint8Array([1, 2])), true);
  assert.deepEqual(sent, [[9, 1, 2]]);
  channel.readyState = "closed";
  assert.equal(await OsmiumRemoteSession.prototype._sendAppPacket.call(session, new Uint8Array([1])), false);
});

test("relay packets are processed in arrival order despite asynchronous decoding", async () => {
  let finishFirst;
  const seen = [];
  const route = { lastSequence: 0n, lowestSequence: null, highestSequence: 0n, received: 0 };
  const session = { disposed: false, directAttempt: false, rxBytesWindow: 0, relayReceiveTail: Promise.resolve(),
    relayRoutes: { video: route },
    cipher: { decodePacket(data) { return data[0] === 1 ? new Promise(resolve => { finishFirst = () => resolve(data); }) : Promise.resolve(data); } },
    _processIncomingPlain(data) { seen.push(data[0]); } };
  const first = new Uint8Array(40); first[0] = 1;
  const second = new Uint8Array(40); second[0] = 2;
  const a = OsmiumRemoteSession.prototype._handleIncomingWire.call(session, first, route);
  const b = OsmiumRemoteSession.prototype._handleIncomingWire.call(session, second, route);
  await Promise.resolve();
  assert.deepEqual(seen, []);
  finishFirst(); await Promise.all([a, b]);
  assert.deepEqual(seen, [1, 2]);
});

test("peer connection creates the Personal transport channels", async () => {
  const previous = globalThis.RTCPeerConnection, channels = [], offers = [];
  globalThis.RTCPeerConnection = class {
    createDataChannel(name, options) { const dc = { name, options }; channels.push(dc); return dc; }
    addTransceiver(kind, options) { offers.push({ kind, options }); }
    async createOffer() { return { sdp: "offer" }; }
    async setLocalDescription() {}
  };
  try {
    const sent = [];
    const session = { disposed: false, connectionMode: "auto", mediaTrackSupported: true, sessionId: "test", signaling: { send: msg => { sent.push(msg); return true; } } };
    await OsmiumRemoteSession.prototype._startPeerConnection.call(session, "", 3478);
    assert.deepEqual(channels.map(c => [c.name, c.options]), [["ctrl", { ordered: true }], ["media", { ordered: false, maxRetransmits: 1 }], ["audio", { ordered: false, maxRetransmits: 0 }]]);
    assert.deepEqual(offers, [{ kind: "video", options: { direction: "recvonly" } }]);
    assert.equal(sent[0].type, "webrtc_offer");
  } finally { globalThis.RTCPeerConnection = previous; }
});

test("ICE candidates received before answer are applied after remote description", async () => {
  const applied = [];
  const session = {
    disposed: false, sessionId: "test", directAttempt: true, connectionMode: "auto",
    pendingIce: [], remoteDescApplied: false,
    pc: { async setRemoteDescription(value) { applied.push(value.type); }, async addIceCandidate(value) { applied.push(value.candidate); } },
    _fallbackToRelay() { throw new Error("unexpected fallback"); }
  };
  await OsmiumRemoteSession.prototype.handleSignalingMessage.call(session, { type: "webrtc_ice", sessionId: "test", candidate: "candidate:1" });
  assert.equal(session.pendingIce.length, 1);
  await OsmiumRemoteSession.prototype.handleSignalingMessage.call(session, { type: "webrtc_answer", sessionId: "test", sdp: "answer" });
  assert.deepEqual(applied, ["answer", "candidate:1"]);
  assert.equal(session.pendingIce.length, 0);
});

test("automatic direct failure closes the old session before requesting relay", () => {
  const actions = [];
  const session = { disposed: false, directAttempt: true, connectionMode: "auto",
    close(notify, failed) { actions.push(["close", notify, failed]); this.disposed = true; },
    _emit(name) { actions.push([name]); } };
  OsmiumRemoteSession.prototype._fallbackToRelay.call(session);
  assert.deepEqual(actions, [["close", true, true], ["fallback"]]);
  OsmiumRemoteSession.prototype._fallbackToRelay.call(session);
  assert.equal(actions.length, 2);
});
