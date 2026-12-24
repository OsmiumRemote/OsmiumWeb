import test from "node:test";
import assert from "node:assert/strict";
import { OsmiumRemoteSession } from "../public/relay-session.js";

test("native video track keeps input canvas aligned with the received size", async () => {
  const classes = () => {
    const items = new Set(["hidden"]);
    return { add: value => items.add(value), remove: value => items.delete(value), contains: value => items.has(value) };
  };
  const stream = {};
  const canvas = { classList: classes(), width: 0, height: 0 };
  const video = { classList: classes(), videoWidth: 1920, videoHeight: 1080, play: async () => {} };
  const session = { disposed: false, canvas, video };
  OsmiumRemoteSession.prototype._attachStandardVideoTrack.call(session, { kind: "video" }, [stream]);
  assert.equal(video.srcObject, stream);
  assert.deepEqual([canvas.width, canvas.height], [1920, 1080]);
  assert.equal(canvas.classList.contains("input-overlay"), true);
  video.videoWidth = 1280; video.videoHeight = 720; video.onloadedmetadata();
  assert.deepEqual([session.videoWidth, session.videoHeight], [1280, 720]);
});
