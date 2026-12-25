import { VIDEO_BITRATE_MAX_KBPS, VIDEO_RESOLUTIONS, WEB_CLIENT_VERSION, normalizeVideoResolution, resolveVideoFps } from "../src/web-config.js";
import { t } from "./i18n.js";
import { directIceServers } from "./direct-ice.js";
import {
    APP_PKT,
    cursorCssForShapePacket,
    AUDIO_FLAG,
    VIDEO_CODEC,
    DOM_CODE_TO_VK,
    buildControlNativeMouseCursor,
    OsmiumWireCipher,
    OsmiumAuxClipboard,
    bytesToHex,
    bytesToBase64,
    base64ToBytes,
    randomBytes,
    generateClientEcdh,
    deriveSessionAesKey,
    deriveAudioAesKey,
    computeAccessAuthTag,
    bindSignalingAuthTag,
    buildAuthRequest,
    buildPing,
    buildAudioPing,
    buildAudioControl,
    buildVideoIdrRequest,
    buildInputKey,
    buildInputMouseMove,
    buildInputMouseButton,
    buildInputMouseWheel,
    buildInputUnicodeText,
    buildInputGamepad,
    buildControlSwitchDisplay,
    buildControlVideoParams,
    buildControlMouseMode,
    buildControlSystemAction,
    buildAuxPacket,
    parseAuthResponse,
    parsePong,
    parseAudioPong,
    parseVideoChunk,
    parseAudioFrame,
    parseHostStatusJson
} from "./protocol.js";

import { HttpsChannel } from "./https-channel.js";
const RELAY_CONNECT_TIMEOUT_MS = 15000;
const SESSION_CONNECT_TIMEOUT_MS = 28000;
const RELAY_QUEUE_TIMEOUT_MS = 145000;
const PATH_PROBE_TIMEOUT_MS = 3500;
const OPUS_CONFIG = { codec: "opus", sampleRate: 48000, numberOfChannels: 2 };
const relayCaps = ["community-relay-v2", "community-relay-queue", "community-relay-quality-v1", "audio-sep-v2"];
const DIRECT_REORDER_MIN_MS = 120, DIRECT_REORDER_MAX_MS = 240, DIRECT_MAX_BUFFERED_FRAMES = 32;
if (typeof WebSocket === "function") relayCaps.push("community-relay-wss-v1");
const WORKLET_SCRIPT_URL = (typeof document !== "undefined" && document.currentScript && document.currentScript.src)
    ? new URL(document.currentScript.src).pathname
    : "/audio-worklet.js";

function measureSocketPath(url, signal) {
    const samples = [0, 0];
    return new Promise(resolve => {
        let socket;
        try { socket = new WebSocket(url); } catch { return resolve(samples); }
        let index = 0, nonce, sentAt;
        const timer = setTimeout(finish, PATH_PROBE_TIMEOUT_MS);
        function finish() {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
            socket.close();
            resolve(samples);
        }
        function ping() {
            if (socket.readyState !== WebSocket.OPEN) return finish();
            nonce = bytesToHex(randomBytes(8)).toLowerCase();
            sentAt = performance.now();
            socket.send(nonce);
        }
        signal.addEventListener("abort", finish, { once: true });
        socket.onopen = ping;
        socket.onmessage = event => {
            if (event.data !== nonce) return finish();
            samples[index++] = Math.max(1, Math.min(2500, Math.round(performance.now() - sentAt)));
            if (index === samples.length) finish();
            else ping();
        };
        socket.onclose = finish;
        socket.onerror = finish;
    });
}

async function measureRelayPath(candidate, signal) {
    const samples = [0, 0];
    try {
        const url = new URL(candidate?.url);
        if (signal.aborted || !["https:", "wss:"].includes(url.protocol) || url.pathname !== "/relay" ||
            url.username || url.password || url.search || url.hash) return samples;
        url.pathname = "/relay-ping";
        if (url.protocol === "wss:") return measureSocketPath(url, signal);
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(PATH_PROBE_TIMEOUT_MS)]);
        for (let i = 0; i < samples.length; i++) {
            const nonce = bytesToHex(randomBytes(8)).toLowerCase();
            url.searchParams.set("n", nonce);
            const start = performance.now();
            const response = await fetch(url, { method: "HEAD", redirect: "error", credentials: "omit",
                cache: "no-store", referrerPolicy: "no-referrer", signal: deadline });
            if (response.status !== 204 || response.headers.get("X-Osmium-Pong") !== nonce) break;
            samples[i] = Math.max(1, Math.min(2500, Math.round(performance.now() - start)));
        }
    } catch {}
    return samples;
}

export async function detectBrowserCapabilities() {
    const ua = navigator.userAgent || "";
    const isFirefox = /Firefox\//i.test(ua);
    const isSafari = /Safari\//i.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\//i.test(ua);
    const isEdge = /Edg\//i.test(ua);
    const isOpera = /OPR\//i.test(ua);
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    const hasTouch = Boolean(isMobile || (navigator.maxTouchPoints || 0) > 0 || "ontouchstart" in window);
    const isChromium = /Chrome\/|Chromium\//i.test(ua) && !isFirefox && !isSafari;
    const isChromeDesktop = isChromium && !isMobile;

    const hasStreaming = typeof fetch === "function" && typeof ReadableStream === "function" && typeof AbortSignal.any === "function";
    const hasVideoDecoder = typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function";
    const hasAudioDecoder = typeof AudioDecoder === "function" && typeof EncodedAudioChunk === "function" && typeof AudioWorkletNode === "function";
    const hasPointerLock = typeof document.documentElement.requestPointerLock === "function";
    const hasGamepad = Boolean(isChromeDesktop && typeof navigator.getGamepads === "function");
    const hasClipboard = Boolean(navigator.clipboard && typeof navigator.clipboard.readText === "function");

    const supportedCodecs = [];
    if (hasVideoDecoder) {
        const probes = [
            { id: VIDEO_CODEC.H264, name: "H.264", config: { codec: "avc1.640032", avc: { format: "annexb" }, optimizeForLatency: true } },
            { id: VIDEO_CODEC.HEVC, name: "HEVC", config: { codec: "hvc1.1.6.L120.90", hevc: { format: "annexb" }, optimizeForLatency: true } },
            { id: VIDEO_CODEC.AV1, name: "AV1", config: { codec: "av01.0.08M.08", optimizeForLatency: true } }
        ];
        for (const p of probes) {
            if (!isChromeDesktop && p.id !== VIDEO_CODEC.H264) continue;
            try {
                const res = await VideoDecoder.isConfigSupported(p.config);
                if (res && res.supported) {
                    supportedCodecs.push({ id: p.id, name: p.name });
                }
            } catch {}
        }
        if (supportedCodecs.length === 0) {
            try {
                const res = await VideoDecoder.isConfigSupported({ codec: "avc1.42E028", avc: { format: "annexb" } });
                if (res && res.supported) supportedCodecs.push({ id: VIDEO_CODEC.H264, name: "H.264" });
            } catch {}
        }
    }

    let canAudioDecode = false;
    if (hasAudioDecoder) {
        try {
            const res = await AudioDecoder.isConfigSupported({ codec: "opus", sampleRate: 48000, numberOfChannels: 2 });
            canAudioDecode = Boolean(res && res.supported);
        } catch {}
    }

    let browserName = "other";
    if (isChromeDesktop && !isEdge && !isOpera) browserName = "chrome";
    else if (isEdge && !isMobile) browserName = "edge";
    else if (isFirefox) browserName = "firefox";
    else if (isSafari) browserName = "safari";
    else if (isChromeDesktop) browserName = "chromium";

    return {
        browserName,
        isChromeFull: isChromeDesktop && hasStreaming && supportedCodecs.length > 0,
        isFirefox,
        isSafari,
        isMobile,
        hasTouch,
        canConnect: hasStreaming && supportedCodecs.length > 0,
        supportedCodecs,
        canAudioDecode,
        hasPointerLock: hasPointerLock && !isMobile,
        hasGamepad,
        hasClipboard,
        allowHighFps: isChromeDesktop
    };
}

export class SignalingHubClient {
    constructor(handlers = {}) {
        this.handlers = handlers;
        this.ws = null;
        this.url = "";
        this.deviceId = "";
        this.ltoken = "";
        this.closed = false;
        this.registered = false;
        this.heartbeatTimer = null;
        this.sessionIds = new Set();
        this.reconnectTimer = null;
        this.pathProbeTimer = null;
        this.pathProbe = null;
    }

    connect(url, deviceId, ltoken) {
        this.url = url;
        this.deviceId = deviceId;
        this.ltoken = ltoken;
        this.closed = false;
        this._open();
    }

    updateToken(ltoken) {
        this.ltoken = ltoken || "";
        if (this.registered) {
            this.send({ type: "auth_update", ltoken: this.ltoken });
        }
    }

    _open() {
        this._cleanupSocket();
        if (this.closed || !this.url || !this.deviceId || !this.ltoken) return;
        let ws;
        try {
            ws = new HttpsChannel(this.url);
        } catch {
            this._scheduleReconnect();
            return;
        }
        this.ws = ws;
        ws.onopen = () => {
            if (this.ws !== ws) return;
            this.send({
                type: "register",
                deviceId: this.deviceId,
                deviceName: "Osmium Web",
                osVersion: "Web",
                clientVersion: WEB_CLIENT_VERSION,
                allowRemote: false,
                ltoken: this.ltoken
            });
        };
        ws.onmessage = (event) => {
            if (this.ws !== ws || typeof event.data !== "string") return;
            let msg;
            try {
                msg = JSON.parse(event.data);
            } catch {
                return;
            }
            if (!msg || typeof msg.type !== "string") return;
            if (msg.type === "registered") {
                this.registered = true;
                this._startHeartbeat();
                this._requestRelayPathProbe();
                this._emit("registered", msg);
                return;
            }
            if (msg.type === "relay_path_probe") {
                void this._probeRelayPaths(ws, msg);
                return;
            }
            if (msg.type === "pong") {
                this.pendingPing = 0;
                return;
            }
            if (msg.type === "replaced") {
                this.closed = true;
                this._emit("replaced");
                return;
            }
            if (msg.type === "account_revoked") {
                this._emit("revoked", msg);
                return;
            }
            if (msg.type === "account_devices_sync") {
                this._emit("devices", Array.isArray(msg.devices) ? msg.devices : []);
                return;
            }
            if (msg.type === "connect_cooldown") {
                this._emit("cooldown", Number(msg.remainingMs || msg.cooldownMs || 0));
                return;
            }
            this._emit("message", msg);
        };
        ws.onclose = () => {
            if (this.ws !== ws) return;
            this.registered = false;
            this._stopHeartbeat();
            this._stopRelayPathProbe();
            if (!this.closed) this._scheduleReconnect();
        };
        ws.onerror = () => {};
    }

    _startHeartbeat() {
        this._stopHeartbeat();
        this.pendingPing = 0;
        let sentAt = performance.now();
        this.heartbeatTimer = setInterval(() => {
            const channel = this.ws;
            if (!channel || channel.readyState !== HttpsChannel.OPEN) return;
            const now = performance.now();
            if (this.pendingPing) {
                if (now - this.pendingPing > 12000) channel.close(1006, false);
                return;
            }
            if (now - sentAt < (this.sessionIds.size ? 9900 : 19900)) return;
            sentAt = this.pendingPing = now;
            if (!this.send({ type: "ping", clientTs: Math.round(now), sessionIds: [...this.sessionIds] })) {
                channel.close(1006, false);
            }
        }, 2000);
    }

    _stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }

    _requestRelayPathProbe() {
        clearTimeout(this.pathProbeTimer);
        if (!this.registered || !this.send({ type: "relay_path_request", transportCaps: relayCaps })) return;
        this.pathProbeTimer = setTimeout(() => this._requestRelayPathProbe(), 35000 + Math.random() * 10000);
    }

    async _probeRelayPaths(ws, { probeId, candidates }) {
        if (this.pathProbe || !this.registered || typeof probeId !== "string" || probeId.length !== 36 ||
            !Array.isArray(candidates) || candidates.length < 1 || candidates.length > 3) return;
        const controller = new AbortController();
        this.pathProbe = controller;
        try {
            const results = await Promise.all(candidates.map(candidate => measureRelayPath(candidate, controller.signal)));
            if (this.ws === ws && this.registered && !controller.signal.aborted) {
                this.send({ type: "relay_path_result", probeId, results });
            }
        } finally {
            if (this.pathProbe === controller) this.pathProbe = null;
        }
    }

    _stopRelayPathProbe() {
        clearTimeout(this.pathProbeTimer);
        this.pathProbeTimer = null;
        this.pathProbe?.abort();
        this.pathProbe = null;
    }

    _scheduleReconnect() {
        if (this.closed || this.reconnectTimer) return;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (!this.closed) this._open();
        }, 2500);
    }

    _cleanupSocket() {
        this._stopHeartbeat();
        this._stopRelayPathProbe();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.ws) {
            const old = this.ws;
            this.ws = null;
            old.onopen = null;
            old.onmessage = null;
            old.onclose = null;
            old.onerror = null;
            try { old.close(1000); } catch {}
        }
        this.registered = false;
    }

    send(obj) {
        if (!this.ws || this.ws.readyState !== HttpsChannel.OPEN) return false;
        try {
            this.ws.send(JSON.stringify(obj));
            return true;
        } catch {
            return false;
        }
    }

    disconnect() {
        this.closed = true;
        this._cleanupSocket();
    }

    _emit(name, payload) {
        const fn = this.handlers[name];
        if (typeof fn === "function") fn(payload);
    }
}

