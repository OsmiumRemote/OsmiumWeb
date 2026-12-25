export function recordRecentVideoStats(samples, stats, now, windowMs = 10000) {
    samples.push({ at: now, mbps: Number(stats.mbps) || 0, fps: Number(stats.fps) || 0, rttMs: Number(stats.rttMs) || 0 });
    while (samples.length && now - samples[0].at > windowMs) samples.shift();
    return samples;
}

export function summarizeRecentVideoStats(samples) {
    if (!samples.length) return null;
    const rtt = samples.map(s => s.rttMs).filter(n => n > 0);
    const active = samples.filter(s => s.mbps >= 1);
    return {
        peakMbps: Math.max(...samples.map(s => s.mbps)),
        peakRttMs: rtt.length ? Math.max(...rtt) : null,
        activeMinFps: active.length ? Math.min(...active.map(s => s.fps)) : null
    };
}
