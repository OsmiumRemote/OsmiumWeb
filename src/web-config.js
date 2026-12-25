export const WEB_CLIENT_VERSION = "1.4.1.0";
export const DEFAULT_SIGNALING_ORIGIN = "https://api.osmium.org.cn";
export const DEFAULT_SIGNALING_URL = DEFAULT_SIGNALING_ORIGIN;
export const VIDEO_BITRATE_MAX_KBPS = 64000;
export const VIDEO_FPS_OPTIONS = Object.freeze([30, 60, 90, 120, 144, 165, 180, 240, 360, 460]);
export const DEFAULT_VIDEO_RESOLUTION = "native";
export const VIDEO_RESOLUTIONS = Object.freeze({
    "native": Object.freeze({ width: 0, height: 0 }),
    "8K": Object.freeze({ width: 7680, height: 4320 }),
    "4K": Object.freeze({ width: 3840, height: 2160 }),
    "1440p": Object.freeze({ width: 2560, height: 1440 }),
    "1080p": Object.freeze({ width: 1920, height: 1080 }),
    "720p": Object.freeze({ width: 1280, height: 720 })
});

export function normalizeVideoResolution(preset) {
    return typeof preset === "string" && Object.hasOwn(VIDEO_RESOLUTIONS, preset)
        ? preset
        : DEFAULT_VIDEO_RESOLUTION;
}

export function resolveVideoFps(value, allowHighFps) {
    if (Number(value) === -1) return allowHighFps ? 460 : 60;
    const requested = Math.round(Number(value)) || 60;
    return Math.min(allowHighFps ? VIDEO_FPS_OPTIONS.at(-1) : 60, Math.max(10, requested));
}