export class OsmiumRemoteSession {
    constructor({ signaling, canvas, video = null, caps, settings, callbacks }) {
        this.signaling = signaling;
        this.canvas = canvas;
        this.video = video;
        this.ctx2d = canvas.getContext("2d", { alpha: false, desynchronized: true });
        this.caps = caps;
        this.settings = settings;
        this.callbacks = callbacks || {};

        this.sessionId = "";
        this.sessionToken = null;
        this.targetDeviceId = "";
        this.hostName = "";
        this.viewOnly = false;
        this.accessCode = "";
        this.sameAccount = false;

        this.ecdh = null;
        this.authTag = null;
        this.cipher = null;
        this.audioCipher = null;
        this.relayRoutes = { video: null, audio: null };
        this.relayReceiveTail = Promise.resolve();
        this.directAttempt = false;
        this.directFamily = "p2p";
        this.mediaTrackSupported = true;
        this.pendingIce = [];
        this.remoteDescApplied = false;
        this.directReorderTimer = null;
        this.directFrameLossTimes = [];
        this.directLastIdrRequestAt = 0;
        this.directFrameLossEvents = 0;
        this.directIncompleteFrames = 0;
        this.diagMissingChunks = 0;
        this.diagIncompleteKeyframes = 0;
        this.diagPeakFrames = 0;
        this.diagLossKeyRequests = 0;
        this.directMissingFrames = 0;
        this.directLateFrames = 0;
        this.directExpiredFrameIds = new Set();
        this.videoCompleteFrames = 0;
        this.videoKeyFrames = 0;
        this.videoPayloadBytes = 0;
        this.maxVideoFrameBytes = 0;
        this.lastCompleteFrameAtMs = 0;
        this.maxFrameArrivalGapMs = 0;
        this.directVideoChunksReceived = 0;
        this.rtpVideoBytes = null;
        this.rtpVideoFramesDecoded = null;
        this.relayFailures = new Map();
        this.videoQuotaKbps = VIDEO_BITRATE_MAX_KBPS;
        this.relayQueueWaiting = false;
        this.auxClipboard = null;
        this.lastClipboardText = null;
        this.clipboardReadPending = false;
        this.clipboardEventsStarted = false;
        this.relayRequested = false;

        this.videoDecoder = null;
        this.activeCodecId = 0;
        this.videoFallback = null;
        this.waitingKeyframe = true;
        this.frameBuffers = new Map();
        this.lastCompletedFrameId = 0;
        this.decodedFramesWindow = 0;
        this.rxBytesWindow = 0;
        this.videoWidth = 0;
        this.videoHeight = 0;
        this.rttMs = 0;

        this.audioCtx = null;
        this.audioWorklet = null;
        this.audioGain = null;
        this.audioVolume = Number.isFinite(Number(settings.audioVolume)) ? Math.max(0, Math.min(1, Number(settings.audioVolume))) : 1;
        this.audioDecoder = null;
        this.audioPipelineStarting = false;
        this.audioMuted = !settings.audioEnabled;
        this.audioPingTimer = null;
        this.audioJitterTimer = null;
        this.audioJitterMap = new Map();
        this.audioExpectedSeq = 0;
        this.audioHasExpectedSeq = false;
        this.audioPriming = true;
        this.audioFirstArrivalUs = 0;
        this.audioLastPopUs = 0;
        this.audioNeedFadeIn = true;
        this.audioWorkletBufferedFrames = 0;
        this.audioJitterUs = 8000;
        this.audioPeakLateUs = 12000;
        this.audioLastOutputEndUs = 0;
        this.audioHasLastArrival = false;
        this.audioLastArrivalUs = 0;
        this.audioLastCaptureUs = 0;
        this.audioStatsExpected = 0;
        this.audioStatsLost = 0;
        this.audioStatsWinStartMs = 0;
        this.audioLossPermille = 0;
        this.clockOffsetUs = 0;
        this.bestClockRttUs = 0;
        this.lastBestRttResetUs = 0;
        this.hasClockOffset = false;
        this.videoPresentOffsetUs = 0;
        this.hasVideoOffset = false;
        this.lastVideoRenderUs = 0;
        this.audioPlaybackRate = 1.0;

        this.mouseRelative = false;
        this.nativeMouseRequested = false;
        this.inputCaptured = false;
        this.nativeRawPointerSeen = false;
        this.remoteCursorCss = "default";
        this.heldKeys = new Set();
        this.heldButtons = new Set();
        this.touchLongPressTimer = null;
        this.gamepadRaf = 0;
        this.lastGamepadSig = "";

        this.pingTimer = null;
        this.statsTimer = null;
        this.authTimer = null;
        this.connectTimer = null;
        this.idrTimer = null;
        this.established = false;
        this.authAccepted = false;
        this.disposed = false;
        this.hostStatus = null;

        this._boundEvents = [];
    }

    async start({ targetDeviceId, accessCode, sameAccount, viewOnly, hostName, relayOnly = false }) {
        this.hostStatus = null;
        this.targetDeviceId = String(targetDeviceId || "").replace(/\D/g, "");
        this.accessCode = String(accessCode || "");
        this.sameAccount = Boolean(sameAccount);
        this.viewOnly = Boolean(viewOnly);
        this.hostName = hostName || this.targetDeviceId;
        const requestedMode = relayOnly ? "relay" : this.settings.connectionMode;
        this.connectionMode = ["auto", "punch", "direct", "relay"].includes(requestedMode) ? requestedMode : "auto";
        this.directAttempt = this.connectionMode !== "relay" && typeof RTCPeerConnection === "function";
        if (!this.directAttempt && (this.connectionMode === "direct" || this.connectionMode === "punch")) {
            this._fail(t("rtc_err_no_channel"));
            return;
        }
        this.sessionToken = randomBytes(16);
        this.sessionId = bytesToHex(this.sessionToken);
        try {
            this.ecdh = await generateClientEcdh();
        } catch {
            if (!this.disposed) this._fail(t("rtc_err_crypto_init"));
            return;
        }
        if (this.disposed) return;
        this.waitingKeyframe = true;

        this._emit("stage", t("stage_connecting_target"));
        this._armConnectTimeout(SESSION_CONNECT_TIMEOUT_MS);

        const ok = this.signaling.send({
            type: "connect_request",
            sessionId: this.sessionId,
            targetDeviceId: this.targetDeviceId,
            clientName: "Osmium Web",
            clientPublicKey: this.ecdh.publicKeyBase64,
            boundAuth: true,
            enableEncryption: true,
            sameAccountConnect: this.sameAccount,
            viewOnly: this.viewOnly,
            relayOnly: !this.directAttempt,
            webrtc: this.directAttempt,
            ltoken: this.signaling.ltoken
        });
        if (!ok) {
            this._fail(t("rtc_err_no_service"));
        }
    }

    async handleSignalingMessage(msg) {
        if (this.disposed || !msg) return;
        if (msg.sessionId && msg.sessionId !== this.sessionId) return;

        switch (msg.type) {
            case "connect_challenge": {
                if (this.directAttempt && (msg.webrtcSupported !== true || msg.relayOnly === true)) { this._fallbackToRelay(); return; }
                this.hostName = msg.hostName || this.hostName;
                this._emit("hostName", this.hostName);
                this._emit("stage", t("stage_verifying_creds"));
                try {
                    if (msg.enableEncryption !== true || msg.encryptionRequired !== true) throw new Error("Encryption is required");
                    const hostPub = base64ToBytes(msg.hostPublicKey);
                    const nonce = base64ToBytes(msg.hostChallengeNonce);
                    const codeToUse = this.sameAccount && msg.sameAccountAuthSecret
                        ? msg.sameAccountAuthSecret
                        : this.accessCode;
                    this.authTag = await computeAccessAuthTag(
                        codeToUse,
                        this.sessionToken,
                        nonce,
                        this.ecdh.publicKeyBytes,
                        hostPub
                    );
                    const aesKey = await deriveSessionAesKey(this.ecdh.privateKey, hostPub, this.sessionToken);
                    let signalingAuthTag = this.authTag;
                    try {
                        if (msg.boundAuth === true) signalingAuthTag = await bindSignalingAuthTag(aesKey, this.authTag);
                        const audioAesKey = await deriveAudioAesKey(aesKey);
                        try {
                            this.cipher = new OsmiumWireCipher(true);
                            this.audioCipher = new OsmiumWireCipher(true);
                            await this.cipher.initKeys(aesKey);
                            await this.audioCipher.initKeys(audioAesKey);
                        } finally {
                            audioAesKey.fill(0);
                        }
                    } finally {
                        aesKey.fill(0);
                    }
                    if (this.disposed) return;
                    this.signaling.send({
                        type: "connect_auth",
                        sessionId: this.sessionId,
                        targetDeviceId: this.targetDeviceId,
                        authTag: bytesToBase64(signalingAuthTag),
                        candidates: [],
                        audioCandidates: [],
                        transportCaps: relayCaps
                    });
                } catch {
                    this._fail(t("rtc_err_crypto_init"));
                }
                break;
            }
            case "connect_auth_verified": {
                if (this.directAttempt) {
                    if (msg.webrtc !== true) { this._fallbackToRelay(); return; }
                    this._armConnectTimeout(this.connectionMode === "auto" ? 6000 : 15000);
                    try { await this._startPeerConnection(msg.stunHost, msg.stunPort); }
                    catch { this._fallbackToRelay(); }
                } else this._emit("stage", t("stage_establishing_relay"));
                break;
            }
            case "webrtc_answer": {
                if (!this.pc || !msg.sdp) break;
                try {
                    await this.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
                    this.remoteDescApplied = true;
                    for (const candidate of this.pendingIce.splice(0)) await this.pc.addIceCandidate(candidate);
                } catch { this._fallbackToRelay(); }
                break;
            }
            case "webrtc_ice": {
                if (!this.directAttempt || !msg.candidate) break;
                if (this.connectionMode === "direct" && !/ typ host(?: |$)/.test(String(msg.candidate))) break;
                const candidate = { candidate: msg.candidate, sdpMid: msg.sdpMid || "0", sdpMLineIndex: Number.isInteger(msg.sdpMLineIndex) ? msg.sdpMLineIndex : 0 };
                try { if (this.pc && this.remoteDescApplied) await this.pc.addIceCandidate(candidate); else this.pendingIce.push(candidate); } catch {}
                break;
            }
            case "bridge_ready": {
                if (this.relayRequested) break;
                const caps = Array.isArray(msg.transportCaps) ? msg.transportCaps : [];
                if (!caps.includes("community-relay-v2")) {
                    this._fail(t("rtc_err_no_channel"));
                    break;
                }
                this.relayRequested = true;
                this._requestRelay("video");
                if (caps.includes("audio-sep-v2")) this._requestRelay("audio");
                break;
            }
            case "relay_queue": {
                if (msg.channel !== "video") break;
                if (!this.relayQueueWaiting) {
                    this.relayQueueWaiting = true;
                    this._armConnectTimeout(RELAY_QUEUE_TIMEOUT_MS);
                }
                this._emit("stage", t("stage_relay_queue", { position: msg.position, total: msg.total }));
                break;
            }
            case "relay_diagnosis_request": {
                if (msg.sessionId !== this.sessionId) break;
                const failure = this.relayFailures.get(msg.routeId);
                if (!failure || failure.channel !== msg.channel || performance.now() - failure.at >= 30000) break;
                this.relayFailures.delete(msg.routeId);
                this.signaling.send({
                    type: "relay_route_status", sessionId: this.sessionId, channel: msg.channel,
                    routeId: msg.routeId, status: "diagnosis", reason: failure.reason
                });
                break;
            }
            case "relay_fallback": {
                const channel = msg.channel === "audio" ? "audio" : "video";
                if (msg.unavailable) {
                    if (channel === "video") this._fail(msg.code ? this._mapRejectReason(msg.code) : t("rtc_err_no_channel"));
                    break;
                }
                this._openRelay(channel, msg);
                break;
            }
            case "relay_auth_result": {
                const route = this.relayRoutes[msg.channel];
                if (!route || route.id !== msg.routeId || !route.proofSent) break;
                if (msg.ok !== true) {
                    this._reportRelayFailure(msg.channel, route);
                    break;
                }
                route.verified = true;
                if (route.admissionToken) {
                    if (route.ws?.readyState !== HttpsChannel.OPEN) {
                        this._reportRelayFailure(msg.channel, route);
                        break;
                    }
                    route.ws.send(JSON.stringify({ type: "relay_admission", token: route.admissionToken }));
                    route.admissionToken = null;
                }
                this._relayReady(msg.channel, route);
                break;
            }
            case "relay_quota": {
                if (msg.channel === "video" && this.relayRoutes.video?.id === msg.routeId) {
                    this._setVideoQuota(msg.bitrateKbps);
                }
                break;
            }
            case "session_established": {
                this.established = true;
                this.signaling.sessionIds.add(this.sessionId);
                if (this.connectTimer) {
                    clearTimeout(this.connectTimer);
                    this.connectTimer = null;
                }
                this._emit("established", { hostName: this.hostName });
                break;
            }
            case "connect_reject": {
                if (this.directAttempt && ["2001", "FORBIDDEN", "TRANSPORT_ERROR"].includes(String(msg.code))) { this._fallbackToRelay(); return; }
                if (Number(msg.code) === 100 && msg.challenge && msg.challenge.captcha_url) {
                    this._emit("captchaRequired", msg.challenge);
                    this.close(false, false);
                    return;
                }
                this._fail(this._mapRejectReason(msg.code, msg.remainingMs || msg.cooldownMs || 0));
                break;
            }
            case "session_end": {
                if (this.directAttempt && !this.established) { this._fallbackToRelay(); return; }
                this._emit("ended", t("rtc_end_peer_disconnected"));
                this.close(false, false);
                break;
            }
            case "error": {
                this._fail(this._mapRejectReason(msg.code, 0));
                break;
            }
        }
    }

