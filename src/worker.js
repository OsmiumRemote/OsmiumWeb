import { matchLanguage } from "../public/languages.js";
import { DEFAULT_SIGNALING_ORIGIN, DEFAULT_SIGNALING_URL, WEB_CLIENT_VERSION } from "./web-config.js";

const authorization = {
    "de-DE": [
        "Anmeldesitzung stimmt nicht überein",
        "Schließen Sie dieses Fenster und starten Sie die Anmeldung auf der ursprünglichen Osmium Web-Seite erneut.",
        "Anmeldung bestätigt",
        "Zurück zu Osmium Web…"
    ],
    "en-US": [
        "Sign-in session mismatch",
        "Close this window and sign in again from the original Osmium Web tab.",
        "Authorization successful",
        "Returning to Osmium Web…"
    ],
    "es-ES": [
        "La sesión no coincide",
        "Cierra esta ventana y vuelve a iniciar sesión desde la pestaña original de Osmium Web.",
        "Acceso autorizado",
        "Volviendo a Osmium Web…"
    ],
    "es-MX": [
        "La sesión no coincide",
        "Cierra esta ventana y vuelve a iniciar sesión en la pestaña original de Osmium Web.",
        "Acceso autorizado",
        "Regresando a Osmium Web…"
    ],
    "fr-FR": [
        "Session de connexion incorrecte",
        "Fermez cette fenêtre et reconnectez-vous depuis l’onglet Osmium Web d’origine.",
        "Accès autorisé",
        "Retour à Osmium Web…"
    ],
    "hi-IN": [
        "साइन-इन सत्र मेल नहीं खाता",
        "यह विंडो बंद करें और Osmium Web के मूल टैब में फिर से साइन इन करें।",
        "अनुमति मिल गई",
        "Osmium Web पर लौट रहे हैं…"
    ],
    "id-ID": [
        "Sesi masuk tidak cocok",
        "Tutup jendela ini dan masuk kembali dari tab Osmium Web semula.",
        "Akses diizinkan",
        "Kembali ke Osmium Web…"
    ],
    "it-IT": [
        "La sessione di accesso non corrisponde",
        "Chiudi questa finestra e accedi di nuovo dalla scheda originale di Osmium Web.",
        "Accesso autorizzato",
        "Ritorno a Osmium Web…"
    ],
    "ja-JP": [
        "ログインセッションが一致しません",
        "このウィンドウを閉じ、元のOsmium Webのタブからログインし直してください。",
        "認証が完了しました",
        "Osmium Webに戻っています…"
    ],
    "ko-KR": [
        "로그인 세션이 일치하지 않습니다",
        "이 창을 닫고 원래 Osmium Web 탭에서 다시 로그인하세요.",
        "인증 완료",
        "Osmium Web으로 돌아가는 중…"
    ],
    "pt-BR": [
        "A sessão de login não corresponde",
        "Feche esta janela e entre novamente na aba original do Osmium Web.",
        "Acesso autorizado",
        "Voltando ao Osmium Web…"
    ],
    "ru-RU": [
        "Сеанс входа не совпадает",
        "Закройте это окно и повторите вход на исходной вкладке Osmium Web.",
        "Доступ разрешён",
        "Возвращаемся в Osmium Web…"
    ],
    "zh-CN": [
        "登录会话不匹配",
        "请关闭此窗口，返回原来的Osmium Web页面重新登录。",
        "授权成功",
        "正在返回Osmium Web…"
    ],
    "zh-TW": [
        "登入工作階段不符",
        "請關閉此視窗，回到原本的Osmium Web分頁重新登入。",
        "授權成功",
        "正在返回Osmium Web…"
    ],
    "zh-HK": [
        "登入工作階段不符",
        "請關閉此視窗，返回原來的Osmium Web分頁重新登入。",
        "授權成功",
        "正在返回Osmium Web…"
    ]
};

const SESSION_COOKIE = "osmium_web_sid";
const DEVICE_COOKIE = "osmium_web_did";
const CHALLENGE_COOKIE = "osmium_web_ch";
const OAUTH_COOKIE = "osmium_web_oa";
const QR_COOKIE = "osmium_web_qr";
const QR_SETUP_COOKIE = "osmium_web_qr_setup";
const QR_SETUP_MAX_AGE_SEC = 90;
const TWO_FA_COOKIE = "osmium_web_2fa";
const PASSKEY_COOKIE = "__Host-osmium_web_passkey";
const RECOVERY_COOKIE = "osmium_web_rec";
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60;
const DEVICE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const PENDING_MAX_AGE_SEC = 10 * 60;

const enc = new TextEncoder();
const dec = new TextDecoder();

let cachedKeySecret = "";
let cachedAesKey = null;

function baseSecurityHeaders(signalingOrigin) {
    const httpsOrigin = getSignalOrigin(signalingOrigin);
    const connectSources = ["'self'", httpsOrigin, "https:", "wss:"];
    const csp = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        `img-src 'self' data: blob: ${httpsOrigin}`,
        `connect-src ${connectSources.join(" ")}`,
        "worker-src 'self' blob:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'"
    ].join("; ");
    return {
        "Content-Security-Policy": csp,
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
        "Permissions-Policy": "camera=(), geolocation=(), payment=(), usb=()"
    };
}

function toBase64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str) {
    if (typeof str !== "string" || !str || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
    const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
    const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
    try {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

function randomBase64Url(len) {
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    return toBase64Url(buf);
}

async function qrChallenge(verifier) {
    const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
    return toBase64Url(new Uint8Array(digest));
}

function generateNumericDeviceId() {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const num = 100000000 + (buf[0] % 900000000);
    return String(num);
}

function timingSafeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ba = enc.encode(a);
    const bb = enc.encode(b);
    if (ba.length !== bb.length) return false;
    let diff = 0;
    for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
    return diff === 0;
}

async function getCookieAesKey(env) {
    const secret = String(env.WEB_COOKIE_SECRET || "").trim();
    if (secret.length < 32) return null;
    if (cachedAesKey && cachedKeySecret === secret) return cachedAesKey;
    const digest = await crypto.subtle.digest("SHA-256", enc.encode(`osmium-web-cookie-v1:${secret}`));
    cachedAesKey = await crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    cachedKeySecret = secret;
    return cachedAesKey;
}

async function sealCookie(env, name, payloadObj) {
    const key = await getCookieAesKey(env);
    if (!key) return null;
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const plain = enc.encode(JSON.stringify(payloadObj));
    const cipher = new Uint8Array(
        await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: enc.encode(name) },
            key,
            plain
        )
    );
    const combined = new Uint8Array(12 + cipher.length);
    combined.set(iv, 0);
    combined.set(cipher, 12);
    return toBase64Url(combined);
}

async function openCookie(env, name, rawValue) {
    const key = await getCookieAesKey(env);
    if (!key || !rawValue) return null;
    const combined = fromBase64Url(rawValue);
    if (!combined || combined.length <= 28) return null;
    const iv = combined.subarray(0, 12);
    const cipher = combined.subarray(12);
    try {
        const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: enc.encode(name) },
            key,
            cipher
        );
        const obj = JSON.parse(dec.decode(plain));
        if (!obj || typeof obj !== "object") return null;
        if (typeof obj.exp === "number" && obj.exp <= Date.now()) return null;
        return obj;
    } catch {
        return null;
    }
}

function parseCookies(request) {
    const raw = request.headers.get("Cookie") || "";
    const map = Object.create(null);
    if (!raw) return map;
    for (const part of raw.split(";")) {
        const idx = part.indexOf("=");
        if (idx <= 0) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) map[k] = v;
    }
    return map;
}

function formatSetCookie(name, value, maxAgeSec, isSecure) {
    const parts = [
        `${name}=${value}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`
    ];
    if (isSecure) parts.push("Secure");
    return parts.join("; ");
}

function clearCookie(name, isSecure) {
    return formatSetCookie(name, "", 0, isSecure);
}

function jsonResponse(body, status, signalingOrigin, extraCookies = []) {
    const headers = new Headers({
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        "Pragma": "no-cache",
        ...baseSecurityHeaders(signalingOrigin)
    });
    for (const c of extraCookies) {
        if (c) headers.append("Set-Cookie", c);
    }
    return new Response(JSON.stringify(body), { status, headers });
}

function isSameOriginPost(request, url) {
    const origin = (request.headers.get("Origin") || "").trim();
    const fetchSite = (request.headers.get("Sec-Fetch-Site") || "").trim().toLowerCase();
    if (origin) {
        return origin === url.origin;
    }
    return fetchSite === "same-origin";
}

async function readJsonPayload(request, maxBytes = 16384) {
    const ct = (request.headers.get("Content-Type") || "").toLowerCase();
    if (!ct.includes("application/json")) return null;
    const text = await request.text();
    if (!text || text.length > maxBytes) return null;
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        return parsed;
    } catch {
        return null;
    }
}

function sanitizeAvatarData(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 262144) return null;
    if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
        return trimmed;
    }
    return null;
}

