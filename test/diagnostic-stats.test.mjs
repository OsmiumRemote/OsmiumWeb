import test from "node:test";
import assert from "node:assert/strict";
import {recordRecentVideoStats, summarizeRecentVideoStats} from "../public/diagnostic-stats.js";

test("recent video statistics exclude stale samples and distinguish active receive rate", () => {
    const samples = [];
    recordRecentVideoStats(samples, {mbps:5,fps:30,rttMs:90}, 0);
    recordRecentVideoStats(samples, {mbps:0.1,fps:2,rttMs:150}, 9000);
    assert.deepEqual(summarizeRecentVideoStats(samples), {peakMbps:5,peakRttMs:150,activeMinFps:30});
    recordRecentVideoStats(samples, {mbps:3,fps:22,rttMs:80}, 11000);
    assert.deepEqual(summarizeRecentVideoStats(samples), {peakMbps:3,peakRttMs:150,activeMinFps:22});
});