    _mapRejectReason(code, cooldownMs) {
        const s = String(code || "");
        if (s === "4023" || s === "VERSION_UNSUPPORTED" || s === "VERSION_INCOMPATIBLE") return t("rtc_err_version_incompatible");
        if (s === "INVALID_ACCESS_CODE") return t("reject_invalid_code");
        if (s === "USER_DECLINED") return t("reject_declined");
        if (s === "HOST_BUSY") return t("reject_busy");
        if (s === "REMOTE_DISABLED" || s === "4007") return t("reject_disabled");
        if (s === "DEVICE_OFFLINE" || s === "4006") return t("reject_offline");
        if (s === "SELF_CONNECT" || s === "4008") return t("reject_self");
        if (s === "ENCRYPTION_MISMATCH") return t("reject_enc_mismatch");
        if (s === "2011" || s === "BLACKLISTED_BY_HOST") return t("reject_blacklisted");
        if (s === "4005" || s === "CONNECT_COOLDOWN") {
            const sec = Math.max(1, Math.ceil((cooldownMs || 2000) / 1000));
            return t("reject_cooldown", { sec });
        }
        if (s === "2010" || s === "ACCOUNT_AUTH_REQUIRED") return t("reject_auth_expired");
        if (s === "2005" || s === "ACCOUNT_LOCKED") return t("reject_locked");
        if (s === "4001" || s === "RATE_LIMITED") return t("reject_rate_limited");
        return t("reject_default");
    }

    _armConnectTimeout(ms) {
        clearTimeout(this.connectTimer);
        this.connectTimer = setTimeout(() => this.directAttempt ? this._fallbackToRelay() : this._fail(t("rtc_err_timeout")), ms);
    }

    _fallbackToRelay() {
        if (this.disposed || !this.directAttempt) return;
        if (this.connectionMode !== "auto") { this._fail(t("rtc_err_timeout")); return; }
        this.close(true, true);
        this._emit("fallback");
    }

    async _startPeerConnection(stunHost, stunPort) {
        const pc = new RTCPeerConnection({ iceServers: directIceServers(this.connectionMode, stunHost, stunPort) });
        this.pc = pc;
        if (this.mediaTrackSupported) {
            try { pc.addTransceiver("video", { direction: "recvonly" }); } catch {}
        }
        pc.ontrack = ({ track, streams }) => this._attachStandardVideoTrack(track, streams);
        pc.onicecandidate = ({ candidate }) => {
            if (!this.disposed && candidate?.candidate && (this.connectionMode !== "direct" || / typ host(?: |$)/.test(candidate.candidate))) {
                this.signaling.send({ type: "webrtc_ice", sessionId: this.sessionId, candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex });
            }
        };
        pc.onconnectionstatechange = () => {
            if (!this.disposed && pc.connectionState === "connected") void this._updateDirectFamily();
            if (!this.disposed && (pc.connectionState === "failed" || pc.connectionState === "closed")) this._fallbackToRelay();
        };
        this.ctrlDc = pc.createDataChannel("ctrl", { ordered: true });
        this.mediaDc = pc.createDataChannel("media", { ordered: false, maxRetransmits: 1 });
        this.audioDc = pc.createDataChannel("audio", { ordered: false, maxRetransmits: 0 });
        for (const dc of [this.ctrlDc, this.mediaDc, this.audioDc]) {
            dc.binaryType = "arraybuffer";
            dc.onmessage = ({ data }) => {
                if (!this.disposed && data instanceof ArrayBuffer) {
                    if (dc === this.audioDc) this._handleIncomingAudioWire(new Uint8Array(data));
                    else this._handleIncomingWire(new Uint8Array(data));
                }
            };
        }
        this.ctrlDc.onopen = () => { if (!this.disposed) this._startMediaAuth(); };
        this.ctrlDc.onclose = () => { if (!this.disposed) this._fallbackToRelay(); };
        this.audioDc.onopen = () => { if (!this.disposed) this._sendAudioPacket(buildAudioControl(this.audioMuted)); };
        const offer = await pc.createOffer();
        if (this.disposed || this.pc !== pc) return;
        await pc.setLocalDescription(offer);
        if (this.disposed || this.pc !== pc) return;
        if (!this.signaling.send({ type: "webrtc_offer", sessionId: this.sessionId, sdp: offer.sdp })) throw new Error("signaling unavailable");
    }

    async _updateDirectFamily() {
        try {
            const report = await this.pc.getStats();
            for (const entry of report.values()) {
                if (entry.type !== "candidate-pair" || entry.state !== "succeeded" || !(entry.selected || entry.nominated)) continue;
                const local = report.get(entry.localCandidateId), remote = report.get(entry.remoteCandidateId);
                if (local?.candidateType === "relay" || remote?.candidateType === "relay") { this.directFamily = "p2p"; return; }
                const ip = remote?.address || remote?.ip || local?.address || local?.ip || "";
                this.directFamily = ip.includes(":") ? "ipv6" : /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? "ipv4" : "p2p";
                return;
            }
        } catch {}
    }

    _requestRelay(channel) {
        if (!this.signaling.send({ type: "relay_fallback", sessionId: this.sessionId, channel }) && channel === "video") {
            this._fail(t("rtc_err_no_service"));
        }
    }