function extractPublicUser(src) {
    if (!src || typeof src !== "object") return null;
    return {
        user_id: String(src.user_id || ""),
        username: String(src.username || "Osmium"),
        email: String(src.email || ""),
        recovery_email: String(src.recovery_email || ""),
        has_recovery_email: Boolean(src.has_recovery_email),
        avatar_data: sanitizeAvatarData(src.avatar_data),
        account_status: String(src.account_status || (src.locked ? "locked" : "active")),
        locked: Boolean(src.locked),
        has_email: src.has_email !== false,
        has_password: src.has_password !== false,
        two_fa_enabled: Boolean(src.two_fa_enabled),
        profile_complete: src.profile_complete !== false
    };
}

function getSignalingOrigin(env) {
    return String(env.SIGNALING_ORIGIN || DEFAULT_SIGNALING_ORIGIN).replace(/\/+$/, "");
}

function getSignalingUpstreamOrigin(env, publicOrigin) {
    const internal = typeof env?.SIGNALING_INTERNAL_ORIGIN === "string" ? env.SIGNALING_INTERNAL_ORIGIN.trim() : "";
    return (internal || publicOrigin).replace(/\/+$/, "");
}

function getSignalOrigin(signalingOrigin) {
    try {
        const u = new URL(signalingOrigin);
        return "https://" + u.host;
    } catch {
        return DEFAULT_SIGNALING_URL;
    }
}

const requestLanguage = Symbol("requestLanguage");

async function upstreamFetch(env, signalingOrigin, path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (env?.[requestLanguage]) headers.set("Accept-Language", env[requestLanguage]);
    headers.set("Accept", "application/json");
    headers.set("X-Client-Version", WEB_CLIENT_VERSION);
    headers.set("X-Osmium-Client-Scope", "web");
    const serviceBinding = env && typeof env.SIGNALING?.fetch === "function" ? env.SIGNALING : null;
    const upstreamBase = serviceBinding ? signalingOrigin : getSignalingUpstreamOrigin(env, signalingOrigin);
    if (!serviceBinding && upstreamBase !== signalingOrigin) {
        const publicUrl = new URL(signalingOrigin);
        headers.set("X-Forwarded-Host", publicUrl.host);
        headers.set("X-Forwarded-Proto", publicUrl.protocol.slice(0, -1));
    }
    const targetUrl = `${upstreamBase}${path}`;
    const resp = serviceBinding
        ? await serviceBinding.fetch(new Request(targetUrl, {
              method: init.method || "GET",
              headers,
              body: init.body
          }))
        : await fetch(targetUrl, {
              method: init.method || "GET",
              headers,
              body: init.body,
              signal: AbortSignal.timeout(init.timeoutMs ?? 15_000)
          });
    let json = null;
    try {
        json = await resp.json();
    } catch {}
    return { status: resp.status, ok: resp.ok, json };
}

async function ensureDeviceId(env, cookies, isSecure) {
    const existing = await openCookie(env, DEVICE_COOKIE, cookies[DEVICE_COOKIE]);
    if (existing && typeof existing.deviceId === "string" && /^\d{6,12}$/.test(existing.deviceId)) {
        return { deviceId: existing.deviceId, setCookie: null };
    }
    const deviceId = generateNumericDeviceId();
    const sealed = await sealCookie(env, DEVICE_COOKIE, {
        deviceId,
        exp: Date.now() + DEVICE_MAX_AGE_SEC * 1000
    });
    return {
        deviceId,
        setCookie: sealed ? formatSetCookie(DEVICE_COOKIE, sealed, DEVICE_MAX_AGE_SEC, isSecure) : null
    };
}

async function createSessionFromUpstream(env, sessionData, deviceId, isSecure) {
    const stoken = typeof sessionData?.stoken === "string" ? sessionData.stoken.trim() : "";
    const ltoken = typeof sessionData?.ltoken === "string" ? sessionData.ltoken.trim() : "";
    const user = extractPublicUser(sessionData);
    if (!stoken.startsWith("wst_") || !ltoken.startsWith("wlt_") || !user || !user.user_id) return null;
    const expiresInSec = Math.max(60, Number(sessionData.ltoken_expires_in || sessionData.expires_in || 900));
    const stokenMaxAgeSec = Math.min(SESSION_MAX_AGE_SEC, Math.max(300, Number(sessionData.stoken_expires_in || SESSION_MAX_AGE_SEC)));
    const csrfToken = randomBase64Url(24);
    const payload = {
        stoken,
        ltoken,
        ltokenExp: Date.now() + Math.max(120, expiresInSec) * 1000,
        userId: user.user_id,
        deviceId,
        csrfToken,
        exp: Date.now() + stokenMaxAgeSec * 1000
    };
    const sealed = await sealCookie(env, SESSION_COOKIE, payload);
    if (!sealed) return null;
    return {
        cookie: formatSetCookie(SESSION_COOKIE, sealed, stokenMaxAgeSec, isSecure),
        user,
        csrfToken,
        wsToken: ltoken,
        wsExpiresIn: expiresInSec,
        deviceId
    };
}

async function resolveActiveSession(env, cookies, signalingOrigin, isSecure, forceRefresh = false) {
    const sess = await openCookie(env, SESSION_COOKIE, cookies[SESSION_COOKIE]);
    if (!sess || typeof sess.stoken !== "string" || !sess.stoken.startsWith("wst_") || !sess.userId || !sess.csrfToken) {
        return { ok: false, clearCookie: cookies[SESSION_COOKIE] ? clearCookie(SESSION_COOKIE, isSecure) : null };
    }
    const now = Date.now();
    const deviceId = /^\d{6,12}$/.test(String(sess.deviceId || "")) ? String(sess.deviceId) : generateNumericDeviceId();
    if (!forceRefresh && typeof sess.ltoken === "string" && sess.ltoken.startsWith("wlt_") && typeof sess.ltokenExp === "number" && now < sess.ltokenExp - 120000) {
        return {
            ok: true,
            sess: { ...sess, deviceId },
            ltoken: sess.ltoken,
            rotatedCookie: null,
            user: null
        };
    }
    const res = await upstreamFetch(env, signalingOrigin, "/api/auth/ltoken", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-SToken": sess.stoken
        },
        body: "{}"
    });
    if (!res.ok || !res.json?.ok || typeof res.json?.data?.ltoken !== "string" || !res.json.data.ltoken.startsWith("wlt_")) {
        if (res.status === 401 || res.status === 403) {
            return { ok: false, clearCookie: clearCookie(SESSION_COOKIE, isSecure) };
        }
        return { ok: false, upstreamError: true, status: res.status || 502, code: res.json?.code || 1020 };
    }
    const d = res.json.data;
    const expiresInSec = Number(d.expires_in || 900);
    const updated = {
        ...sess,
        deviceId,
        ltoken: d.ltoken,
        ltokenExp: now + Math.max(120, expiresInSec) * 1000,
        exp: now + SESSION_MAX_AGE_SEC * 1000
    };
    const sealed = await sealCookie(env, SESSION_COOKIE, updated);
    return {
        ok: true,
        sess: updated,
        ltoken: d.ltoken,
        wsExpiresIn: expiresInSec,
        rotatedCookie: sealed ? formatSetCookie(SESSION_COOKIE, sealed, SESSION_MAX_AGE_SEC, isSecure) : null,
        user: extractPublicUser(d)
    };
}

function appendWebModeToCaptchaUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) return "";
    try {
        const u = new URL(rawUrl);
        u.searchParams.set("mode", "web");
        return u.toString();
    } catch {
        return rawUrl;
    }
}

function desktopBrowser(request) {
    const ua = request.headers.get("User-Agent") || "";
    return request.headers.get("Sec-CH-UA-Mobile") !== "?1" &&
        !/android|iphone|ipad|ipod|mobile|harmonyos|openharmony|tablet|windows phone/i.test(ua) &&
        /windows nt|macintosh|x11|linux|cros/i.test(ua);
}

