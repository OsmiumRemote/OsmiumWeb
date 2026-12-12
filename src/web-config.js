export const WEB_CLIENT_VERSION = "1.3.5.0";
export const DEFAULT_SIGNALING_ORIGIN = "https://api.osmiumremote.org";
export const DEFAULT_SIGNALING_URL = DEFAULT_SIGNALING_ORIGIN.replace(/^http/, "ws");
export const VIDEO_BITRATE_MAX_KBPS = 8000;
export const VIDEO_FPS_OPTIONS = Object.freeze([30, 60, 120, 240, 360, 460]);
export const DEFAULT_VIDEO_RESOLUTION = "1080p";
export const VIDEO_RESOLUTIONS = Object.freeze({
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
    const requested = Math.round(Number(value)) || 60;
    return Math.min(allowHighFps ? VIDEO_FPS_OPTIONS.at(-1) : 60, Math.max(10, requested));
}
