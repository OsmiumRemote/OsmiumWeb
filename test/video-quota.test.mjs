import test from "node:test";
import assert from "node:assert/strict";
import { OsmiumRemoteSession } from "../public/relay-session.js";

test("video requests respect relay quota as well as the selected bitrate", () => {
  const session = {
    settings: { bitrateKbps: 64000 }, videoQuotaKbps: 64000, authAccepted: true,
    _videoBitrateKbps: OsmiumRemoteSession.prototype._videoBitrateKbps,
    updates: 0, _updateRemoteVideoParams() { this.updates++; }
  };
  OsmiumRemoteSession.prototype._setVideoQuota.call(session, 6000);
  assert.equal(session._videoBitrateKbps(), 6000);
  assert.equal(session.updates, 1);
  session.settings.bitrateKbps = 4000;
  assert.equal(session._videoBitrateKbps(), 4000);
  OsmiumRemoteSession.prototype._setVideoQuota.call(session, 100000);
  assert.equal(session.videoQuotaKbps, 64000);
});