async function requireSecondFactor(env, request, signalingOrigin, secure, deviceId, data, cookies = []) {
    const ttl = Math.max(1, Math.min(300, Number(data.expires_in || 300)));
    const sealed = await sealCookie(env, TWO_FA_COOKIE, {
        twoFaToken: data.two_fa_token, deviceId, desktop: desktopBrowser(request), exp: Date.now() + ttl * 1000
    });
    if (!sealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
    return jsonResponse({ ok: true, code: 102, data: { state: "two_fa_required", expires_in: ttl } }, 200,
        signalingOrigin, [...cookies, formatSetCookie(TWO_FA_COOKIE, sealed, ttl, secure)]);
}

function loginEmailResponse(data, origin, cookies = []) {
    if (data?.purpose !== "login_second_factor" || typeof data.masked_email !== "string" ||
        !data.masked_email || data.masked_email.length > 254) {
        return jsonResponse({ ok: false, code: 5001 }, 502, origin, cookies);
    }
    return jsonResponse({
        ok: true, code: 0, data: {
            state: "login_email_sent",
            delivery: data.delivery,
            masked_email: data.masked_email,
            retry_after: Math.min(300, Math.max(60, Number(data.retry_after) || 60))
        }
    }, 200, origin, cookies);
}

async function handleLoginFactor(request, env, url, cookies, origin, agreements) {
    const path = url.pathname.slice("/web-api/".length);
    const account = path.startsWith("account/");
    const phone = path.startsWith("auth/login/2fa/phone/");
    const action = path.split("/").at(-1);
    const responseCookies = [];
    const send = (body, status = 200) => jsonResponse(body, status, origin, responseCookies);
    if (url.protocol !== "https:" || !["https://web.osmium.org.cn", "https://web.osmium.fufu.skin"].includes(url.origin)) {
        return send({ ok: false, code: 2001 }, 403);
    }
    const body = await readJsonPayload(request, 16384);
    if (!body) return send({ ok: false, code: 1001 }, 400);
    const headers = { "Content-Type": "application/json", ...agreements, "X-Osmium-Passkey-Origin": url.origin };
    let deviceId;
    let payload;
    if (account) {
        const active = await resolveActiveSession(env, cookies, origin, true, false);
        if (!active.ok) return send({ ok: false, code: 2001 }, 401);
        if (active.rotatedCookie) responseCookies.push(active.rotatedCookie);
        if (!timingSafeEqual(request.headers.get("X-CSRF-Token") || "", active.sess.csrfToken)) {
            return send({ ok: false, code: 2001 }, 403);
        }
        headers["X-LToken"] = active.ltoken;
        deviceId = active.sess.deviceId;
        payload = action === "options" ? { name: body.name, password: body.password, code: body.code, kind: "webauthn" } : body;
    } else if (phone) {
        const session = await openCookie(env, TWO_FA_COOKIE, cookies[TWO_FA_COOKIE]);
        const device = await openCookie(env, DEVICE_COOKIE, cookies[DEVICE_COOKIE]);
        if (!session?.twoFaToken || !device?.deviceId || session.deviceId !== device.deviceId) {
            return send({ ok: false, code: 3020 }, 410);
        }
        if (!session.desktop || !desktopBrowser(request)) return send({ ok: false, code: 2001 }, 403);
        deviceId = session.deviceId;
        headers["X-Osmium-Web-Device"] = "desktop";
        payload = { device_id: deviceId, two_fa_token: session.twoFaToken, request_id: body.request_id };
    } else {
        const device = await ensureDeviceId(env, cookies, true);
        if (device.setCookie) responseCookies.push(device.setCookie);
        deviceId = device.deviceId;
        payload = action === "options" ? {
            kind: "webauthn", device_id: deviceId, device_name: "Osmium Web", os_version: "Web"
        } : body;
    }
    if (!phone && (action === "verify" || action === "register")) {
        const pending = await openCookie(env, PASSKEY_COOKIE, cookies[PASSKEY_COOKIE]);
        if (!pending || pending.deviceId !== deviceId || pending.account !== account ||
            !timingSafeEqual(pending.challenge, String(body.challenge_id || ""))) {
            return send({ ok: false, code: 2019 }, 410);
        }
        responseCookies.push(clearCookie(PASSKEY_COOKIE, true));
    }
    const result = await upstreamFetch(env, origin, "/api/" + path, { method: "POST", headers, body: JSON.stringify(payload) });
    const data = result.json?.data;
    if (!result.ok || !result.json?.ok || !data) {
        return send({ ok: false, code: result.json?.code || 5001 }, result.status >= 400 ? result.status : 502);
    }
    if (action === "options" && !phone) {
        if (data.origin !== url.origin || data.rp_id !== url.hostname || !data.challenge_id) {
            return send({ ok: false, code: 2019 }, 403);
        }
        const sealed = await sealCookie(env, PASSKEY_COOKIE, {
            account, deviceId, challenge: data.challenge_id, exp: Date.now() + 120000
        });
        if (!sealed) return send({ ok: false, code: 5001 }, 500);
        responseCookies.push(formatSetCookie(PASSKEY_COOKIE, sealed, 120, true));
    }
    if (!account && result.json.code === 102 && data.two_fa_token) {
        return requireSecondFactor(env, request, origin, true, deviceId, data, responseCookies);
    }
    if (!account && data.stoken) {
        const built = await createSessionFromUpstream(env, data, deviceId, true);
        if (!built) return send({ ok: false, code: 5001 }, 500);
        responseCookies.push(built.cookie, ...[TWO_FA_COOKIE, QR_COOKIE, CHALLENGE_COOKIE, OAUTH_COOKIE].map(name => clearCookie(name, true)));
        return send({ ok: true, code: 0, data: {
            user: built.user, csrfToken: built.csrfToken, wsToken: built.wsToken, wsExpiresIn: built.wsExpiresIn,
            deviceId: built.deviceId, signalingUrl: getSignalOrigin(origin)
        } });
    }
    if (data.two_fa_token || data.stoken || data.ltoken) return send({ ok: false, code: 5001 }, 502);
    return send({ ok: true, code: 0, data });
}

async function handleWebApi(request, env, url) {
    const language = matchLanguage(request.headers.get("accept-language")?.split(/[,;]/, 1)[0]?.trim());
    if (language) env = Object.create(env, { [requestLanguage]: { value: language } });
    const signalingOrigin = getSignalingOrigin(env);
    const isSecure = url.protocol === "https:";
    const method = request.method.toUpperCase();
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/web-api/legal") {
        try {
            const result = await upstreamFetch(env, signalingOrigin, "/api/legal");
            if (result.ok && result.json?.ok) return jsonResponse(result.json, 200, signalingOrigin);
        } catch {}
        return jsonResponse({ ok: false, code: 5001 }, 503, signalingOrigin);
    }
    if (method === "GET" && /^\/web-api\/legal\/(terms|privacy|recipients|cross-border)$/.test(pathname)) {
        const target = new URL(pathname.replace("/web-api/", "/api/"), signalingOrigin);
        const hash = url.searchParams.get("v");
        if (/^[a-f0-9]{64}$/.test(hash || "")) target.searchParams.set("v", hash);
        return Response.redirect(target.href, 302);
    }

    const cookieKey = await getCookieAesKey(env);
    if (!cookieKey) {
        return jsonResponse({ ok: false, code: 5002 }, 503, signalingOrigin);
    }

    if (method === "POST" && !isSameOriginPost(request, url)) {
        return jsonResponse({ ok: false, code: 2001 }, 403, signalingOrigin);
    }

    const cookies = parseCookies(request);
    const agreementHeaders = {};
    if (method === "POST" && /^\/web-api\/auth\/(login(?:\/key|\/passkey\/(?:options|verify)|\/2fa\/(?:verify|email\/send-code|phone\/(?:options|request|status|cancel)))?|oauth\/start|qr\/prepare|recovery\/login\/(send-code|confirm))$/.test(pathname)) {
        for (const name of ["X-Osmium-Terms", "X-Osmium-Privacy"]) {
            const value = request.headers.get(name);
            if (!/^[0-9a-f]{64}$/.test(value || ""))
                return jsonResponse({ ok: false, code: 1016 }, 428, signalingOrigin);
            agreementHeaders[name] = value;
        }
    }

    if (method === "POST" && /^\/web-api\/(?:auth\/login\/(?:passkey\/(?:options|verify)|2fa\/phone\/(?:options|request|status|cancel))|account\/(?:passkeys\/(?:list|options|register|rename|remove)|2fa\/phone\/(?:status|disable)))$/.test(pathname)) {
        try {
            return await handleLoginFactor(request, env, url, cookies, signalingOrigin, agreementHeaders);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/providers" && method === "GET") {
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/oauth/providers?platform=web");
            if (!res.ok || !res.json?.ok) {
                return jsonResponse({ ok: false, code: res.json?.code || 5001 }, res.status || 502, signalingOrigin);
            }
            const data = res.json.data || {};
            return jsonResponse({
                ok: true,
                code: 0,
                data: {
                    passkeys: isSecure,
                    email_factor: isSecure,
                    google: Boolean(data.google),
                    github: Boolean(data.github),
                    microsoft: Boolean(data.microsoft),
                    apple: Boolean(data.apple),
                    qq: Boolean(data.qq),
                    wechat: Boolean(data.wechat),
                    providers: Array.isArray(data.providers) ? data.providers : []
                }
            }, 200, signalingOrigin);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/login" && method === "POST") {
        const body = await readJsonPayload(request, 8192);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const email = typeof body.email === "string" ? body.email.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!email || !password || email.length > 254 || password.length > 128) {
            return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        }
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...agreementHeaders },
                body: JSON.stringify({
                    email,
                    password,
                    device_id: dev.deviceId,
                    device_name: "Osmium Web",
                    os_version: "Web"
                })
            });
            if (res.json?.code === 102 && res.json?.data?.two_fa_token) {
                return requireSecondFactor(env, request, signalingOrigin, isSecure, dev.deviceId, res.json.data, setCookies);
            }
            if (res.status === 202 && res.json?.data?.challenge_id && res.json?.data?.challenge_secret) {
                const ch = res.json.data;
                const chSealed = await sealCookie(env, CHALLENGE_COOKIE, {
                    challengeId: String(ch.challenge_id),
                    challengeSecret: String(ch.challenge_secret),
                    deviceId: dev.deviceId,
                    kind: "login",
                    exp: Date.now() + PENDING_MAX_AGE_SEC * 1000
                });
                if (!chSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
                setCookies.push(formatSetCookie(CHALLENGE_COOKIE, chSealed, PENDING_MAX_AGE_SEC, isSecure));
                return jsonResponse({
                    ok: true,
                    code: res.json.code || 100,
                    data: {
                        challenge_id: String(ch.challenge_id),
                        captcha_url: appendWebModeToCaptchaUrl(ch.captcha_url),
                        expires_in: Number(ch.expires_in || 300)
                    }
                }, 202, signalingOrigin, setCookies);
            }
            if (res.ok && res.json?.ok && res.json?.data?.stoken) {
                const built = await createSessionFromUpstream(env, res.json.data, dev.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
                setCookies.push(built.cookie, clearCookie(QR_COOKIE, isSecure), clearCookie(TWO_FA_COOKIE, isSecure));
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, setCookies);
            }
            return jsonResponse({
                ok: false,
                code: res.json?.code || 2002,
                data: res.json?.data
            }, res.status || 400, signalingOrigin, setCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, setCookies);
        }
    }

    const sendLoginEmail = pathname === "/web-api/auth/login/2fa/email/send-code";
    if ((sendLoginEmail || pathname === "/web-api/auth/login/2fa/verify") && method === "POST") {
        const twoFa = await openCookie(env, TWO_FA_COOKIE, cookies[TWO_FA_COOKIE]);
        const device = await openCookie(env, DEVICE_COOKIE, cookies[DEVICE_COOKIE]);
        if (!twoFa?.twoFaToken || !device?.deviceId || device.deviceId !== twoFa.deviceId) {
            return jsonResponse({ ok: false, code: 3020 }, 410, signalingOrigin, [clearCookie(TWO_FA_COOKIE, isSecure)]);
        }
        const body = await readJsonPayload(request, 1024);
        const fields = sendLoginEmail ? [] : ["code", "factor"];
        if (!body || Object.keys(body).some(k => !fields.includes(k)) ||
            (body.factor !== undefined && body.factor !== "email" && body.factor !== "totp")) {
            return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        }
        const email = body.factor === "email";
        if ((sendLoginEmail || email) && !isSecure) return jsonResponse({ ok: false, code: 2001 }, 403, signalingOrigin);
        const payload = { two_fa_token: twoFa.twoFaToken };
        if (!sendLoginEmail) {
            const code = typeof body.code === "string" ? body.code.trim() : "";
            if (!/^\d{6}$/.test(code)) return jsonResponse({ ok: false, code: 1006 }, 400, signalingOrigin);
            payload.code = code;
            if (email) payload.factor = "email";
        }
        try {
            const endpoint = sendLoginEmail ? "/api/auth/login/2fa/email/send-code" : "/api/auth/login/2fa/verify";
            const res = await upstreamFetch(env, signalingOrigin, endpoint, {
                method: "POST",
                headers: { "Content-Type": "application/json", ...agreementHeaders },
                body: JSON.stringify(payload)
            });
            if (res.status === 202 && res.json?.data?.challenge_id && res.json?.data?.challenge_secret) {
                const ch = res.json.data;
                const chSealed = await sealCookie(env, CHALLENGE_COOKIE, {
                    challengeId: String(ch.challenge_id),
                    challengeSecret: String(ch.challenge_secret),
                    deviceId: twoFa.deviceId,
                    kind: sendLoginEmail ? "login_2fa_email" : "login_2fa",
                    twoFaToken: twoFa.twoFaToken,
                    exp: Math.min(twoFa.exp, Date.now() + PENDING_MAX_AGE_SEC * 1000)
                });
                if (!chSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
                return jsonResponse({
                    ok: true,
                    code: res.json.code || 100,
                    data: {
                        challenge_id: String(ch.challenge_id),
                        captcha_url: appendWebModeToCaptchaUrl(ch.captcha_url),
                        expires_in: Number(ch.expires_in || 300)
                    }
                }, 202, signalingOrigin, [formatSetCookie(CHALLENGE_COOKIE, chSealed, PENDING_MAX_AGE_SEC, isSecure)]);
            }
            if (sendLoginEmail && res.ok && res.json?.ok) return loginEmailResponse(res.json.data, signalingOrigin);
            if (res.ok && res.json?.ok && res.json?.data?.stoken) {
                const built = await createSessionFromUpstream(env, res.json.data, twoFa.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, [
                    built.cookie,
                    clearCookie(TWO_FA_COOKIE, isSecure),
                    clearCookie(QR_COOKIE, isSecure),
                    clearCookie(CHALLENGE_COOKIE, isSecure)
                ]);
            }
            const errCode = res.json?.code || (sendLoginEmail ? 5001 : 3019);
            const outCookies = errCode === 3020 || res.status === 410 ? [clearCookie(TWO_FA_COOKIE, isSecure)] : [];
            return jsonResponse({ ok: false, code: errCode }, res.status || 400, signalingOrigin, outCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/login/key" && method === "POST") {
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const loginKey = typeof body.login_key === "string" ? body.login_key.trim() : "";
        if (!loginKey || loginKey.length > 128) {
            return jsonResponse({ ok: false, code: 2019 }, 400, signalingOrigin);
        }
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/login/key", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...agreementHeaders },
                body: JSON.stringify({
                    login_key: loginKey,
                    device_id: dev.deviceId,
                    device_name: "Osmium Web",
                    os_version: "Web"
                })
            });
            if (res.json?.code === 102 && res.json?.data?.two_fa_token) {
                return requireSecondFactor(env, request, signalingOrigin, isSecure, dev.deviceId, res.json.data, setCookies);
            }
            if (res.status === 202 && res.json?.data?.challenge_id && res.json?.data?.challenge_secret) {
                const ch = res.json.data;
                const chSealed = await sealCookie(env, CHALLENGE_COOKIE, {
                    challengeId: String(ch.challenge_id),
                    challengeSecret: String(ch.challenge_secret),
                    deviceId: dev.deviceId,
                    kind: "login_key",
                    exp: Date.now() + PENDING_MAX_AGE_SEC * 1000
                });
                if (!chSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, setCookies);
                setCookies.push(formatSetCookie(CHALLENGE_COOKIE, chSealed, PENDING_MAX_AGE_SEC, isSecure));
                return jsonResponse({
                    ok: true,
                    code: res.json.code || 100,
                    data: {
                        challenge_id: String(ch.challenge_id),
                        captcha_url: appendWebModeToCaptchaUrl(ch.captcha_url),
                        expires_in: Number(ch.expires_in || 300)
                    }
                }, 202, signalingOrigin, setCookies);
            }
            if (res.ok && res.json?.ok && res.json?.data?.stoken) {
                const built = await createSessionFromUpstream(env, res.json.data, dev.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, setCookies);
                setCookies.push(built.cookie, clearCookie(QR_COOKIE, isSecure), clearCookie(TWO_FA_COOKIE, isSecure));
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, setCookies);
            }
            return jsonResponse({
                ok: false,
                code: res.json?.code || 2019
            }, res.status || 400, signalingOrigin, setCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, setCookies);
        }
    }

    if (pathname === "/web-api/auth/qr/prepare" && method === "POST") {
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        const prevQr = await openCookie(env, QR_COOKIE, cookies[QR_COOKIE]);
        if (prevQr && prevQr.qrId && prevQr.pollSecret) {
            try {
                await upstreamFetch(env, signalingOrigin, "/api/auth/qr/cancel", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-QR-Poll-Secret": prevQr.pollSecret
                    },
                    body: JSON.stringify({ qid: prevQr.qrId })
                });
            } catch {}
        }
        const verifier = "webqr." + randomBase64Url(32);
        const pending = await sealCookie(env, QR_SETUP_COOKIE, {
            deviceId: dev.deviceId, verifier, exp: Date.now() + QR_SETUP_MAX_AGE_SEC * 1000
        });
        if (!pending) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
        setCookies.push(formatSetCookie(QR_SETUP_COOKIE, pending, QR_SETUP_MAX_AGE_SEC, isSecure));
        return jsonResponse({
            ok: true, code: 0, data: { device_id: dev.deviceId, challenge: await qrChallenge(verifier) }
        }, 200, signalingOrigin, setCookies);
    }

    if (pathname === "/web-api/auth/qr/bind" && method === "POST") {
        const input = await readJsonPayload(request, 1024);
        const pending = await openCookie(env, QR_SETUP_COOKIE, cookies[QR_SETUP_COOKIE]);
        const device = await openCookie(env, DEVICE_COOKIE, cookies[DEVICE_COOKIE]);
        if (!pending?.verifier || pending.deviceId !== device?.deviceId ||
            !timingSafeEqual(input?.challenge, await qrChallenge(pending.verifier))) {
            return jsonResponse({ ok: false, code: 2001 }, 403, signalingOrigin);
        }
        const captcha = input.challenge_id !== undefined;
        const id = captcha ? input.challenge_id : input.qr_id;
        if (typeof id !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(id) || (captcha && input.qr_id !== undefined)) {
            return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        }
        const name = captcha ? CHALLENGE_COOKIE : QR_COOKIE;
        const binding = captcha
            ? { kind: "qr_create", challengeId: id, challengeSecret: pending.verifier }
            : { qrId: id, pollSecret: pending.verifier };
        const sealed = await sealCookie(env, name, {
            ...binding, deviceId: pending.deviceId, exp: Date.now() + PENDING_MAX_AGE_SEC * 1000
        });
        if (!sealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
        const setCookies = [clearCookie(QR_SETUP_COOKIE, isSecure), formatSetCookie(name, sealed, PENDING_MAX_AGE_SEC, isSecure)];
        if (captcha) setCookies.push(clearCookie(QR_COOKIE, isSecure));
        return jsonResponse({ ok: true, code: 0 }, 200, signalingOrigin, setCookies);
    }

    if (pathname === "/web-api/auth/qr/status" && method === "GET") {
        const qr = await openCookie(env, QR_COOKIE, cookies[QR_COOKIE]);
        if (!qr || !qr.qrId || !qr.pollSecret) {
            return jsonResponse({ ok: true, code: 0, data: { state: "expired", expires_in: 0 } }, 200, signalingOrigin, [clearCookie(QR_COOKIE, isSecure)]);
        }
        try {
            const res = await upstreamFetch(
                env,
                signalingOrigin,
                `/api/auth/qr/status?qid=${encodeURIComponent(qr.qrId)}`,
                {
                    method: "GET",
                    headers: { "X-QR-Poll-Secret": qr.pollSecret }
                }
            );
            if (!res.ok || !res.json?.ok) {
                const stCode = res.json?.code;
                if (stCode === 3016) {
                    return jsonResponse({ ok: true, code: 0, data: { state: "cancelled", expires_in: 0 } }, 200, signalingOrigin, [clearCookie(QR_COOKIE, isSecure)]);
                }
                if (res.status === 404 || res.status === 410 || stCode === 3011 || stCode === 3012) {
                    return jsonResponse({ ok: true, code: 0, data: { state: "expired", expires_in: 0 } }, 200, signalingOrigin, [clearCookie(QR_COOKIE, isSecure)]);
                }
                return jsonResponse({ ok: false, code: stCode || 5001 }, res.status || 502, signalingOrigin);
            }
            const d = res.json.data || {};
            const st = String(d.state || "expired");
            if (st === "confirmed" && d.session?.stoken) {
                const built = await createSessionFromUpstream(env, d.session, qr.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, [clearCookie(QR_COOKIE, isSecure)]);
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        state: "confirmed",
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, [built.cookie, clearCookie(QR_COOKIE, isSecure), clearCookie(TWO_FA_COOKIE, isSecure)]);
            }
            if (st === "expired" || st === "cancelled") {
                return jsonResponse({ ok: true, code: 0, data: { state: st, expires_in: 0 } }, 200, signalingOrigin, [clearCookie(QR_COOKIE, isSecure)]);
            }
            if (st === "awaiting_confirm") {
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        state: "awaiting_confirm",
                        username: String(d.username || ""),
                        avatar_data: sanitizeAvatarData(d.avatar_data),
                        expires_in: Number(d.expires_in || 0)
                    }
                }, 200, signalingOrigin);
            }
            return jsonResponse({
                ok: true,
                code: 0,
                data: {
                    state: st === "scanned" ? "scanned" : "pending",
                    expires_in: Number(d.expires_in || 0)
                }
            }, 200, signalingOrigin);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/qr/cancel" && method === "POST") {
        const qr = await openCookie(env, QR_COOKIE, cookies[QR_COOKIE]);
        const clr = clearCookie(QR_COOKIE, isSecure);
        if (qr && qr.qrId && qr.pollSecret) {
            try {
                await upstreamFetch(env, signalingOrigin, "/api/auth/qr/cancel", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-QR-Poll-Secret": qr.pollSecret
                    },
                    body: JSON.stringify({ qid: qr.qrId })
                });
            } catch {}
        }
        return jsonResponse({ ok: true, code: 0 }, 200, signalingOrigin, [clr]);
    }

    if (pathname === "/web-api/auth/challenge/status" && method === "GET") {
        const ch = await openCookie(env, CHALLENGE_COOKIE, cookies[CHALLENGE_COOKIE]);
        if (!ch || !ch.challengeId || !ch.challengeSecret) {
            return jsonResponse({ ok: false, code: 3001 }, 410, signalingOrigin, [clearCookie(CHALLENGE_COOKIE, isSecure)]);
        }
        const expectedChallenge = url.searchParams.get("challenge_id");
        if (expectedChallenge && expectedChallenge !== ch.challengeId) {
            return jsonResponse({ ok: false, code: 3001 }, 409, signalingOrigin);
        }
        if (ch.kind === "login_2fa" || ch.kind === "login_2fa_email") {
            const session = await openCookie(env, TWO_FA_COOKIE, cookies[TWO_FA_COOKIE]);
            if (!session || ch.deviceId !== session.deviceId || !timingSafeEqual(ch.twoFaToken, session.twoFaToken)) {
                return jsonResponse({ ok: false, code: 3020 }, 410, signalingOrigin, [clearCookie(CHALLENGE_COOKIE, isSecure)]);
            }
        }
        try {
            const res = await upstreamFetch(
                env,
                signalingOrigin,
                `/api/auth/challenge/status?challenge_id=${encodeURIComponent(ch.challengeId)}`,
                {
                    method: "GET",
                    headers: { "X-Challenge-Secret": ch.challengeSecret }
                }
            );
            if (res.json?.code === 101 || res.json?.data?.state === "pending") {
                return jsonResponse({ ok: true, code: 101, data: { state: "pending" } }, 200, signalingOrigin);
            }
            const clearCh = clearCookie(CHALLENGE_COOKIE, isSecure);
            if (ch.kind === "login_2fa_email" && res.ok && res.json?.ok) {
                return loginEmailResponse(res.json.data, signalingOrigin, [clearCh]);
            }
            if (res.json?.code === 102 && res.json?.data?.two_fa_token) {
                return requireSecondFactor(env, request, signalingOrigin, isSecure, ch.deviceId, res.json.data, [clearCh]);
            }
            if (ch.kind === "recovery_otp" && res.ok && res.json?.ok) {
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        state: "otp_sent",
                        delivery: res.json.data?.delivery
                    }
                }, 200, signalingOrigin, [clearCh]);
            }
            if (ch.kind === "qr_create" && res.ok && res.json?.ok && res.json?.data?.qr_id) {
                const d = res.json.data;
                const pollSecret = ch.challengeSecret.startsWith("webqr.") ? ch.challengeSecret : d.poll_secret;
                if (!pollSecret) return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, [clearCh]);
                const ttlSec = Math.max(30, Number(d.expires_in || 180));
                const qrSealed = await sealCookie(env, QR_COOKIE, {
                    qrId: String(d.qr_id),
                    pollSecret,
                    deviceId: ch.deviceId,
                    exp: Number(d.expires_at || Date.now() + ttlSec * 1000)
                });
                if (!qrSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, [clearCh]);
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        state: "qr_created",
                        qr_url: String(d.qr_url || ""),
                        expires_in: ttlSec,
                        expires_at: Number(d.expires_at || Date.now() + ttlSec * 1000),
                        poll_interval_ms: Number(d.poll_interval_ms || 1500)
                    }
                }, 200, signalingOrigin, [clearCh, formatSetCookie(QR_COOKIE, qrSealed, ttlSec + 30, isSecure)]);
            }
            if (res.ok && res.json?.ok && res.json?.data?.stoken) {
                const built = await createSessionFromUpstream(env, res.json.data, ch.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, [clearCh]);
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        state: "completed",
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, [clearCh, clearCookie(TWO_FA_COOKIE, isSecure), clearCookie(QR_COOKIE, isSecure), built.cookie]);
            }
            const errCode = res.json?.code || (res.status >= 500 ? 5001 : 2002);
            const outCookies = [clearCh];
            if (errCode === 3020) outCookies.push(clearCookie(TWO_FA_COOKIE, isSecure));
            if (ch.kind === "recovery_otp" && (errCode === 3021 || errCode === 3022)) {
                outCookies.push(clearCookie(RECOVERY_COOKIE, isSecure));
            }
            return jsonResponse({
                ok: false,
                code: errCode,
                data: res.json?.data
            }, res.status || 400, signalingOrigin, outCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/oauth/start" && method === "POST") {
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const provider = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : "";
        if (!["google", "github", "microsoft", "apple", "qq", "wechat"].includes(provider)) {
            return jsonResponse({ ok: false, code: 1014 }, 400, signalingOrigin);
        }
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/oauth/start", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...agreementHeaders },
                body: JSON.stringify({
                    provider,
                    platform: "web",
                    device_id: dev.deviceId,
                    device_name: "Osmium Web",
                    os_version: "Web"
                })
            });
            if (!res.ok || !res.json?.ok || !res.json?.data?.state || !res.json?.data?.poll_secret) {
                return jsonResponse({ ok: false, code: res.json?.code || 5001 }, res.status || 502, signalingOrigin, setCookies);
            }
            const d = res.json.data;
            const oaSealed = await sealCookie(env, OAUTH_COOKIE, {
                language: matchLanguage(body.language),
                state: String(d.state),
                pollSecret: String(d.poll_secret),
                provider,
                deviceId: dev.deviceId,
                exp: Date.now() + PENDING_MAX_AGE_SEC * 1000
            });
            if (!oaSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, setCookies);
            setCookies.push(formatSetCookie(OAUTH_COOKIE, oaSealed, PENDING_MAX_AGE_SEC, isSecure));
            return jsonResponse({
                ok: true,
                code: 0,
                data: {
                    provider,
                    authorize_url: String(d.authorize_url || ""),
                    expires_in: Number(d.expires_in || 300),
                    poll_interval_ms: Number(d.poll_interval_ms || 1200)
                }
            }, 200, signalingOrigin, setCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, setCookies);
        }
    }

    if (pathname === "/web-api/auth/oauth/callback" && method === "GET") {
        const state = (url.searchParams.get("state") || "").trim();
        const fc = (url.searchParams.get("fc") || "").trim();
        const oa = await openCookie(env, OAUTH_COOKIE, cookies[OAUTH_COOKIE]);
        const valid = Boolean(
            oa &&
            typeof oa.state === "string" &&
            oa.state === state &&
            fc.length >= 16 &&
            fc.length <= 128 &&
            /^[a-zA-Z0-9_-]+$/.test(fc)
        );
        const nonce = randomBase64Url(16);
        const headers = new Headers({
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store, no-cache, must-revalidate, private",
            "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
            "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
            "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`
        });
        const language = matchLanguage(oa?.language) ||
            request.headers.get("accept-language")?.split(",").map(value => matchLanguage(value.split(";")[0].trim())).find(Boolean) || "en-US";
        const [denied, retry, authorized, returning] = authorization[language];
        if (!valid) {
            const errHtml = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${denied} - Osmium Web</title><style nonce="${nonce}">body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#111315;color:#f3f5f8;text-align:center;padding:24px}</style></head><body><main><h2>${denied}</h2><p>${retry}</p></main></body></html>`;
            return new Response(errHtml, { status: 403, headers });
        }
        const remainingMs = typeof oa.exp === "number" ? Math.max(60000, oa.exp - Date.now()) : 300000;
        const sealed = await sealCookie(env, OAUTH_COOKIE, {
            ...oa,
            finishCode: fc
        });
        if (sealed) {
            headers.append("Set-Cookie", formatSetCookie(OAUTH_COOKIE, sealed, Math.floor(remainingMs / 1000), isSecure));
        }
        const safePayload = JSON.stringify({ type: "osmium-oauth-done", state, ok: true }).replace(/</g, "\\u003c");
        const okHtml = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${authorized} - Osmium Web</title><style nonce="${nonce}">body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#111315;color:#f3f5f8;text-align:center;padding:24px}</style></head><body><main><h2>${authorized}</h2><p>${returning}</p></main><script nonce="${nonce}">(function(){try{if(window.opener){window.opener.postMessage(${safePayload},window.location.origin);}}catch(_){}setTimeout(function(){try{window.close();}catch(_){}},350);})();</script></body></html>`;
        return new Response(okHtml, { status: 200, headers });
    }

    if (pathname === "/web-api/auth/oauth/status" && method === "GET") {
        const oa = await openCookie(env, OAUTH_COOKIE, cookies[OAUTH_COOKIE]);
        if (!oa || !oa.state || !oa.pollSecret) {
            return jsonResponse({ ok: false, code: 3017 }, 410, signalingOrigin, [clearCookie(OAUTH_COOKIE, isSecure)]);
        }
        try {
            const oauthHeaders = { "X-OAuth-Secret": oa.pollSecret };
            if (typeof oa.finishCode === "string" && oa.finishCode) {
                oauthHeaders["X-OAuth-Finish-Code"] = oa.finishCode;
            }
            const res = await upstreamFetch(
                env,
                signalingOrigin,
                `/api/auth/oauth/status?state=${encodeURIComponent(oa.state)}`,
                {
                    method: "GET",
                    headers: oauthHeaders
                }
            );
            if (res.ok && res.json?.ok && res.json?.data?.state === "pending") {
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: { state: "pending", expires_in: Number(res.json.data.expires_in || 60) }
                }, 200, signalingOrigin);
            }
            const clearOa = clearCookie(OAUTH_COOKIE, isSecure);
            if (
                res.ok &&
                res.json?.ok &&
                (res.json?.code === 102 || res.json?.data?.state === "two_fa_required") &&
                res.json?.data?.two_fa_token
            ) {
                return requireSecondFactor(env, request, signalingOrigin, isSecure, oa.deviceId, res.json.data, [clearOa]);
            }
            if (res.ok && res.json?.ok && res.json?.data?.state === "completed" && res.json?.data?.session?.stoken) {
                const built = await createSessionFromUpstream(env, res.json.data.session, oa.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, [clearOa]);
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        state: "completed",
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, [clearOa, clearCookie(TWO_FA_COOKIE, isSecure), clearCookie(QR_COOKIE, isSecure), built.cookie]);
            }
            return jsonResponse({
                ok: false,
                code: res.json?.code || 3018
            }, res.status || 400, signalingOrigin, [clearOa]);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/oauth/cancel" && method === "POST") {
        const oa = await openCookie(env, OAUTH_COOKIE, cookies[OAUTH_COOKIE]);
        const clearOa = clearCookie(OAUTH_COOKIE, isSecure);
        if (oa && oa.state && oa.pollSecret) {
            try {
                await upstreamFetch(env, signalingOrigin, "/api/auth/oauth/cancel", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-OAuth-Secret": oa.pollSecret
                    },
                    body: JSON.stringify({ state: oa.state })
                });
            } catch {}
        }
        return jsonResponse({ ok: true, code: 0 }, 200, signalingOrigin, [clearOa]);
    }

    if (pathname === "/web-api/auth/recovery/lookup" && method === "POST") {
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const email = typeof body.email === "string" ? body.email.trim() : "";
        if (!email || email.length > 254 || !email.includes("@")) {
            return jsonResponse({ ok: false, code: 1004 }, 400, signalingOrigin);
        }
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/recovery/lookup", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email })
            });
            if (!res.ok || !res.json?.ok || !res.json?.data?.recovery_token || !Array.isArray(res.json?.data?.channels)) {
                return jsonResponse({ ok: false, code: res.json?.code || 5001 }, res.status || 400, signalingOrigin);
            }
            const d = res.json.data;
            const ttlSec = Math.max(60, Math.min(900, Number(d.expires_in || PENDING_MAX_AGE_SEC)));
            const channels = d.channels
                .filter((c) => c && (c.channel === "primary" || c.channel === "recovery") && typeof c.masked === "string")
                .map((c) => ({ channel: c.channel, masked: c.masked }));
            const recSealed = await sealCookie(env, RECOVERY_COOKIE, {
                recoveryToken: String(d.recovery_token),
                channels,
                exp: Date.now() + ttlSec * 1000
            });
            if (!recSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin);
            return jsonResponse({
                ok: true,
                code: 0,
                data: { channels, expires_in: ttlSec }
            }, 200, signalingOrigin, [formatSetCookie(RECOVERY_COOKIE, recSealed, ttlSec, isSecure)]);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/recovery/reset/send-code" && method === "POST") {
        const rec = await openCookie(env, RECOVERY_COOKIE, cookies[RECOVERY_COOKIE]);
        if (!rec || !rec.recoveryToken) {
            return jsonResponse({ ok: false, code: 3021 }, 410, signalingOrigin, [clearCookie(RECOVERY_COOKIE, isSecure)]);
        }
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const channel = typeof body.channel === "string" ? body.channel.trim().toLowerCase() : "primary";
        const confirmEmail = typeof body.confirm_email === "string" ? body.confirm_email.trim() : "";
        if ((channel !== "primary" && channel !== "recovery") || !confirmEmail || confirmEmail.length > 254 || !confirmEmail.includes("@")) {
            return jsonResponse({ ok: false, code: 1004 }, 400, signalingOrigin);
        }
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/reset-password/send-code", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    recovery_token: rec.recoveryToken,
                    channel,
                    confirm_email: confirmEmail
                })
            });
            if (res.status === 202 && res.json?.data?.challenge_id && res.json?.data?.challenge_secret) {
                const ch = res.json.data;
                const chSealed = await sealCookie(env, CHALLENGE_COOKIE, {
                    challengeId: String(ch.challenge_id),
                    challengeSecret: String(ch.challenge_secret),
                    deviceId: dev.deviceId,
                    kind: "recovery_otp",
                    exp: Date.now() + PENDING_MAX_AGE_SEC * 1000
                });
                if (!chSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, setCookies);
                setCookies.push(formatSetCookie(CHALLENGE_COOKIE, chSealed, PENDING_MAX_AGE_SEC, isSecure));
                return jsonResponse({
                    ok: true,
                    code: res.json.code || 100,
                    data: {
                        challenge_id: String(ch.challenge_id),
                        captcha_url: appendWebModeToCaptchaUrl(ch.captcha_url),
                        expires_in: Number(ch.expires_in || 300)
                    }
                }, 202, signalingOrigin, setCookies);
            }
            if (res.ok && res.json?.ok && res.json.data?.purpose === "reset") {
                return jsonResponse({ ok: true, code: 0, data: { state: "otp_sent", delivery: res.json.data.delivery } },
                    200, signalingOrigin, setCookies);
            }
            const errCode = res.json?.code || 5001;
            if (errCode === 3021 || errCode === 3022) {
                setCookies.push(clearCookie(RECOVERY_COOKIE, isSecure));
            }
            return jsonResponse({ ok: false, code: errCode, data: res.json?.data }, res.status || 400, signalingOrigin, setCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, setCookies);
        }
    }

    if (pathname === "/web-api/auth/recovery/reset/confirm" && method === "POST") {
        const rec = await openCookie(env, RECOVERY_COOKIE, cookies[RECOVERY_COOKIE]);
        if (!rec || !rec.recoveryToken) {
            return jsonResponse({ ok: false, code: 3021 }, 410, signalingOrigin, [clearCookie(RECOVERY_COOKIE, isSecure)]);
        }
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const channel = typeof body.channel === "string" ? body.channel.trim().toLowerCase() : "primary";
        const confirmEmail = typeof body.confirm_email === "string" ? body.confirm_email.trim() : "";
        const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
        const newPassword = typeof body.new_password === "string" ? body.new_password : "";
        if ((channel !== "primary" && channel !== "recovery") || !confirmEmail || !/^\d{6}$/.test(code) || newPassword.length < 8 || newPassword.length > 128) {
            return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        }
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/reset-password/confirm", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    recovery_token: rec.recoveryToken,
                    channel,
                    confirm_email: confirmEmail,
                    code,
                    new_password: newPassword
                })
            });
            if (res.ok && res.json?.ok) {
                return jsonResponse({ ok: true, code: 0, data: { reset: true } }, 200, signalingOrigin, [
                    clearCookie(RECOVERY_COOKIE, isSecure),
                    clearCookie(CHALLENGE_COOKIE, isSecure)
                ]);
            }
            const errCode = res.json?.code || 5001;
            const outCookies = errCode === 3021 ? [clearCookie(RECOVERY_COOKIE, isSecure)] : [];
            return jsonResponse({ ok: false, code: errCode, data: res.json?.data }, res.status || 400, signalingOrigin, outCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin);
        }
    }

    if (pathname === "/web-api/auth/recovery/login/send-code" && method === "POST") {
        const rec = await openCookie(env, RECOVERY_COOKIE, cookies[RECOVERY_COOKIE]);
        if (!rec || !rec.recoveryToken) {
            return jsonResponse({ ok: false, code: 3021 }, 410, signalingOrigin, [clearCookie(RECOVERY_COOKIE, isSecure)]);
        }
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const confirmEmail = typeof body.confirm_email === "string" ? body.confirm_email.trim() : "";
        if (!confirmEmail || confirmEmail.length > 254 || !confirmEmail.includes("@")) {
            return jsonResponse({ ok: false, code: 1004 }, 400, signalingOrigin);
        }
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/recovery-login/send-code", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...agreementHeaders },
                body: JSON.stringify({
                    recovery_token: rec.recoveryToken,
                    confirm_email: confirmEmail
                })
            });
            if (res.status === 202 && res.json?.data?.challenge_id && res.json?.data?.challenge_secret) {
                const ch = res.json.data;
                const chSealed = await sealCookie(env, CHALLENGE_COOKIE, {
                    challengeId: String(ch.challenge_id),
                    challengeSecret: String(ch.challenge_secret),
                    deviceId: dev.deviceId,
                    kind: "recovery_otp",
                    exp: Date.now() + PENDING_MAX_AGE_SEC * 1000
                });
                if (!chSealed) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, setCookies);
                setCookies.push(formatSetCookie(CHALLENGE_COOKIE, chSealed, PENDING_MAX_AGE_SEC, isSecure));
                return jsonResponse({
                    ok: true,
                    code: res.json.code || 100,
                    data: {
                        challenge_id: String(ch.challenge_id),
                        captcha_url: appendWebModeToCaptchaUrl(ch.captcha_url),
                        expires_in: Number(ch.expires_in || 300)
                    }
                }, 202, signalingOrigin, setCookies);
            }
            if (res.ok && res.json?.ok && res.json.data?.purpose === "recovery_login") {
                return jsonResponse({ ok: true, code: 0, data: { state: "otp_sent", delivery: res.json.data.delivery } },
                    200, signalingOrigin, setCookies);
            }
            const errCode = res.json?.code || 5001;
            if (errCode === 3021 || errCode === 3022) {
                setCookies.push(clearCookie(RECOVERY_COOKIE, isSecure));
            }
            return jsonResponse({ ok: false, code: errCode, data: res.json?.data }, res.status || 400, signalingOrigin, setCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, setCookies);
        }
    }

    if (pathname === "/web-api/auth/recovery/login/confirm" && method === "POST") {
        const rec = await openCookie(env, RECOVERY_COOKIE, cookies[RECOVERY_COOKIE]);
        if (!rec || !rec.recoveryToken) {
            return jsonResponse({ ok: false, code: 3021 }, 410, signalingOrigin, [clearCookie(RECOVERY_COOKIE, isSecure)]);
        }
        const body = await readJsonPayload(request, 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const confirmEmail = typeof body.confirm_email === "string" ? body.confirm_email.trim() : "";
        const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
        if (!confirmEmail || !/^\d{6}$/.test(code)) {
            return jsonResponse({ ok: false, code: 1006 }, 400, signalingOrigin);
        }
        const dev = await ensureDeviceId(env, cookies, isSecure);
        const setCookies = dev.setCookie ? [dev.setCookie] : [];
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/auth/recovery-login/confirm", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...agreementHeaders },
                body: JSON.stringify({
                    recovery_token: rec.recoveryToken,
                    confirm_email: confirmEmail,
                    code,
                    device_id: dev.deviceId,
                    device_name: "Osmium Web",
                    os_version: "Web"
                })
            });
            if (res.json?.code === 102 && res.json?.data?.two_fa_token) {
                return requireSecondFactor(env, request, signalingOrigin, isSecure, dev.deviceId, res.json.data,
                    [...setCookies, clearCookie(RECOVERY_COOKIE, isSecure), clearCookie(CHALLENGE_COOKIE, isSecure)]);
            }
            if (res.ok && res.json?.ok && res.json?.data?.stoken) {
                const built = await createSessionFromUpstream(env, res.json.data, dev.deviceId, isSecure);
                if (!built) return jsonResponse({ ok: false, code: 5001 }, 500, signalingOrigin, setCookies);
                setCookies.push(
                    built.cookie,
                    clearCookie(RECOVERY_COOKIE, isSecure),
                    clearCookie(CHALLENGE_COOKIE, isSecure),
                    clearCookie(QR_COOKIE, isSecure),
                    clearCookie(TWO_FA_COOKIE, isSecure)
                );
                return jsonResponse({
                    ok: true,
                    code: 0,
                    data: {
                        user: built.user,
                        csrfToken: built.csrfToken,
                        wsToken: built.wsToken,
                        wsExpiresIn: built.wsExpiresIn,
                        deviceId: built.deviceId,
                        signalingUrl: getSignalOrigin(signalingOrigin)
                    }
                }, 200, signalingOrigin, setCookies);
            }
            const errCode = res.json?.code || 5001;
            if (errCode === 3021) setCookies.push(clearCookie(RECOVERY_COOKIE, isSecure));
            return jsonResponse({ ok: false, code: errCode, data: res.json?.data }, res.status || 400, signalingOrigin, setCookies);
        } catch {
            return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin, setCookies);
        }
    }

    if (pathname === "/web-api/session" && method === "GET") {
        const force = url.searchParams.get("refresh") === "1";
        const active = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, force);
        if (!active.ok) {
            if (active.upstreamError) {
                return jsonResponse({ ok: false, code: active.code || 5001 }, active.status || 502, signalingOrigin);
            }
            return jsonResponse({ ok: false, code: 2001, data: { signalingUrl: getSignalOrigin(signalingOrigin) } },
                401, signalingOrigin, active.clearCookie ? [active.clearCookie] : []);
        }
        const outCookies = active.rotatedCookie ? [active.rotatedCookie] : [];
        let user = active.user;
        let wsToken = active.ltoken;
        let wsExpiresIn = active.wsExpiresIn || Math.max(60, Math.floor((active.sess.ltokenExp - Date.now()) / 1000));
        if (!user) {
            const stRes = await upstreamFetch(env, signalingOrigin, "/api/account/status", {
                method: "GET",
                headers: { "X-LToken": wsToken }
            });
            if (stRes.ok && stRes.json?.ok && stRes.json?.data) {
                user = extractPublicUser(stRes.json.data);
            } else {
                const refreshed = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, true);
                if (!refreshed.ok) {
                    return jsonResponse({ ok: false, code: 2001 }, 401, signalingOrigin, refreshed.clearCookie ? [refreshed.clearCookie] : []);
                }
                user = refreshed.user;
                wsToken = refreshed.ltoken;
                wsExpiresIn = refreshed.wsExpiresIn || 900;
                if (refreshed.rotatedCookie) outCookies.push(refreshed.rotatedCookie);
            }
        }
        return jsonResponse({
            ok: true,
            code: 0,
            data: {
                user,
                passkeys: isSecure,
                csrfToken: active.sess.csrfToken,
                wsToken,
                wsExpiresIn,
                deviceId: active.sess.deviceId,
                signalingUrl: getSignalOrigin(signalingOrigin)
            }
        }, 200, signalingOrigin, outCookies);
    }

    if (pathname === "/web-api/auth/logout" && method === "POST") {
        const active = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, false);
        const clearAll = [
            clearCookie(SESSION_COOKIE, isSecure),
            clearCookie(PASSKEY_COOKIE, true),
            clearCookie(CHALLENGE_COOKIE, isSecure),
            clearCookie(OAUTH_COOKIE, isSecure),
            clearCookie(QR_COOKIE, isSecure),
            clearCookie(TWO_FA_COOKIE, isSecure),
            clearCookie(RECOVERY_COOKIE, isSecure)
        ];
        if (!active.ok) {
            return jsonResponse({ ok: true, code: 0 }, 200, signalingOrigin, clearAll);
        }
        const csrfHeader = (request.headers.get("X-CSRF-Token") || "").trim();
        if (!timingSafeEqual(csrfHeader, active.sess.csrfToken)) {
            return jsonResponse({ ok: false, code: 2001 }, 403, signalingOrigin);
        }
        try {
            await upstreamFetch(env, signalingOrigin, "/api/auth/logout", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-LToken": active.ltoken
                },
                body: JSON.stringify({
                    revoke_stoken: false,
                    device_id: active.sess.deviceId
                })
            });
        } catch {}
        return jsonResponse({ ok: true, code: 0 }, 200, signalingOrigin, clearAll);
    }

    if (pathname === "/web-api/shortcuts" && (method === "GET" || method === "POST")) {
        const active = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, false);
        if (!active.ok) return jsonResponse({ ok: false, code: 2001 }, 401, signalingOrigin, active.clearCookie ? [active.clearCookie] : []);
        if (method === "POST" && !timingSafeEqual((request.headers.get("X-CSRF-Token") || "").trim(), active.sess.csrfToken))
            return jsonResponse({ ok: false, code: 2001 }, 403, signalingOrigin);
        const body = method === "POST" ? await readJsonPayload(request, 16384) : null;
        if (method === "POST" && !body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        try {
            const res = await upstreamFetch(env, signalingOrigin, "/api/account/web-shortcuts", {
                method, headers: { "X-LToken": active.ltoken, ...(body ? { "Content-Type": "application/json" } : {}) },
                ...(body ? { body: JSON.stringify(body) } : {})
            });
            return jsonResponse(res.json || { ok: false, code: 5001 }, res.status || 502, signalingOrigin,
                active.rotatedCookie ? [active.rotatedCookie] : []);
        } catch { return jsonResponse({ ok: false, code: 5001 }, 502, signalingOrigin); }
    }

    if (pathname === "/web-api/devices" && method === "GET") {
        const active = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, false);
        if (!active.ok) {
            return jsonResponse({ ok: false, code: 2001 }, 401, signalingOrigin, active.clearCookie ? [active.clearCookie] : []);
        }
        const outCookies = active.rotatedCookie ? [active.rotatedCookie] : [];
        let res = await upstreamFetch(env, signalingOrigin, "/api/account/devices", {
            method: "GET",
            headers: { "X-LToken": active.ltoken }
        });
        if (res.status === 401 || res.status === 403) {
            const refreshed = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, true);
            if (!refreshed.ok) {
                return jsonResponse({ ok: false, code: 2001 }, 401, signalingOrigin, refreshed.clearCookie ? [refreshed.clearCookie] : []);
            }
            if (refreshed.rotatedCookie) outCookies.push(refreshed.rotatedCookie);
            res = await upstreamFetch(env, signalingOrigin, "/api/account/devices", {
                method: "GET",
                headers: { "X-LToken": refreshed.ltoken }
            });
        }
        if (!res.ok || !res.json?.ok) {
            return jsonResponse({ ok: false, code: res.json?.code || 5001 }, res.status || 502, signalingOrigin, outCookies);
        }
        return jsonResponse({
            ok: true,
            code: 0,
            data: res.json.data
        }, 200, signalingOrigin, outCookies);
    }

    const isDeviceUpdate = pathname === "/web-api/devices/update";
    if ((pathname === "/web-api/devices/power" || isDeviceUpdate) && method === "POST") {
        const active = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, false);
        if (!active.ok) {
            return jsonResponse({ ok: false, code: 2001 }, 401, signalingOrigin, active.clearCookie ? [active.clearCookie] : []);
        }
        const csrfHeader = (request.headers.get("X-CSRF-Token") || "").trim();
        if (!timingSafeEqual(csrfHeader, active.sess.csrfToken)) {
            return jsonResponse({ ok: false, code: 2001 }, 403, signalingOrigin);
        }
        const body = await readJsonPayload(request, isDeviceUpdate ? 512 : 4096);
        if (!body) return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        const targetId = typeof body.device_id === "string" ? body.device_id.replace(/\s+/g, "") : "";
        const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
        const validOperation = isDeviceUpdate ? Object.keys(body).length === 1 : ["wake", "shutdown", "restart"].includes(action);
        if (!/^\d{6,12}$/.test(targetId) || !validOperation) {
            return jsonResponse({ ok: false, code: 1001 }, 400, signalingOrigin);
        }
        const outCookies = active.rotatedCookie ? [active.rotatedCookie] : [];
        const apiPath = isDeviceUpdate ? "/api/account/devices/update" : "/api/account/devices/power";
        const payload = isDeviceUpdate ? { device_id: targetId } : { device_id: targetId, action };
        const send = (ltoken) => upstreamFetch(env, signalingOrigin, apiPath, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-LToken": ltoken
            },
            body: JSON.stringify(payload),
            timeoutMs: isDeviceUpdate ? 20_000 : undefined
        });
        let res = await send(active.ltoken);
        if (res.status === 401 || res.status === 403) {
            if (res.json?.code === 2001) {
                const refreshed = await resolveActiveSession(env, cookies, signalingOrigin, isSecure, true);
                if (refreshed.ok) {
                    if (refreshed.rotatedCookie) outCookies.push(refreshed.rotatedCookie);
                    res = await send(refreshed.ltoken);
                }
            }
        }
        return jsonResponse(
            res.json || { ok: false, code: 5001 },
            res.status || 502,
            signalingOrigin,
            outCookies
        );
    }

    return jsonResponse({ ok: false, code: 1013 }, 404, signalingOrigin);
}

