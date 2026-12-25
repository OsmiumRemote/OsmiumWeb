import test from "node:test";
import assert from "node:assert/strict";
import { directIceServers } from "../public/direct-ice.js";

test("direct mode uses local candidates and punch mode configures STUN including IPv6", () => {
  assert.deepEqual(directIceServers("direct", "2001:db8::1", 3478), []);
  assert.deepEqual(directIceServers("punch", "2001:db8::1", 3478)[0], { urls: "stun:[2001:db8::1]:3478" });
  assert.equal(directIceServers("auto", "", 0).length, 2);
});