    async _openRelay(channel, offer) {
        const current = this.relayRoutes[channel];
        if (current?.id === offer.routeId) return;
        const isAudio = channel === "audio";
        const path = isAudio ? offer.audioRelayPath : offer.relayPath;
        const token = isAudio ? offer.audioRelayToken : offer.relayToken;
        if (!/^[a-f0-9-]{36}$/.test(offer.routeId || "") || !/^[a-f0-9]{64}$/.test(token || "")) return;
        const route = { id: offer.routeId, ws: null, verified: false, peerReady: false, ready: false, proofSent: false,
            lastSequence: 0n, lowestSequence: null, highestSequence: 0n, received: 0, lastLossReport: performance.now() };
        this.relayRoutes[channel] = route;
        if (current) {
            clearTimeout(current.timer);
            current.ws?.close();
        }
        if (!isAudio) {
            this._setVideoQuota(offer.bitrateKbps);
            this.relayQueueWaiting = false;
            this._armConnectTimeout(SESSION_CONNECT_TIMEOUT_MS);
            this._emit("stage", t("stage_establishing_relay"));
        }
        try {
            const url = new URL(path);
            if (!["https:", "wss:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
                url.pathname !== (isAudio ? "/relay-audio" : "/relay")) throw new Error("Invalid relay endpoint");
            url.searchParams.set("sessionId", this.sessionId);
            url.searchParams.set("role", "client");
            url.searchParams.set("routeId", route.id);
            let headers;
            if (offer.browserProof === true) {
                const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
                if (this.disposed || this.relayRoutes[channel] !== route || route.failed) return;
                route.admissionToken = token;
                headers = { "X-Osmium-Proof": bytesToHex(digest).toLowerCase() };
            } else if (url.protocol === "wss:" && offer.legacyBrowserAuth === true) {
                headers = { socketTicket: token };
            } else {
                throw new Error("Missing browser admission proof");
            }
            const ws = new HttpsChannel(url, headers);
            route.ws = ws;
            route.timer = setTimeout(() => this._reportRelayFailure(channel, route,
                ws.readyState === HttpsChannel.CONNECTING ? "relay_unreachable" : "unknown"), RELAY_CONNECT_TIMEOUT_MS);
            ws.onclose = event => this._reportRelayFailure(channel, route,
                event.wasClean ? "transport_closed" : "relay_unreachable");
            ws.onmessage = ({ data }) => {
                if (this.disposed || this.relayRoutes[channel] !== route || route.failed) return;
                if (typeof data === "string") {
                    this._handleRelayControl(channel, route, data);
                } else if (route.ready && data instanceof ArrayBuffer) {
                    this._handleRelayBatch(channel, data, route);
                }
            };
        } catch {
            this._reportRelayFailure(channel, route);
        }
    }

    _handleRelayControl(channel, route, data) {
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (msg?.routeId !== route.id) return;
        if (msg.type === "relay_auth_challenge" && !route.proofSent && /^[a-f0-9]{64}$/.test(msg.proof || "")) {
            route.proofSent = this.signaling.send({
                type: "relay_auth_verify", sessionId: this.sessionId, channel, routeId: route.id, proof: msg.proof
            });
            if (!route.proofSent) this._reportRelayFailure(channel, route);
        } else if (msg.type === "relay_peer_ready" && msg.sessionId === this.sessionId && msg.channel === channel) {
            route.peerReady = true;
            this._relayReady(channel, route);
        }
    }

    _relayReady(channel, route) {
        if (!route.verified || !route.peerReady || route.admissionToken || route.ready || route.failed) return;
        route.ready = true;
        clearTimeout(route.timer);
        this.signaling.send({
            type: "relay_route_status", sessionId: this.sessionId, channel, routeId: route.id, status: "ready"
        });
        if (channel === "audio") {
            this.audioJitterMap.clear();
            this.audioHasExpectedSeq = false;
            this.audioHasLastArrival = false;
            this._resetAudioPlayout();
            this._sendAudioPacket(buildAudioControl(this.audioMuted));
        } else if (this.authAccepted) {
            clearTimeout(this.connectTimer);
            this._updateRemoteVideoParams();
            this.waitingKeyframe = true;
            this._sendAppPacket(buildVideoIdrRequest());
        } else {
            this._startMediaAuth();
        }
    }

    _reportRelayFailure(channel, route, reason = "unknown") {
        if (this.disposed || this.relayRoutes[channel] !== route || route.failed) return;
        const now = performance.now();
        for (const [id, failure] of this.relayFailures) {
            if (now - failure.at >= 30000) this.relayFailures.delete(id);
        }
        if (this.relayFailures.size < 64) this.relayFailures.set(route.id, { channel, reason, at: now });
        route.failed = true;
        route.ready = false;
        clearTimeout(route.timer);
        route.ws?.close();
        if (channel === "video") {
            clearInterval(this.authTimer);
            this._armConnectTimeout(SESSION_CONNECT_TIMEOUT_MS);
        }
        const sent = this.signaling.send({
            type: "relay_route_status", sessionId: this.sessionId, channel, routeId: route.id, status: "failed"
        });
        if (!sent && channel === "video") this._fail(t("rtc_err_relay_closed"));
    }

    _handleRelayBatch(channel, data, route) {
        const batch = new Uint8Array(data);
        const view = new DataView(data);
        let offset = 0;
        while (offset + 2 <= batch.length) {
            const length = view.getUint16(offset, true);
            offset += 2;
            if (length < 8 || length > 32768 || offset + length > batch.length) return;
            const wire = batch.subarray(offset, offset + length);
            if (channel === "audio") this._handleIncomingAudioWire(wire);
            else this._handleIncomingWire(wire, route);
            offset += length;
        }
    }

    _setVideoQuota(kbps) {
        if (!Number.isFinite(kbps) || kbps < 1) return;
        const previous = this._videoBitrateKbps();
        this.videoQuotaKbps = Math.min(VIDEO_BITRATE_MAX_KBPS, Math.floor(kbps));
        if (this.authAccepted && this._videoBitrateKbps() !== previous) this._updateRemoteVideoParams();
    }

    _videoBitrateKbps() {
        return Math.max(1, Math.min(Number(this.settings.bitrateKbps) || VIDEO_BITRATE_MAX_KBPS, this.videoQuotaKbps));
    }

    _startMediaAuth() {
        if (this.disposed || this.authAccepted) return;
        this._emit("stage", t("stage_verifying_key"));
        this.auxClipboard = new OsmiumAuxClipboard(
            (auxPayload) => this._sendAppPacket(buildAuxPacket(auxPayload)),
            (text) => { this.lastClipboardText = text; this._emit("clipboardText", text); }
        );
        const { width, height } = this._getDesiredResolution();
        const fps = this._getDesiredFps();
        const bitrateKbps = this._videoBitrateKbps();
        const codecPref = this._resolveCodecPreference();
        const packet = buildAuthRequest(this.authTag, width, height, fps, bitrateKbps, codecPref, 0);
        clearInterval(this.authTimer);
        this.authTimer = setInterval(() => this._sendAppPacket(packet), 500);
        this._sendAppPacket(packet);
    }

    _getDesiredResolution() {
        if (this.videoFallback) return this.videoFallback;
        return VIDEO_RESOLUTIONS[normalizeVideoResolution(this.settings.resolution)];
    }

    _getDesiredFps() {
        const fps = resolveVideoFps(this.settings.fps, this.caps.allowHighFps);
        return this.videoFallback ? Math.min(fps, this.videoFallback.fps) : fps;
    }

    _fallbackVideoMode(width, height) {
        const longEdge = Math.max(width, height);
        const shortEdge = Math.min(width, height);
        const mode = longEdge > 3840 || shortEdge > 2160
            ? { ...VIDEO_RESOLUTIONS["4K"], fps: 120 }
            : { ...VIDEO_RESOLUTIONS["1080p"], fps: 60 };
        if (longEdge <= 1920 && shortEdge <= 1080 && this._getDesiredFps() <= 60) return false;
        if (this.videoFallback && this.videoFallback.width <= mode.width &&
            this.videoFallback.fps <= mode.fps) return true;
        const desired = this._getDesiredResolution();
        if (desired.width > 0) mode.width = Math.min(mode.width, desired.width);
        if (desired.height > 0) mode.height = Math.min(mode.height, desired.height);
        this.videoFallback = mode;
        this._updateRemoteVideoParams();
        return true;
    }

    _resolveCodecPreference() {
        const pref = Number(this.settings.codec || 1);
        const supportedIds = new Set(this.caps.supportedCodecs.map((c) => c.id));
        if (this.directAttempt && this.mediaTrackSupported && supportedIds.has(VIDEO_CODEC.H264)) return VIDEO_CODEC.H264;
        if (supportedIds.has(pref)) return pref;
        if (supportedIds.has(VIDEO_CODEC.H264)) return VIDEO_CODEC.H264;
        return this.caps.supportedCodecs[0]?.id || VIDEO_CODEC.H264;
    }

    _sendAppPacket(plainBytes, reliable = true) {
        if (this.directAttempt) {
            const channel = !reliable && this.mediaDc?.readyState === "open" ? this.mediaDc : this.ctrlDc;
            return this._sendDirectPacket(channel, this.cipher, plainBytes);
        }
        return this._sendRelayPacket("video", this.cipher, plainBytes);
    }

    _sendAudioPacket(plainBytes) {
        if (this.directAttempt) return this._sendDirectPacket(this.audioDc, this.audioCipher, plainBytes);
        return this._sendRelayPacket("audio", this.audioCipher, plainBytes);
    }

    async _sendDirectPacket(channel, cipher, plainBytes) {
        if (this.disposed || !cipher || !channel || channel.readyState !== "open") return false;
        try {
            const wire = await cipher.encodePacket(plainBytes);
            if (this.disposed || channel.readyState !== "open") return false;
            channel.send(wire);
            return true;
        } catch { return false; }
    }

    async _sendRelayPacket(channel, cipher, plainBytes) {
        const route = this.relayRoutes[channel];
        if (this.disposed || !cipher || !route?.ready || route.ws.readyState !== HttpsChannel.OPEN) return false;
        try {
            const wire = await cipher.encodePacket(plainBytes);
            if (this.disposed || this.relayRoutes[channel] !== route || !route.ready || route.ws.readyState !== HttpsChannel.OPEN) return false;
            const framed = new Uint8Array(2 + wire.byteLength);
            new DataView(framed.buffer).setUint16(0, wire.byteLength, true);
            framed.set(wire, 2);
            route.ws.send(framed);
            return true;
        } catch {
            return false;
        }
    }

    async _handleIncomingAudioWire(wireBytes) {
        if (!this.audioCipher || this.disposed) return;
        const plain = await this.audioCipher.decodePacket(wireBytes);
        if (!plain || plain.length < 4) return;
        const pktType = plain[0];
        if (pktType === APP_PKT.AUDIO_FRAME) {
            this._enqueueAudioFrame(plain);
            return;
        }
        if (pktType === APP_PKT.AUDIO_PONG) {
            const p = parseAudioPong(plain);
            if (p && p.clientTimeUs > 0 && p.hostTimeUs > 0) {
                const nowUs = Math.floor(performance.now() * 1000);
                this._recordClockOffset(p.clientTimeUs, p.hostTimeUs, nowUs);
            }
        }
    }

    async _handleIncomingWire(wireBytes, route) {
        if (!this.cipher || this.disposed) return;
        this.rxBytesWindow += wireBytes.byteLength;
        const decoded = Promise.resolve(this.cipher.decodePacket(wireBytes)).catch(() => null);
        if (!this.directAttempt && this.relayRoutes.video !== route) return;
        if (route) {
            if (wireBytes.byteLength < 12) return;
            const header = new DataView(wireBytes.buffer, wireBytes.byteOffset, wireBytes.byteLength);
            const sequence = (BigInt(header.getUint16(6, true)) << 32n) | BigInt(header.getUint32(8, true));
            if (sequence > route.lastSequence) {
                if (route.lowestSequence === null || sequence < route.lowestSequence) route.lowestSequence = sequence;
                if (sequence > route.highestSequence) route.highestSequence = sequence;
                route.received++;
            }
        }
        if (this.directAttempt) {
            this._processIncomingPlain(await decoded, null);
            return;
        }
        const ordered = this.relayReceiveTail.then(async () => {
            const plain = await decoded;
            if (!this.disposed && this.relayRoutes.video === route) this._processIncomingPlain(plain, route);
        });
        this.relayReceiveTail = ordered.catch(() => {});
        await ordered;
    }

    _processIncomingPlain(plain, route = null) {
        if (this.disposed || !plain || plain.length < 4) return;
        const pktType = plain[0];

        if (pktType === APP_PKT.HOST_CURSOR_SHAPE) {
            const cursor = cursorCssForShapePacket(plain);
            if (cursor !== null) {
                this.remoteCursorCss = cursor;
                if (!this.mouseRelative) this.canvas.style.cursor = cursor;
            }
            return;
        }
        if (pktType === APP_PKT.VIDEO_CHUNK) {
            this._handleVideoChunk(plain);
            return;
        }
        if (pktType === APP_PKT.PONG) {
            const p = parsePong(plain);
            if (p && p.timestampUs > 0) {
                const nowUs = Math.floor(performance.now() * 1000);
                const rtt = (nowUs - p.timestampUs) / 1000;
                if (rtt >= 0 && rtt < 10000) {
                    this.rttMs = Math.max(1, Math.round(rtt));
                    if (route) route.rttSample = this.rttMs;
                }
                if (p.hostTimeUs > 0) {
                    this._recordClockOffset(p.timestampUs, p.hostTimeUs, nowUs);
                }
            }
            return;
        }
        if (pktType === APP_PKT.AUTH_RESPONSE) {
            if (this.authAccepted) return;
            const resp = parseAuthResponse(plain);
            if (!resp) return;
            if (!resp.accepted) {
                this._fail(resp.message || t("rtc_err_auth_denied"));
                return;
            }
            this.authAccepted = true;
            clearInterval(this.authTimer);
            this.signaling.send({ type: "session_confirm", sessionId: this.sessionId });
            this._startLoopsAndInput();
            if (this.auxClipboard && this.settings.clipboardEnabled && !this.viewOnly) {
                this.auxClipboard.sendFeatureConfig(true);
                this._startClipboardEvents();
            }
            return;
        }
        if (pktType === APP_PKT.HOST_STATUS_JSON) {
            const status = parseHostStatusJson(plain, this.hostStatus);
            if (status) {
                this.hostStatus = status;
                this._emit("hostStatus", status);
            }
            return;
        }
        if (pktType === APP_PKT.AUX_DATA) {
            if (this.auxClipboard && plain.length > 4) {
                this.auxClipboard.handleIncoming(plain.subarray(4));
            }
            return;
        }
        if (pktType === APP_PKT.DISCONNECT) {
            this._emit("ended", t("rtc_end_peer_ended"));
            this.close(false, false);
        }
    }

    _handleVideoChunk(plain) {
        const chunk = parseVideoChunk(plain);
        if (!chunk || chunk.totalChunks === 0 || chunk.chunkIndex >= chunk.totalChunks) return;
        if (this.standardVideoTrack && this.video) {
            this.standardVideoTrack = false;
            this.video.pause();
            this.video.classList.add("hidden");
            this.canvas.classList.remove("input-overlay");
        }
        if (this.directAttempt) this.directVideoChunksReceived++;
        if (chunk.frameId <= this.lastCompletedFrameId && this.lastCompletedFrameId - chunk.frameId < 10000) {
            if (this.directAttempt && this.directExpiredFrameIds.delete(chunk.frameId)) this.directLateFrames++;
            return;
        }
        if (this.directAttempt) { this._handleDirectVideoChunk(chunk); return; }

        let entry = this.frameBuffers.get(chunk.frameId);
        if (!entry) {
            if (this.frameBuffers.size > 16) {
                const keys = Array.from(this.frameBuffers.keys()).sort((a, b) => a - b);
                while (keys.length > 8) {
                    this.frameBuffers.delete(keys.shift());
                }
            }
            entry = {
                frameId: chunk.frameId,
                totalChunks: chunk.totalChunks,
                codecId: chunk.codecId,
                isKeyFrame: chunk.isKeyFrame,
                width: chunk.width,
                height: chunk.height,
                captureTimeUs: chunk.captureTimeUs,
                parts: new Array(chunk.totalChunks),
                receivedCount: 0,
                totalBytes: 0
            };
            this.frameBuffers.set(chunk.frameId, entry);
        }

        if (!entry.parts[chunk.chunkIndex]) {
            entry.parts[chunk.chunkIndex] = new Uint8Array(chunk.payload);
            entry.receivedCount++;
            entry.totalBytes += chunk.payload.byteLength;
        }

        if (entry.receivedCount === entry.totalChunks) {
            const full = new Uint8Array(entry.totalBytes);
            let offset = 0;
            for (let i = 0; i < entry.totalChunks; i++) {
                full.set(entry.parts[i], offset);
                offset += entry.parts[i].byteLength;
            }
            this.frameBuffers.delete(chunk.frameId);
            for (const oldId of Array.from(this.frameBuffers.keys())) {
                if (oldId < chunk.frameId) this.frameBuffers.delete(oldId);
            }
            this.lastCompletedFrameId = chunk.frameId;
            this._decodeVideoFrame(entry, full);
        }
    }

    _handleDirectVideoChunk(chunk) {
        let entry = this.frameBuffers.get(chunk.frameId);
        if (!entry) {
            entry = { ...chunk, parts: new Array(chunk.totalChunks), receivedCount: 0, totalBytes: 0 };
            this.frameBuffers.set(chunk.frameId, entry);
            this.diagPeakFrames = Math.max(this.diagPeakFrames, this.frameBuffers.size);
        }
        if (entry.totalChunks !== chunk.totalChunks || chunk.chunkIndex >= entry.totalChunks) return;
        if (!entry.parts[chunk.chunkIndex]) {
            entry.parts[chunk.chunkIndex] = new Uint8Array(chunk.payload);
            entry.receivedCount++;
            entry.totalBytes += chunk.payload.byteLength;
        }
        this._drainDirectVideoFrames(this.frameBuffers.size > DIRECT_MAX_BUFFERED_FRAMES);
    }

    _drainDirectVideoFrames(expired = false) {
        if (this.disposed) return;
        while (this.frameBuffers.size && !this.disposed) {
            const entries = [...this.frameBuffers.values()].sort((a, b) => a.frameId - b.frameId);
            const first = entries[0];
            const complete = first.receivedCount === first.totalChunks;
            const gap = this.lastCompletedFrameId && first.frameId > this.lastCompletedFrameId + 1 && first.frameId - this.lastCompletedFrameId < 10000;
            if (!complete || gap) {
                if (!expired) {
                    const wait = Math.max(DIRECT_REORDER_MIN_MS, Math.min(DIRECT_REORDER_MAX_MS, Math.round((this.rttMs || 0) * 2.5)));
                    if (!this.directReorderTimer) this.directReorderTimer = setTimeout(() => { this.directReorderTimer = null; this._drainDirectVideoFrames(true); }, wait);
                    return;
                }
                const next = entries.find(entry => entry.receivedCount === entry.totalChunks);
                const expiredFrames = entries.filter(entry => (!next || entry.frameId < next.frameId) && entry.receivedCount < entry.totalChunks);
                this.directIncompleteFrames += expiredFrames.length;
                for (const entry of expiredFrames) { this.diagMissingChunks += entry.totalChunks - entry.receivedCount; if (entry.isKeyFrame) this.diagIncompleteKeyframes++; }
                for (const entry of expiredFrames) this.directExpiredFrameIds.add(entry.frameId);
                if (next && this.lastCompletedFrameId && next.frameId > this.lastCompletedFrameId + 1 && next.frameId - this.lastCompletedFrameId < 10000) {
                    const observed = new Set(expiredFrames.map(entry => entry.frameId));
                    for (let id = Math.max(this.lastCompletedFrameId + 1, next.frameId - 32); id < next.frameId; id++) {
                        if (!observed.has(id)) { this.directMissingFrames++; this.directExpiredFrameIds.add(id); }
                    }
                }
                while (this.directExpiredFrameIds.size > 128) this.directExpiredFrameIds.delete(this.directExpiredFrameIds.values().next().value);
                for (const entry of entries) if (!next || entry.frameId < next.frameId) this.frameBuffers.delete(entry.frameId);
                this._markDirectFrameLoss(!next?.isKeyFrame);
                if (this.disposed) return;
                if (!next) break;
                const full = new Uint8Array(next.totalBytes);
                let offset = 0;
                for (const part of next.parts) { full.set(part, offset); offset += part.byteLength; }
                this.frameBuffers.delete(next.frameId);
                this.lastCompletedFrameId = next.frameId;
                this._recordCompleteVideoFrame(next);
                this._decodeVideoFrame(next, full);
                expired = false;
                continue;
            }
            const full = new Uint8Array(first.totalBytes);
            let offset = 0;
            for (const part of first.parts) { full.set(part, offset); offset += part.byteLength; }
            this.frameBuffers.delete(first.frameId);
            this.lastCompletedFrameId = first.frameId;
            this._recordCompleteVideoFrame(first);
            this._decodeVideoFrame(first, full);
        }
        if (!this.frameBuffers.size && this.directReorderTimer) { clearTimeout(this.directReorderTimer); this.directReorderTimer = null; }
    }

    _recordCompleteVideoFrame(frame) {
        const now = performance.now();
        if (this.lastCompleteFrameAtMs > 0) this.maxFrameArrivalGapMs = Math.max(this.maxFrameArrivalGapMs, now - this.lastCompleteFrameAtMs);
        this.lastCompleteFrameAtMs = now;
        this.videoCompleteFrames++;
        if (frame.isKeyFrame) this.videoKeyFrames++;
        this.videoPayloadBytes += frame.totalBytes;
        this.maxVideoFrameBytes = Math.max(this.maxVideoFrameBytes, frame.totalBytes);
    }

    _markDirectFrameLoss(needsKeyframe) {
        if (!this.directAttempt || this.disposed) return;
        this.directFrameLossEvents++;
        const now = performance.now();
        this.directFrameLossTimes = this.directFrameLossTimes.filter(time => now - time < 30000);
        this.directFrameLossTimes.push(now);
        if (this.directFrameLossTimes.length >= 12) {
            this._fallbackToRelay();
            return;
        }
        if (needsKeyframe) {
            this.diagLossKeyRequests++;
            this.waitingKeyframe = true;
            if (!this.directLastIdrRequestAt || now - this.directLastIdrRequestAt >= 500) {
                this.directLastIdrRequestAt = now;
                this.requestKeyframe();
            } else this._scheduleIdrRequest();
        }
    }

    _ensureVideoDecoder(codecId, width, height) {
        if (this.videoDecoder && this.videoDecoder.state === "configured" && this.activeCodecId === codecId &&
            this.activeDecoderWidth === width && this.activeDecoderHeight === height) {
            return true;
        }
        if (this.videoDecoder) {
            try { this.videoDecoder.close(); } catch {}
            this.videoDecoder = null;
        }
        let config;
        const above4K = Math.max(width, height) > 3840 || Math.min(width, height) > 2160;
        if (codecId === VIDEO_CODEC.HEVC) {
            config = { codec: above4K ? "hvc1.1.6.L186.90" : "hvc1.1.6.L120.90", hevc: { format: "annexb" }, hardwareAcceleration: "prefer-hardware", optimizeForLatency: true };
        } else if (codecId === VIDEO_CODEC.AV1) {
            config = { codec: above4K ? "av01.0.18M.08" : "av01.0.08M.08", hardwareAcceleration: "prefer-hardware", optimizeForLatency: true };
        } else {
            config = { codec: above4K ? "avc1.64003E" : "avc1.640032", avc: { format: "annexb" }, hardwareAcceleration: "prefer-hardware", optimizeForLatency: true };
        }
        if (width > 0 && height > 0) {
            config.codedWidth = width;
            config.codedHeight = height;
        }
        try {
            this.videoDecoder = new VideoDecoder({
                output: (frame) => {
                    try {
                        if (!this.disposed && this.ctx2d) {
                            const w = frame.displayWidth || frame.codedWidth;
                            const h = frame.displayHeight || frame.codedHeight;
                            if (w > 0 && h > 0 && (this.canvas.width !== w || this.canvas.height !== h)) {
                                this.canvas.width = w;
                                this.canvas.height = h;
                                this.videoWidth = w;
                                this.videoHeight = h;
                            }
                            this.ctx2d.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
                            this.decodedFramesWindow++;
                            if (frame.timestamp > 0) {
                                this._notifyVideoFrameRendered(frame.timestamp, Math.floor(performance.now() * 1000));
                            }
                        }
                    } finally {
                        frame.close();
                    }
                },
                error: () => {
                    this.waitingKeyframe = true;
                    this.activeCodecId = 0;
                    if (!this._fallbackVideoMode(width, height)) this.requestKeyframe();
                }
            });
            this.videoDecoder.configure(config);
            this.activeCodecId = codecId;
            this.activeDecoderWidth = width;
            this.activeDecoderHeight = height;
            this.waitingKeyframe = true;
            return true;
        } catch {
            return false;
        }
    }

    _decodeVideoFrame(meta, data) {
        if (this.videoFallback &&
            (Math.max(meta.width, meta.height) > this.videoFallback.width ||
             Math.min(meta.width, meta.height) > this.videoFallback.height)) return;
        if (!this._ensureVideoDecoder(meta.codecId, meta.width, meta.height)) {
            this._fallbackVideoMode(meta.width, meta.height);
            return;
        }
        if (this.waitingKeyframe) {
            if (!meta.isKeyFrame) {
                this._scheduleIdrRequest();
                return;
            }
            this.waitingKeyframe = false;
        }
        if (this.videoDecoder.decodeQueueSize > 6 && !meta.isKeyFrame) {
            this.waitingKeyframe = true;
            this.requestKeyframe();
            return;
        }
        try {
            const chunk = new EncodedVideoChunk({
                type: meta.isKeyFrame ? "key" : "delta",
                timestamp: meta.captureTimeUs > 0 ? meta.captureTimeUs : 0,
                data
            });
            this.videoDecoder.decode(chunk);
        } catch {
            this.waitingKeyframe = true;
            this.requestKeyframe();
        }
    }

    _scheduleIdrRequest() {
        if (this.idrTimer) return;
        this.idrTimer = setTimeout(() => {
            this.idrTimer = null;
            if (!this.disposed && this.waitingKeyframe) {
                this.requestKeyframe();
            }
        }, 400);
    }

    requestKeyframe() {
        this._sendAppPacket(buildVideoIdrRequest());
    }

    _recordClockOffset(clientSentUs, hostTimeUs, clientRecvUs) {
        const rttUs = clientRecvUs - clientSentUs;
        if (rttUs < 0 || rttUs > 2000000 || hostTimeUs <= 0) return;
        const sampleOffsetUs = clientRecvUs - (hostTimeUs + rttUs * 0.5);
        if (!this.hasClockOffset) {
            this.clockOffsetUs = sampleOffsetUs;
            this.bestClockRttUs = rttUs;
            this.lastBestRttResetUs = clientRecvUs;
            this.hasClockOffset = true;
            return;
        }
        if (clientRecvUs - this.lastBestRttResetUs > 15000000) {
            this.bestClockRttUs = rttUs;
            this.lastBestRttResetUs = clientRecvUs;
        }
        if (rttUs < this.bestClockRttUs) {
            this.bestClockRttUs = rttUs;
        }
        const diff = sampleOffsetUs - this.clockOffsetUs;
        if (Math.abs(diff) > 500000) {
            this.clockOffsetUs = sampleOffsetUs;
            return;
        }
        const alpha = (rttUs <= this.bestClockRttUs + 3000) ? 0.25 : 0.04;
        this.clockOffsetUs += diff * alpha;
    }

    _notifyVideoFrameRendered(videoCaptureTimeUs, localRenderUs) {
        if (videoCaptureTimeUs <= 0) return;
        const sampleOffset = localRenderUs - videoCaptureTimeUs;
        if (!this.hasVideoOffset || Math.abs(sampleOffset - this.videoPresentOffsetUs) > 500000) {
            this.videoPresentOffsetUs = sampleOffset;
            this.hasVideoOffset = true;
        } else {
            const diff = sampleOffset - this.videoPresentOffsetUs;
            this.videoPresentOffsetUs += diff / (diff < -20000 ? 4 : 12);
        }
        this.lastVideoRenderUs = localRenderUs;
    }

    _computeAudioTargetBufferUs() {
        return Math.min(90000, Math.max(24000, this.audioJitterUs * 3 + 20000, this.audioPeakLateUs * 0.75 + 22000));
    }

    _expiredAudio(captureTimeUs, nowUs) {
        const latenessUs = nowUs - captureTimeUs - this.videoPresentOffsetUs;
        return captureTimeUs > 0 && this.hasVideoOffset && nowUs - this.lastVideoRenderUs < 500000 &&
            latenessUs > Math.max(95000, this._computeAudioTargetBufferUs() + 38000);
    }

    _resetAudioPlayout() {
        this.audioNeedFadeIn = true;
        this.audioLastOutputEndUs = 0;
        this.audioWorkletBufferedFrames = 0;
        this.audioPlaybackRate = 1.0;
        this.audioWorklet?.port.postMessage({ type: "reset" });
        if (this.audioDecoder?.state === "configured") {
            this.audioDecoder.reset();
            this.audioDecoder.configure(OPUS_CONFIG);
        }
    }

    _updateAvSyncRate(audioCaptureTimeUs) {
        if (!this.audioWorklet || audioCaptureTimeUs <= 0) return;
        const nowUs = Math.floor(performance.now() * 1000);
        const workletBufUs = (this.audioWorkletBufferedFrames / 48000) * 1e6;
        const rawDacSec = (this.audioCtx ? ((this.audioCtx.outputLatency || 0) + (this.audioCtx.baseLatency || 0.01)) : 0.015);
        const dacLatencyUs = Math.max(0, Math.min(250000, rawDacSec * 1e6));

        const audioPresentOffsetUs = (nowUs + workletBufUs + dacLatencyUs) - audioCaptureTimeUs;
        let targetOffsetUs = 0;
        let hasTarget = false;
        if (this.hasVideoOffset && (nowUs - this.lastVideoRenderUs) < 2000000) {
            targetOffsetUs = this.videoPresentOffsetUs;
            hasTarget = true;
        } else if (this.hasClockOffset) {
            targetOffsetUs = this.clockOffsetUs + this._computeAudioTargetBufferUs() + dacLatencyUs;
            hasTarget = true;
        }
        const avDriftUs = hasTarget ? audioPresentOffsetUs - targetOffsetUs : 0;
        const targetUs = this._computeAudioTargetBufferUs();
        if (workletBufUs > targetUs + 60000 || (workletBufUs > 20000 &&
            !this._expiredAudio(audioCaptureTimeUs, nowUs) && this._expiredAudio(audioCaptureTimeUs, nowUs + workletBufUs))) {
            const targetFrames = Math.max(1440, Math.min(4800, Math.round((this._computeAudioTargetBufferUs() / 1e6) * 48000)));
            this.audioWorklet.port.postMessage({ type: "trim", targetFrames });
            this.audioWorkletBufferedFrames = targetFrames;
            this.audioPlaybackRate = 1.0;
            this.audioWorklet.port.postMessage({ type: "rate", rate: 1.0 });
            return;
        }

        let desiredRate = 1.0;
        if (Math.abs(avDriftUs) > 8000) {
            desiredRate = 1.0 + (avDriftUs / 1000.0) * 0.00025;
            desiredRate = Math.max(0.985, Math.min(1.015, desiredRate));
        }

        const reserveUs = Math.max(20000, targetUs - 12000);
        if (workletBufUs < reserveUs) desiredRate = Math.max(0.982, 1 - (reserveUs - workletBufUs) / 1600000);
        else if (desiredRate > 1.0) desiredRate = Math.min(desiredRate, 1 + (workletBufUs - reserveUs) / 1800000);
        else if (workletBufUs > targetUs + 22000) desiredRate = Math.min(1.018, 1 + (workletBufUs - targetUs) / 3000000);

        this.audioPlaybackRate += (desiredRate - this.audioPlaybackRate) * 0.15;
        if (Math.abs(this.audioPlaybackRate - 1.0) < 0.0004) {
            this.audioPlaybackRate = 1.0;
        }
        this.audioWorklet.port.postMessage({ type: "rate", rate: this.audioPlaybackRate });
    }

    async _ensureAudioPipeline() {
        if (this.disposed || !this.caps.canAudioDecode || this.audioMuted || this.audioDecoder || this.audioPipelineStarting) return;
        this.audioPipelineStarting = true;
        try {
            const context = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
            this.audioCtx = context;
            await context.audioWorklet.addModule(WORKLET_SCRIPT_URL);
            if (this.disposed || this.audioMuted) {
                if (context.state !== "closed") await context.close();
                return;
            }
            this.audioWorklet = new AudioWorkletNode(this.audioCtx, "osmium-pcm-player", {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [2]
            });
            this.audioWorklet.port.onmessage = (ev) => {
                if (ev.data && ev.data.type === "stats") {
                    this.audioWorkletBufferedFrames = Number(ev.data.bufferedFrames) || 0;
                }
            };
            this.audioGain = this.audioCtx.createGain();
            this.audioGain.gain.value = this.audioVolume;
            this.audioWorklet.connect(this.audioGain);
            this.audioGain.connect(this.audioCtx.destination);
            this.audioDecoder = new AudioDecoder({
                output: (audioData) => {
                    try {
                        if (!this.audioWorklet || this.audioMuted ||
                            this._expiredAudio(audioData.timestamp, performance.now() * 1000)) return;
                        const frames = audioData.numberOfFrames;
                        const left = new Float32Array(frames);
                        const right = new Float32Array(frames);
                        const fmt = audioData.format || "";
                        if (fmt.includes("planar")) {
                            audioData.copyTo(left, { planeIndex: 0, format: "f32-planar" });
                            if (audioData.numberOfChannels > 1) {
                                audioData.copyTo(right, { planeIndex: 1, format: "f32-planar" });
                            } else {
                                right.set(left);
                            }
                        } else {
                            const interleaved = new Float32Array(frames * Math.max(1, audioData.numberOfChannels));
                            audioData.copyTo(interleaved, { planeIndex: 0, format: "f32" });
                            if (audioData.numberOfChannels > 1) {
                                for (let i = 0; i < frames; i++) {
                                    left[i] = interleaved[i * 2];
                                    right[i] = interleaved[i * 2 + 1];
                                }
                            } else {
                                left.set(interleaved);
                                right.set(interleaved);
                            }
                        }
                        if (audioData.timestamp > 0) {
                            this._updateAvSyncRate(audioData.timestamp);
                        }
                        const gapUs = this.audioLastOutputEndUs && audioData.timestamp > 0
                            ? audioData.timestamp - this.audioLastOutputEndUs : 0;
                        const gapFrames = gapUs >= 10000 && gapUs <= 45000 ? Math.round(gapUs * 0.048) : 0;
                        this.audioLastOutputEndUs = audioData.timestamp > 0 ? audioData.timestamp + frames / 0.048 : 0;
                        const fadeIn = this.audioNeedFadeIn && !gapFrames;
                        this.audioNeedFadeIn = false;
                        this.audioWorkletBufferedFrames = Math.min(32768, this.audioWorkletBufferedFrames + frames);
                        const targetFrames = Math.round(this._computeAudioTargetBufferUs() * 0.048);
                        this.audioWorklet.port.postMessage({ type: "pcm", left, right, fadeIn, gapFrames, targetFrames }, [left.buffer, right.buffer]);
                    } catch {} finally {
                        audioData.close();
                    }
                },
                error: () => {}
            });
            this.audioDecoder.configure(OPUS_CONFIG);
        } catch {
            try { this.audioDecoder?.close(); } catch {}
            this.audioDecoder = null;
            this.audioWorklet?.disconnect();
            this.audioWorklet = null;
            this.audioGain?.disconnect();
            this.audioGain = null;
            this.audioCtx?.close().catch(() => {});
        } finally {
            this.audioPipelineStarting = false;
        }
    }

    _enqueueAudioFrame(plain) {
        if (!this.caps.canAudioDecode || this.audioMuted) return;
        const frame = parseAudioFrame(plain);
        if (!frame || !frame.payload || frame.payload.byteLength === 0) return;
        const nowUs = Math.floor(performance.now() * 1000);
        const isStreamStart = (frame.flags & AUDIO_FLAG.STREAM_START) !== 0;
        const diff = (frame.sequence - this.audioExpectedSeq) | 0;
        if (this.audioHasExpectedSeq && diff < 0 && (!isStreamStart || frame.captureTimeUs <= this.audioLastCaptureUs)) return;
        if (this.audioJitterMap.has(frame.sequence)) return;
        if (this._expiredAudio(frame.captureTimeUs, nowUs)) return;

        if (!this.audioDecoder) {
            this._ensureAudioPipeline();
        }
        if (this.audioCtx && this.audioCtx.state === "suspended") {
            this.audioCtx.resume().catch(() => {});
        }

        if (!isStreamStart && this.audioHasLastArrival && frame.captureTimeUs > this.audioLastCaptureUs) {
            const dArrival = nowUs - this.audioLastArrivalUs;
            const dCapture = frame.captureTimeUs - this.audioLastCaptureUs;
            if (dCapture < 250000) {
                const lateUs = dArrival - dCapture;
                this.audioJitterUs += (Math.min(150000, Math.abs(lateUs)) - this.audioJitterUs) / 16;
                this.audioPeakLateUs = Math.max(this.audioPeakLateUs * 0.985, Math.min(90000, lateUs * 0.7));
            }
        }
        if (!this.audioHasLastArrival || frame.captureTimeUs > this.audioLastCaptureUs) {
            this.audioHasLastArrival = true;
            this.audioLastArrivalUs = nowUs;
            this.audioLastCaptureUs = frame.captureTimeUs;
        }

        if (isStreamStart || !this.audioHasExpectedSeq || diff > 8) {
            if (isStreamStart || (this.audioHasExpectedSeq && diff > 8)) this._resetAudioPlayout();
            this.audioJitterMap.clear();
            this.audioExpectedSeq = frame.sequence;
            this.audioHasExpectedSeq = true;
            this.audioPriming = true;
            this.audioFirstArrivalUs = nowUs;
            this.audioNeedFadeIn = true;
        }

        if (!this.audioJitterMap.has(frame.sequence)) {
            this.audioJitterMap.set(frame.sequence, {
                sequence: frame.sequence,
                captureTimeUs: frame.captureTimeUs,
                flags: frame.flags,
                payload: new Uint8Array(frame.payload),
                arrivalUs: nowUs
            });
        }

        // Recover immediate predecessor from piggybacked redundancy if missing
        if (!isStreamStart && frame.redundantPayload?.byteLength && frame.sequence > 0) {
            const prevSeq = (frame.sequence - 1) >>> 0;
            const prevDiff = (prevSeq - this.audioExpectedSeq) | 0;
            if (prevDiff >= 0 && !this.audioJitterMap.has(prevSeq)) {
                const durationUs = frame.sampleRate && frame.sampleCount
                    ? Math.max(2500, Math.min(120000, frame.sampleCount * 1e6 / frame.sampleRate)) : 20000;
                this.audioJitterMap.set(prevSeq, {
                    sequence: prevSeq,
                    captureTimeUs: Math.max(0, frame.captureTimeUs - durationUs),
                    flags: 0,
                    payload: new Uint8Array(frame.redundantPayload),
                    arrivalUs: nowUs
                });
            }
        }

        const maxAgeUs = this._computeAudioTargetBufferUs() + 60000;
        const frames = [...this.audioJitterMap.values()].sort((a, b) => (a.sequence - b.sequence) | 0);
        let first = 0;
        while (first + 1 < frames.length && (frames.length - first > Math.max(6, Math.ceil(maxAgeUs / 20000)) ||
            (frames[first].captureTimeUs > 0 && this.audioLastCaptureUs - frames[first].captureTimeUs > maxAgeUs))) {
            this.audioJitterMap.delete(frames[first++].sequence);
        }
        if (first) {
            this.audioExpectedSeq = frames[first].sequence;
            this._resetAudioPlayout();
        }

        this._pumpAudioJitterBuffer();
    }

    _decodeOpusBytes(opusBytes, captureTimeUs) {
        if (!this.audioDecoder || this.audioDecoder.state !== "configured" || !opusBytes || opusBytes.byteLength === 0) {
            return;
        }
        try {
            const chunk = new EncodedAudioChunk({
                type: "key",
                timestamp: captureTimeUs > 0 ? captureTimeUs : 0,
                data: opusBytes
            });
            this.audioDecoder.decode(chunk);
        } catch {}
    }

    _pumpAudioJitterBuffer() {
        if (this.disposed || this.audioMuted || !this.audioHasExpectedSeq || this.audioJitterMap.size === 0) return;
        if (!this.audioDecoder || this.audioDecoder.state !== "configured") return;

        const nowUs = Math.floor(performance.now() * 1000);
        const nowMs = performance.now();
        if (this.audioStatsWinStartMs === 0) {
            this.audioStatsWinStartMs = nowMs;
        } else if (nowMs - this.audioStatsWinStartMs >= 2000) {
            if (this.audioStatsExpected > 0) {
                this.audioLossPermille = Math.min(1000, Math.round((this.audioStatsLost * 1000) / this.audioStatsExpected));
            } else {
                this.audioLossPermille = 0;
            }
            this.audioStatsExpected = 0;
            this.audioStatsLost = 0;
            this.audioStatsWinStartMs = nowMs;
        }

        if (this.audioPriming) {
            const waitedUs = nowUs - this.audioFirstArrivalUs;
            const primeDelayUs = Math.min(50000, Math.max(16000, Math.round(this.audioJitterUs * 1.5)));
            if (this.audioJitterMap.size < 2 && waitedUs < primeDelayUs) {
                return;
            }
            this.audioPriming = false;
            this.audioLastPopUs = nowUs;
        }

        const maxWaitUs = Math.min(70000, Math.max(24000, Math.round(this.audioJitterUs * 2.5 + 16000)));
        let bufferedUs = this.audioWorkletBufferedFrames / 0.048 + this.audioDecoder.decodeQueueSize * 20000;
        const maxFeedUs = this._computeAudioTargetBufferUs() + 20000;
        for (let iter = 0; iter < 4 && bufferedUs < maxFeedUs && this.audioDecoder.decodeQueueSize < 3; iter++) {
            const exact = this.audioJitterMap.get(this.audioExpectedSeq);
            if (exact) {
                this.audioJitterMap.delete(this.audioExpectedSeq);
                this.audioExpectedSeq = (this.audioExpectedSeq + 1) >>> 0;
                this.audioLastPopUs = nowUs;
                this.audioStatsExpected++;
                this._decodeOpusBytes(exact.payload, exact.captureTimeUs);
                bufferedUs += 20000;
                if (exact.flags & AUDIO_FLAG.SILENCE_END) {
                    this.audioHasExpectedSeq = false;
                    this.audioPriming = true;
                    break;
                }
                continue;
            }
            if (this.audioJitterMap.size === 0) break;

            // Find lowest queued sequence ahead of expected
            let nextSeq = -1;
            let nextDiff = Infinity;
            for (const seq of this.audioJitterMap.keys()) {
                const d = (seq - this.audioExpectedSeq) | 0;
                if (d > 0 && d < nextDiff) {
                    nextDiff = d;
                    nextSeq = seq;
                }
            }
            if (nextSeq < 0) break;
            const nextSlot = this.audioJitterMap.get(nextSeq);
            const waitedUs = nowUs - this.audioLastPopUs;
            if (waitedUs < maxWaitUs && bufferedUs > 12000 && this.audioJitterMap.size < 4) {
                break;
            }
            // Reserve the missed position once. Timestamped PCM can bridge a short gap.
            this.audioStatsExpected++;
            this.audioStatsLost++;
            this.audioNeedFadeIn = true;
            this.audioExpectedSeq = (this.audioExpectedSeq + 1) >>> 0;
            this.audioLastPopUs = nowUs;
            if (nextDiff > 4 && nextSlot) {
                this.audioStatsLost += Math.min(10, nextDiff - 1);
                this.audioStatsExpected += Math.min(10, nextDiff - 1);
                this.audioExpectedSeq = nextSeq;
            }
        }
    }

    setAudioMuted(muted) {
        this.audioMuted = Boolean(muted);
        this.audioJitterMap.clear();
        this.audioHasExpectedSeq = false;
        this.audioPriming = true;
        this._resetAudioPlayout();
        if (this.audioWorklet) {
            this.audioWorklet.port.postMessage({ type: "mute", muted: this.audioMuted });
        }
        this._sendAudioPacket(buildAudioControl(this.audioMuted));
        if (!this.audioMuted && !this.audioDecoder) {
            this._ensureAudioPipeline();
        }
        if (!this.audioMuted && this.audioCtx && this.audioCtx.state === "suspended") {
            this.audioCtx.resume().catch(() => {});
        }
    }

    setAudioVolume(volume) {
        if (!Number.isFinite(Number(volume))) return;
        this.audioVolume = Math.max(0, Math.min(1, Number(volume)));
        if (this.audioGain) this.audioGain.gain.value = this.audioVolume;
    }

    _attachStandardVideoTrack(track, streams) {
        if (this.disposed || track?.kind !== "video" || !this.video) return;
        this.video.srcObject = streams?.[0] || new MediaStream([track]);
        this.standardVideoTrack = true;
        this.activeCodecId = VIDEO_CODEC.H264;
        this.video.classList.remove("hidden");
        this.canvas.classList.remove("hidden");
        this.canvas.classList.add("input-overlay");
        const syncVideoSize = () => {
            const width = this.video.videoWidth, height = this.video.videoHeight;
            if (width > 0 && height > 0) {
                this.canvas.width = this.videoWidth = width;
                this.canvas.height = this.videoHeight = height;
            }
        };
        this.video.onloadedmetadata = syncVideoSize;
        syncVideoSize();
        this.video.play().catch(() => {});
    }

    setRelativeMouse(enabled) {
        this.mouseRelative = Boolean(enabled && this.caps.hasPointerLock);
        this.canvas.style.cursor = this.mouseRelative ? "none" : (this.remoteCursorCss || "default");
        if (!this.viewOnly) {
            this._sendAppPacket(buildControlMouseMode(this.mouseRelative ? 1 : 0, !this.mouseRelative));
        }
        if (this.mouseRelative && document.pointerLockElement !== this.canvas) {
            try { this.canvas.requestPointerLock(); } catch {}
        } else if (!this.mouseRelative && document.pointerLockElement === this.canvas) {
            try { document.exitPointerLock(); } catch {}
        }
    }

    setNativeMouse(enabled) {
        if (this.disposed || this.viewOnly) return false;
        this.nativeMouseRequested = Boolean(enabled);
        if (!enabled) {
            this._sendAppPacket(buildControlNativeMouseCursor(false));
            this.setRelativeMouse(false);
            this._releaseAllHeldInputs();
            this._emit("nativeMouse", false);
            return true;
        }
        this.mouseRelative = true;
        try {
            const locked = this.canvas.requestPointerLock?.({ unadjustedMovement: true });
            Promise.resolve(locked).catch(() => this.canvas.requestPointerLock?.());
        } catch { this.canvas.requestPointerLock?.(); }
        return true;
    }

    setInputCapture(enabled) {
        if (this.disposed || this.viewOnly) return;
        const next = Boolean(enabled);
        if (this.inputCaptured === next) return;
        this.inputCaptured = next;
        this.canvas.style.cursor = next ? (this.remoteCursorCss || "default") : "";
        if (!next) this._releaseAllHeldInputs();
        this._emit("inputCapture", next);
    }

    switchDisplay(displayIndex) {
        this._sendAppPacket(buildControlSwitchDisplay(displayIndex));
        this.waitingKeyframe = true;
    }

    updateVideoParams({ resolution, fps, bitrateKbps }) {
        if (resolution !== this.settings.resolution || fps !== this.settings.fps) this.videoFallback = null;
        this.settings.resolution = resolution;
        this.settings.fps = fps;
        this.settings.bitrateKbps = bitrateKbps;
        this._updateRemoteVideoParams();
    }

    _updateRemoteVideoParams() {
        const { width, height } = this._getDesiredResolution();
        this._sendAppPacket(buildControlVideoParams(width, height, this._getDesiredFps(), this._videoBitrateKbps(), 0, 0));
    }

    sendSystemAction(actionId) {
        if (this.viewOnly) return;
        this._sendAppPacket(buildControlSystemAction(actionId));
    }

    sendClipboardText(text) {
        if (this.viewOnly || !this.auxClipboard) return false;
        const sent = this.auxClipboard.sendClipboardText(text);
        if (sent) this.lastClipboardText = text;
        return sent;
    }

    _startClipboardEvents() {
        if (this.clipboardEventsStarted || !navigator.clipboard?.readText) return;
        this.clipboardEventsStarted = true;
        const sync = async () => {
            if (this.disposed || this.viewOnly || !this.settings.clipboardEnabled ||
                !document.hasFocus() || this.clipboardReadPending) return;
            this.clipboardReadPending = true;
            try {
                const permission = await navigator.permissions?.query({ name: "clipboard-read" });
                if (permission?.state !== "granted") return;
                const text = await navigator.clipboard.readText();
                if (text && text !== this.lastClipboardText && !this.disposed) this.sendClipboardText(text);
            } catch {} finally { this.clipboardReadPending = false; }
        };
        this._addEvt(navigator.clipboard, "clipboardchange", sync);
        this._addEvt(window, "focus", sync);
        void sync();
    }

    sendUnicodeText(text) {
        if (this.viewOnly || !text) return;
        this._sendAppPacket(buildInputUnicodeText(text));
    }

    sendVirtualKey(vk, down, ext = false) {
        if (this.viewOnly) return;
        this._sendAppPacket(buildInputKey(vk, 0, Boolean(down), Boolean(ext)));
    }

    sendKeyTap(vk, ext = false) {
        if (this.viewOnly) return;
        this._sendAppPacket(buildInputKey(vk, 0, true, Boolean(ext)));
        this._sendAppPacket(buildInputKey(vk, 0, false, Boolean(ext)));
    }

    async sendKeyCombination(keys) {
        if (this.disposed || this.viewOnly || !Array.isArray(keys) || keys.length < 1 || keys.length > 4) return false;
        if (keys.length === 3 && keys.some(k => k.vk === 0xa2 || k.vk === 0xa3) &&
            keys.some(k => k.vk === 0xa4 || k.vk === 0xa5) && keys.some(k => k.vk === 0x2e)) {
            return Boolean(await this._sendAppPacket(buildControlSystemAction(1)));
        }
        const pressed = [];
        try {
            for (const key of keys) {
                if (!key || !Number.isInteger(key.vk)) return false;
                const previous = pressed.findIndex(p => p.vk === key.vk && Boolean(p.ext) === Boolean(key.ext));
                if (previous !== -1) {
                    const [old] = pressed.splice(previous, 1);
                    if (!await this._sendAppPacket(buildInputKey(old.vk, 0, false, Boolean(old.ext)))) return false;
                }
                if (this.disposed) return false;
                if (!await this._sendAppPacket(buildInputKey(key.vk, 0, true, Boolean(key.ext)))) return false;
                pressed.push(key);
            }
            return true;
        } finally {
            for (const key of pressed.reverse()) await this._sendAppPacket(buildInputKey(key.vk, 0, false, Boolean(key.ext)));
        }
    }

    _startLoopsAndInput() {
        this._sendAudioPacket(buildAudioControl(this.audioMuted));
        this.pingTimer = setInterval(() => {
            const route = this.relayRoutes.video;
            if (this.disposed || (!this.directAttempt && !route?.ready)) return;
            const rtt = route?.rttSample ?? this.rttMs ?? 0;
            if (route) route.rttSample = 0;
            this._sendAppPacket(buildPing(Math.floor(performance.now() * 1000), rtt, route?.lossPermille ?? 0));
        }, 350);

        this.audioPingTimer = setInterval(() => {
            if (!this.disposed) {
                const bufMs = Math.round((this.audioWorkletBufferedFrames / 48000) * 1000);
                const jitterMs = Math.round(this.audioJitterUs / 1000);
                this._sendAudioPacket(
                    buildAudioPing(Math.floor(performance.now() * 1000), this.audioLossPermille, bufMs, jitterMs)
                );
            }
        }, 300);

        this.audioJitterTimer = setInterval(() => {
            if (!this.disposed) {
                this._pumpAudioJitterBuffer();
            }
        }, 10);

        let statsAt = performance.now();
        this.statsTimer = setInterval(async () => {
            if (this.disposed) return;
            const now = performance.now();
            const elapsedSeconds = Math.max(0.001, (now - statsAt) / 1000);
            statsAt = now;
            const route = this.relayRoutes.video;
            if (route?.ready && performance.now() - route.lastLossReport >= 1900) {
                route.lastLossReport = performance.now();
                if (route.lowestSequence !== null) {
                    const baseline = route.lastSequence === 0n ? route.lowestSequence - 1n : route.lastSequence;
                    const expected = Number(route.highestSequence - baseline);
                    if (expected > 0 && expected <= 65536) {
                        const loss = Math.max(0, (expected - route.received) / expected);
                        route.lossPermille = loss * 1000;
                        this.signaling.send({
                            type: "relay_route_status", sessionId: this.sessionId, channel: "video",
                            routeId: route.id, status: "quality", loss: loss * 100
                        });
                    } else {
                        route.lossPermille = 0;
                    }
                    route.lastSequence = route.highestSequence;
                    route.lowestSequence = null;
                    route.received = 0;
                } else {
                    route.lossPermille = 0;
                }
            }
            let fps = this.decodedFramesWindow / elapsedSeconds;
            let mbps = (this.rxBytesWindow * 8) / (1000000 * elapsedSeconds);
            if (this.standardVideoTrack && this.pc) {
                try {
                    const report = await this.pc.getStats();
                    for (const stat of report.values()) {
                        if (stat.type !== "inbound-rtp" || stat.kind !== "video" || !Number.isFinite(stat.bytesReceived)) continue;
                        if (this.rtpVideoBytes !== null) mbps = Math.max(0, (stat.bytesReceived - this.rtpVideoBytes) * 8 / (1000000 * elapsedSeconds));
                        this.rtpVideoBytes = stat.bytesReceived;
                        if (Number.isFinite(stat.framesDecoded)) {
                            if (this.rtpVideoFramesDecoded !== null) fps = Math.max(0, (stat.framesDecoded - this.rtpVideoFramesDecoded) / elapsedSeconds);
                            this.rtpVideoFramesDecoded = stat.framesDecoded;
                        }
                        this.rtpVideoPacketsLost = Number.isFinite(stat.packetsLost) ? stat.packetsLost : 0;
                        this.rtpVideoJitter = Number.isFinite(stat.jitter) ? stat.jitter : 0;
                        break;
                    }
                } catch {}
            }
            this.decodedFramesWindow = 0;
            this.rxBytesWindow = 0;
            this._emit("stats", {
                signalProtocol: this.signaling.ws?.protocol,
                relayProtocol: this.relayRoutes.video?.ws?.protocol,
                connectionType: this.directAttempt ? this.directFamily : "relay",
                fps,
                mbps: Number(mbps.toFixed(1)),
                width: this.videoWidth,
                height: this.videoHeight,
                rttMs: this.rttMs,
                codec: this.activeCodecId === VIDEO_CODEC.HEVC ? "HEVC" : this.activeCodecId === VIDEO_CODEC.AV1 ? "AV1" : this.activeCodecId === VIDEO_CODEC.H264 ? "H.264" : "—",
                requestedKbps: this._videoBitrateKbps(),
                targetKbps: Number(this.settings.bitrateKbps) || VIDEO_BITRATE_MAX_KBPS,
                frameGapEvents: this.directFrameLossEvents,
                incompleteFrames: this.directIncompleteFrames,
                missingFrames: this.directMissingFrames,
                lateFrames: this.directLateFrames,
                receivedVideoChunks: this.directVideoChunksReceived,
                diagMissingChunks: this.diagMissingChunks,
                diagIncompleteKeyframes: this.diagIncompleteKeyframes,
                diagPeakFrames: this.diagPeakFrames,
                diagLossKeyRequests: this.diagLossKeyRequests,
                videoCompleteFrames: this.videoCompleteFrames,
                videoKeyFrames: this.videoKeyFrames,
                videoPayloadBytes: this.videoPayloadBytes,
                maxVideoFrameBytes: this.maxVideoFrameBytes,
                maxFrameArrivalGapMs: this.maxFrameArrivalGapMs,
                rtpVideoBytes: this.standardVideoTrack ? this.rtpVideoBytes : null,
                rtpPacketsLost: this.standardVideoTrack ? this.rtpVideoPacketsLost : null,
                rtpJitter: this.standardVideoTrack ? this.rtpVideoJitter : null
            });
        }, 1000);

        if (!this.audioMuted && this.caps.canAudioDecode) {
            this._ensureAudioPipeline();
        }
        if (!this.viewOnly) {
            this._bindInputHandlers();
            if (this.caps.hasGamepad && this.settings.gamepadEnabled) {
                this._startGamepadLoop();
            }
        }
    }

    _addEvt(target, type, fn, opts) {
        target.addEventListener(type, fn, opts);
        this._boundEvents.push({ target, type, fn, opts });
    }

    _canvasNormalizedCoords(e) {
        const rect = this.canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const vidW = this.canvas.width || rect.width;
        const vidH = this.canvas.height || rect.height;
        const boxAspect = rect.width / rect.height;
        const vidAspect = vidW / vidH;
        let renderW = rect.width;
        let renderH = rect.height;
        let offX = 0;
        let offY = 0;
        if (boxAspect > vidAspect) {
            renderW = rect.height * vidAspect;
            offX = (rect.width - renderW) / 2;
        } else {
            renderH = rect.width / vidAspect;
            offY = (rect.height - renderH) / 2;
        }
        const x = (e.clientX - rect.left - offX) / renderW;
        const y = (e.clientY - rect.top - offY) / renderH;
        return {
            x: Math.max(0, Math.min(1, x)),
            y: Math.max(0, Math.min(1, y))
        };
    }

    _bindInputHandlers() {
        const unlockAudio = () => {
            if (this.audioCtx && this.audioCtx.state === "suspended") {
                this.audioCtx.resume().catch(() => {});
            }
        };

        this._addEvt(this.canvas, "contextmenu", (e) => e.preventDefault());
        this._addEvt(this.canvas, "mouseenter", () => { if (!this.disposed && !this.viewOnly) this.setInputCapture(true); });
        this._addEvt(this.canvas, "pointermove", e => {
            if ((e.buttons & 2) !== 0 || this.heldButtons.has(3)) e.preventDefault();
        }, { passive: false });

        this._addEvt(this.canvas, "mousemove", (e) => {
            if (this.disposed || this.viewOnly || !this.inputCaptured) return;
            if (document.pointerLockElement === this.canvas) {
                if (this.nativeMouseRequested && this.nativeRawPointerSeen) return;
                const dx = e.movementX || 0;
                const dy = e.movementY || 0;
                if (dx !== 0 || dy !== 0) {
                    this._sendAppPacket(buildInputMouseMove(false, dx, dy), false);
                }
                return;
            }
            const pt = this._canvasNormalizedCoords(e);
            if (pt) {
                this._sendAppPacket(buildInputMouseMove(true, pt.x, pt.y));
            }
        });

        this._addEvt(this.canvas, "pointerrawupdate", e => {
            if (this.disposed || this.viewOnly || !this.nativeMouseRequested || document.pointerLockElement !== this.canvas) return;
            this.nativeRawPointerSeen = true;
            if (e.movementX || e.movementY) this._sendAppPacket(buildInputMouseMove(false, e.movementX, e.movementY), false);
        });

        this._addEvt(this.canvas, "mousedown", (e) => {
            if (this.disposed || this.viewOnly) return;
            e.preventDefault();
            this.setInputCapture(true);
            unlockAudio();
            if (this.mouseRelative && document.pointerLockElement !== this.canvas) {
                try { this.canvas.requestPointerLock(); } catch {}
            } else if (document.pointerLockElement !== this.canvas) {
                const pt = this._canvasNormalizedCoords(e);
                if (pt) this._sendAppPacket(buildInputMouseMove(true, pt.x, pt.y));
            }
            const btn = e.button + 1;
            if (btn >= 1 && btn <= 5 && !this.heldButtons.has(btn)) {
                this.heldButtons.add(btn);
                this._sendAppPacket(buildInputMouseButton(btn, true));
            }
        });

        const releaseMouseButton = (e) => {
            if (this.disposed || this.viewOnly) return;
            const btn = e.button + 1;
            if (this.heldButtons.has(btn)) {
                this.heldButtons.delete(btn);
                this._sendAppPacket(buildInputMouseButton(btn, false));
            }
        };
        this._addEvt(window, "mouseup", releaseMouseButton);
        this._addEvt(window, "pointerup", releaseMouseButton);
        this._addEvt(window, "pointercancel", releaseMouseButton);

        this._addEvt(this.canvas, "wheel", (e) => {
            if (this.disposed || this.viewOnly || !this.inputCaptured) return;
            e.preventDefault();
            const scale = e.deltaMode === 1 ? 40 : (e.deltaMode === 2 ? 360 : 1.2);
            const dy = -Math.round(e.deltaY * scale);
            const dx = Math.round(e.deltaX * scale);
            if (dx !== 0 || dy !== 0) {
                this._sendAppPacket(buildInputMouseWheel(dx, dy));
            }
        }, { passive: false });

        this._addEvt(window, "keydown", (e) => {
            if (this.disposed || this.viewOnly) return;
            if (e.code === "F8") { this.setNativeMouse(!this.nativeMouseRequested); e.preventDefault(); return; }
            if (!this.inputCaptured) return;
            if (this._isUiInputFocused()) return;
            const mapped = DOM_CODE_TO_VK[e.code];
            if (!mapped) return;
            e.preventDefault();
            unlockAudio();
            this.heldKeys.add(e.code);
            this._sendAppPacket(buildInputKey(mapped.vk, 0, true, mapped.ext));
        });

        this._addEvt(window, "keyup", (e) => {
            if (this.disposed || this.viewOnly || !this.inputCaptured) return;
            if (!this.heldKeys.has(e.code) && this._isUiInputFocused()) return;
            const mapped = DOM_CODE_TO_VK[e.code];
            if (!mapped) return;
            e.preventDefault();
            this.heldKeys.delete(e.code);
            this._sendAppPacket(buildInputKey(mapped.vk, 0, false, mapped.ext));
        });

        this._addEvt(this.canvas, "mouseleave", () => { if (!document.fullscreenElement) this.setInputCapture(false); });
        this._addEvt(window, "blur", () => this.setInputCapture(false));
        this._addEvt(document, "fullscreenchange", () => { if (!document.fullscreenElement) this.setInputCapture(false); });
        this._addEvt(document, "pointerlockchange", () => {
            const locked = document.pointerLockElement === this.canvas;
            this.nativeRawPointerSeen = false;
            if (this.nativeMouseRequested) {
                if (locked) this.setInputCapture(true);
                this._sendAppPacket(buildControlMouseMode(locked ? 1 : 0, !locked));
                this._sendAppPacket(buildControlNativeMouseCursor(locked));
                if (!locked) {
                    this.nativeMouseRequested = false;
                    this.mouseRelative = false;
                    this.canvas.style.cursor = this.remoteCursorCss || "default";
                    this._releaseAllHeldInputs();
                }
                this._emit("nativeMouse", locked);
            }
            this._emit("pointerLock", locked);
        });
        this._addEvt(document, "pointerlockerror", () => {
            if (!this.nativeMouseRequested) return;
            this.nativeMouseRequested = false;
            this.mouseRelative = false;
            this.canvas.style.cursor = this.remoteCursorCss || "default";
            this._emit("nativeMouse", false);
        });

        let touchMode = "none";
        let tStartX = 0;
        let tStartY = 0;
        let tStartPt = null;
        let tStartTime = 0;
        let tLastMidX = 0;
        let tLastMidY = 0;
        let tTwoMoved = 0;
        let tLongPressFired = false;

        const clearLongPress = () => {
            if (this.touchLongPressTimer) {
                clearTimeout(this.touchLongPressTimer);
                this.touchLongPressTimer = null;
            }
        };

        const sendClickAt = (pt, btn) => {
            if (!pt) return;
            this._sendAppPacket(buildInputMouseMove(true, pt.x, pt.y));
            this._sendAppPacket(buildInputMouseButton(btn, true));
            this._sendAppPacket(buildInputMouseButton(btn, false));
        };

        this._addEvt(this.canvas, "touchstart", (e) => {
            if (this.disposed || this.viewOnly) return;
            e.preventDefault();
            unlockAudio();
            const touches = e.touches;
            if (touches.length === 1) {
                clearLongPress();
                const tc = touches[0];
                tStartX = tc.clientX;
                tStartY = tc.clientY;
                tStartPt = this._canvasNormalizedCoords(tc);
                tStartTime = performance.now();
                tLongPressFired = false;
                touchMode = "one";
                if (tStartPt) {
                    this._sendAppPacket(buildInputMouseMove(true, tStartPt.x, tStartPt.y));
                }
                this.touchLongPressTimer = setTimeout(() => {
                    this.touchLongPressTimer = null;
                    if (touchMode === "one" && !this.disposed && !this.viewOnly) {
                        tLongPressFired = true;
                        touchMode = "longpress";
                        sendClickAt(tStartPt, 3);
                        try { navigator.vibrate?.(18); } catch {}
                    }
                }, 480);
            } else if (touches.length === 2) {
                clearLongPress();
                if (touchMode === "drag" && this.heldButtons.has(1)) {
                    this.heldButtons.delete(1);
                    this._sendAppPacket(buildInputMouseButton(1, false));
                }
                touchMode = "two";
                tStartTime = performance.now();
                tTwoMoved = 0;
                tLastMidX = (touches[0].clientX + touches[1].clientX) / 2;
                tLastMidY = (touches[0].clientY + touches[1].clientY) / 2;
                tStartPt = this._canvasNormalizedCoords({ clientX: tLastMidX, clientY: tLastMidY });
            }
        }, { passive: false });

        this._addEvt(this.canvas, "touchmove", (e) => {
            if (this.disposed || this.viewOnly) return;
            e.preventDefault();
            const touches = e.touches;
            if (touches.length === 1 && (touchMode === "one" || touchMode === "drag")) {
                const tc = touches[0];
                const dist = Math.hypot(tc.clientX - tStartX, tc.clientY - tStartY);
                const pt = this._canvasNormalizedCoords(tc);
                if (touchMode === "one" && dist > 10) {
                    clearLongPress();
                    touchMode = "drag";
                    if (tStartPt) {
                        this._sendAppPacket(buildInputMouseMove(true, tStartPt.x, tStartPt.y));
                    }
                    this.heldButtons.add(1);
                    this._sendAppPacket(buildInputMouseButton(1, true));
                }
                if (touchMode === "drag" && pt) {
                    this._sendAppPacket(buildInputMouseMove(true, pt.x, pt.y));
                }
            } else if (touches.length === 2 && touchMode === "two") {
                const midX = (touches[0].clientX + touches[1].clientX) / 2;
                const midY = (touches[0].clientY + touches[1].clientY) / 2;
                const dx = midX - tLastMidX;
                const dy = midY - tLastMidY;
                tLastMidX = midX;
                tLastMidY = midY;
                tTwoMoved += Math.hypot(dx, dy);
                if (tTwoMoved > 8) {
                    const wheelY = Math.round(dy * 3.2);
                    const wheelX = Math.round(-dx * 2.4);
                    if (wheelX !== 0 || wheelY !== 0) {
                        this._sendAppPacket(buildInputMouseWheel(wheelX, wheelY));
                    }
                }
            }
        }, { passive: false });

        this._addEvt(this.canvas, "touchend", (e) => {
            if (this.disposed || this.viewOnly) return;
            e.preventDefault();
            clearLongPress();
            if (touchMode === "drag") {
                if (this.heldButtons.has(1)) {
                    this.heldButtons.delete(1);
                    this._sendAppPacket(buildInputMouseButton(1, false));
                }
            } else if (touchMode === "one" && !tLongPressFired) {
                const tc = e.changedTouches[0];
                const pt = tc ? this._canvasNormalizedCoords(tc) : tStartPt;
                sendClickAt(pt || tStartPt, 1);
            } else if (touchMode === "two" && e.touches.length === 0) {
                if (tTwoMoved < 14 && (performance.now() - tStartTime) < 320) {
                    sendClickAt(tStartPt, 3);
                }
            }
            if (e.touches.length === 0) {
                touchMode = "none";
                tLongPressFired = false;
            }
        }, { passive: false });

        this._addEvt(this.canvas, "touchcancel", () => {
            clearLongPress();
            if (this.heldButtons.has(1)) {
                this.heldButtons.delete(1);
                this._sendAppPacket(buildInputMouseButton(1, false));
            }
            touchMode = "none";
            tLongPressFired = false;
        });
    }

    _isUiInputFocused() {
        const el = document.activeElement;
        if (!el) return false;
        const tag = (el.tagName || "").toUpperCase();
        return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    }

    _releaseAllHeldInputs() {
        for (const code of Array.from(this.heldKeys)) {
            const mapped = DOM_CODE_TO_VK[code];
            if (mapped) this._sendAppPacket(buildInputKey(mapped.vk, 0, false, mapped.ext));
        }
        this.heldKeys.clear();
        for (const btn of Array.from(this.heldButtons)) {
            this._sendAppPacket(buildInputMouseButton(btn, false));
        }
        this.heldButtons.clear();
    }

    _startGamepadLoop() {
        const poll = () => {
            if (this.disposed || this.viewOnly) return;
            const pads = navigator.getGamepads ? navigator.getGamepads() : [];
            const gp = pads && pads[0] ? pads[0] : null;
            if (gp && gp.connected) {
                const b = gp.buttons || [];
                const pressed = (i) => Boolean(b[i] && (b[i].pressed || b[i].value > 0.5));
                let mask = 0;
                if (pressed(12)) mask |= 0x0001;
                if (pressed(13)) mask |= 0x0002;
                if (pressed(14)) mask |= 0x0004;
                if (pressed(15)) mask |= 0x0008;
                if (pressed(9)) mask |= 0x0010;
                if (pressed(8)) mask |= 0x0020;
                if (pressed(10)) mask |= 0x0040;
                if (pressed(11)) mask |= 0x0080;
                if (pressed(4)) mask |= 0x0100;
                if (pressed(5)) mask |= 0x0200;
                if (pressed(16)) mask |= 0x0400;
                if (pressed(0)) mask |= 0x1000;
                if (pressed(1)) mask |= 0x2000;
                if (pressed(2)) mask |= 0x4000;
                if (pressed(3)) mask |= 0x8000;

                const lt = Math.round(((b[6]?.value) || 0) * 255);
                const rt = Math.round(((b[7]?.value) || 0) * 255);
                const axis = (v, inv = false) => {
                    const n = Math.abs(v || 0) < 0.06 ? 0 : (inv ? -v : v);
                    return Math.max(-32768, Math.min(32767, Math.round(n * 32767)));
                };
                const lx = axis(gp.axes[0], false);
                const ly = axis(gp.axes[1], true);
                const rx = axis(gp.axes[2], false);
                const ry = axis(gp.axes[3], true);
                const sig = `${mask},${lt},${rt},${lx},${ly},${rx},${ry}`;
                if (sig !== this.lastGamepadSig) {
                    this.lastGamepadSig = sig;
                    this._sendAppPacket(buildInputGamepad(0, true, mask, lt, rt, lx, ly, rx, ry));
                }
            }
            this.gamepadRaf = requestAnimationFrame(poll);
        };
        this.gamepadRaf = requestAnimationFrame(poll);
    }

    _fail(message) {
        this._emit("error", message);
        this.close(true, !this.established);
    }

    close(notifyPeer = true, failed = false) {
        if (this.disposed) return;
        this.disposed = true;
        if (this.pc) {
            this.pc.onconnectionstatechange = null;
            try { this.pc.close(); } catch {}
            this.pc = null;
        }
        this.canvas.style.cursor = "";
        this.canvas.classList.remove("input-overlay");
        if (this.video) {
            this.video.pause();
            this.video.onloadedmetadata = null;
            this.video.srcObject = null;
            this.video.classList.add("hidden");
        }
        this.signaling.sessionIds.delete(this.sessionId);
        if (this.connectTimer) clearTimeout(this.connectTimer);
        clearInterval(this.authTimer);
        if (this.pingTimer) clearInterval(this.pingTimer);
        if (this.audioPingTimer) clearInterval(this.audioPingTimer);
        if (this.audioJitterTimer) clearInterval(this.audioJitterTimer);
        if (this.statsTimer) clearInterval(this.statsTimer);
        if (this.idrTimer) clearTimeout(this.idrTimer);
        if (this.directReorderTimer) clearTimeout(this.directReorderTimer);
        if (this.touchLongPressTimer) clearTimeout(this.touchLongPressTimer);
        if (this.gamepadRaf) cancelAnimationFrame(this.gamepadRaf);

        for (const item of this._boundEvents) {
            try { item.target.removeEventListener(item.type, item.fn, item.opts); } catch {}
        }
        this._boundEvents = [];

        if (document.pointerLockElement === this.canvas) {
            try { document.exitPointerLock(); } catch {}
        }

        if (notifyPeer && this.sessionId) {
            this.signaling.send({
                type: "session_end",
                sessionId: this.sessionId,
                targetDeviceId: this.targetDeviceId,
                role: "client",
                failed: Boolean(failed)
            });
        }

        for (const route of Object.values(this.relayRoutes)) {
            if (!route) continue;
            clearTimeout(route.timer);
            route.ws?.close(1000);
        }
        try { this.videoDecoder?.close(); } catch {}
        try { this.audioDecoder?.close(); } catch {}
        try { this.audioWorklet?.disconnect(); } catch {}
        try { this.audioGain?.disconnect(); } catch {}
        this.audioGain = null;
        try { this.audioCtx?.close(); } catch {}
        this.frameBuffers.clear();
        this.audioJitterMap.clear();
    }

    _emit(name, data) {
        const fn = this.callbacks[name];
        if (typeof fn === "function") fn(data);
    }
}