export default {
    async fetch(request, env) {
        const tlsVer = request.cf?.tlsVersion;
        if (typeof tlsVer === "string" && tlsVer && tlsVer !== "TLSv1.2" && tlsVer !== "TLSv1.3") {
            return new Response("TLS 1.2 or higher is required.", {
                status: 426,
                headers: { "Content-Type": "text/plain; charset=utf-8" }
            });
        }
        const url = new URL(request.url);
        const signalingOrigin = getSignalingOrigin(env);

        if (url.pathname.startsWith("/web-api/")) {
            return handleWebApi(request, env, url);
        }

        if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response(null, {
                status: 405,
                headers: baseSecurityHeaders(signalingOrigin)
            });
        }

        const assetResp = await env.ASSETS.fetch(request);
        const headers = new Headers(assetResp.headers);
        const sec = baseSecurityHeaders(signalingOrigin);
        for (const [k, v] of Object.entries(sec)) {
            headers.set(k, v);
        }
        if (/^\/app\.[a-f0-9]{10}\.(?:js|css)$/.test(url.pathname)) {
            headers.set("Cache-Control", "public, max-age=31536000, immutable");
        } else if (
            url.pathname === "/" ||
            url.pathname.endsWith(".html") ||
            url.pathname.endsWith(".js") ||
            url.pathname.endsWith(".css")
        ) {
            headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
            headers.set("Pragma", "no-cache");
        } else {
            headers.set("Cache-Control", "public, max-age=86400");
        }
        return new Response(assetResp.body, {
            status: assetResp.status,
            statusText: assetResp.statusText,
            headers
        });
    }
};
