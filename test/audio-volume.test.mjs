import test from "node:test";
import assert from "node:assert/strict";
import { OsmiumRemoteSession } from "../public/relay-session.js";

test("audio volume is clamped and updates the playback gain", () => {
  const session = { audioVolume: 1, audioGain: { gain: { value: 1 } } };
  const set = value => OsmiumRemoteSession.prototype.setAudioVolume.call(session, value);
  set(0.4);
  assert.equal(session.audioGain.gain.value, 0.4);
  set(2);
  assert.equal(session.audioVolume, 1);
  set(-1);
  assert.equal(session.audioGain.gain.value, 0);
  set(NaN);
  assert.equal(session.audioVolume, 0);
});
