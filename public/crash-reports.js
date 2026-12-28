import { DEFAULT_SIGNALING_URL, WEB_CLIENT_VERSION } from "../src/web-config.js";

const preference = "osmium-web-crashes-v1";
const database = "osmium-crash-queue-v1";
const secretText = /-----BEGIN [^\r\n]{0,60}PRIVATE KEY-----[\s\S]*|(?:authorization|set-cookie|cookie|x-ltoken|x-stoken|x-feedback-ticket|password|passwd|pwd|[ls]?token|(?:access|refresh|id)[_-]?token|api[_-]?key|client[_-]?secret|secret|otp|验证码|密码)["'\s]*[:=][^\r\n]*|\b(?:bearer|basic)\s+\S+|(?:gh[pousr]|github_pat|sk_live|sk_test)_[\w-]+|[a-zA-Z0-9_+/=-]{32,}|\b(?:https?|wss?|ftp|file):\/\/[^\s<>"']*|[^\s@<>"']{1,256}@[^\s@<>"']+|(?:[a-z]:[\\/]|\\\\|\/(?:home|Users|data|private|var|tmp|storage|mnt|root|etc|opt|Volumes)\/)[^"'\r\n]*|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-f0-9]{0,4}:){2,7}[a-f0-9]{0,4}|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gi;
const unsafeSymbol = /[0-9a-f]{24,}|\d{9,}|(?:\d+\.){3}\d+|(?:gh[pousr]|github_pat|sk_live|sk_test)_/i;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const now = () => Math.floor(Date.now() / 1000);
const hex = input => Array.from(new Uint8Array(input), byte => byte.toString(16).padStart(2, "0")).join("");
const digest = async bytes => hex(await crypto.subtle.digest("SHA-256", bytes));

function message(raw) {
    const clean = String(raw || "").slice(0, 4096).replace(secretText, "[redacted]");
    const bytes = new Uint8Array(4096);
    const { written } = encoder.encodeInto(clean, bytes);
    return decoder.decode(bytes.subarray(0, written));
}

function symbol(raw) {
    const value = String(raw || "").slice(0, 110).replace(/[^\w.$+]/g, "_");
    return /^[A-Za-z_$]/.test(value) && !unsafeSymbol.test(value) ? value : "Error";
}

function exception(event, stage) {
    const reason = stage === "promise" ? event.reason : event.error;
    if (reason?.name === "AbortError") return null;
    if (!event.isTrusted || (!reason && !event.message)) return null;
    const stack = String(reason?.stack || "").slice(0, 24000);
    if (stage === "browser" && event.filename && !event.filename.startsWith(location.origin + "/")) return null;
    if (stage === "promise" && stack && !stack.includes(location.origin + "/")) return null;
    const frames = [];
    for (const raw of stack.split("\n").slice(0, 60)) {
        const index = raw.indexOf(location.origin + "/");
        if (index < 0) continue;
        const point = /:(\d{1,7})(?::(\d{1,6}))?\)?$/.exec(raw.trim());
        const fn = raw.slice(0, index).trim().replace(/^at\s+/, "").replace(/[\s(@]+$/, "");
        const locationSuffix = point ? ":" + point[1] + (point[2] ? ":" + point[2] : "") : "";
        frames.push((fn ? symbol(fn) : "anonymous") + locationSuffix);
        if (frames.length === 24) break;
    }
    if (!frames.length && event.lineno > 0 && event.lineno < 10000000) frames.push("anonymous:" + event.lineno);
    const causes = [];
    let inner = reason?.cause;
    while (inner && causes.length < 4) {
        causes.push(symbol(inner.name));
        inner = inner.cause;
    }
    const text = reason?.message ?? (typeof reason === "string" ? reason : event.message);
    if (!text && !frames.length) return null;
    return {
        id: hex(crypto.getRandomValues(new Uint8Array(16))), at: now(), release: WEB_CLIENT_VERSION,
        level: "error", stage, type: symbol(reason?.name), message: message(text), frames, causes
    };
}

function openQueue() {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open(database, 1);
        open.onupgradeneeded = () => {
            open.result.createObjectStore("events", { keyPath: "id" });
            open.result.createObjectStore("keys");
        };
        open.onsuccess = () => {
            const db = open.result;
            db.onversionchange = () => db.close();
            resolve(db);
        };
        open.onerror = open.onblocked = () => reject(new Error("storage"));
    });
}

function transaction(db, stores, mode, run) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(stores, mode);
        let result;
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(new Error("storage"));
        run(tx, value => { result = value; });
    });
}

async function unlock(db) {
    const existing = await transaction(db, "keys", "readonly", (tx, done) => {
        const read = tx.objectStore("keys").get("key");
        read.onsuccess = () => done(read.result);
    });
    if (existing) return existing;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    return transaction(db, "keys", "readwrite", (tx, done) => {
        const store = tx.objectStore("keys");
        const read = store.get("key");
        read.onsuccess = () => {
            if (!read.result) store.put(key, "key");
            done(read.result || key);
        };
    });
}

const remove = (db, ids) => transaction(db, "events", "readwrite", tx => {
    const store = tx.objectStore("events");
    for (const id of ids) store.delete(id);
});

async function restore(db, key, owner) {
    const all = await transaction(db, "events", "readonly", (tx, done) => {
        const request = tx.objectStore("events").getAll(null, 80);
        request.onsuccess = () => done(request.result);
    });
    const events = [], stale = [];
    all.sort((left, right) => right.at - left.at);
    for (const entry of all) {
        if (entry.at < now() - 604800 || entry.owner !== owner || events.length >= 24) {
            stale.push(entry.id);
            continue;
        }
        try {
            const data = await crypto.subtle.decrypt({
                name: "AES-GCM", iv: entry.iv, additionalData: encoder.encode(owner)
            }, key, entry.data);
            const event = JSON.parse(decoder.decode(data));
            if (event.id === entry.id && event.at === entry.at) events.unshift(event);
            else stale.push(entry.id);
        } catch { stale.push(entry.id); }
    }
    if (stale.length) await remove(db, stale);
    return events;
}

function persist(db, key, owner, event, active, dropped) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(owner) },
        key, encoder.encode(JSON.stringify(event))).then(data => {
        if (!active()) return;
        return transaction(db, "events", "readwrite", tx => {
            const store = tx.objectStore("events");
            store.put({ id: event.id, at: event.at, owner, iv, data });
            for (const id of dropped) store.delete(id);
        });
    });
}

export function installCrashReports(state) {
    const supported = location.origin === "https://web.osmium.org.cn" && Boolean(globalThis.crypto?.subtle);
    const toggle = document.getElementById("set-crash-reporting");
    let enabled = true, active = null, timer = 0, minute = 0, count = 0, capturing = false;
    try { enabled = localStorage.getItem(preference) !== "off"; } catch {}
    const account = () => {
        if (!supported || !enabled || !state.user?.user_id || state.user.locked ||
            !state.wsToken || state.signalingUrl.replace(/\/+$/, "") !== DEFAULT_SIGNALING_URL) return "";
        return state.user.user_id.toLowerCase();
    };
    const current = session => session === active && session.uid === account();

    function schedule(session, seconds) {
        if (!current(session) || timer || session.busy || !session.events.length) return;
        timer = window.setTimeout(() => {
            timer = 0;
            if (current(session)) flush(session).catch(() => {});
        }, seconds * 1000 + Math.random() * 4000);
    }

    function stop() {
        clearTimeout(timer);
        timer = 0;
        const old = active;
        active = null;
        if (old) {
            old.controller?.abort();
            old.events.length = 0;
            old.db?.close();
        }
    }

    async function clear() {
        if (!supported) return;
        let db;
        try {
            db = await openQueue();
            await transaction(db, ["events","keys"], "readwrite", tx => {
                tx.objectStore("events").clear();
                tx.objectStore("keys").clear();
            });
        } catch {} finally { db?.close(); }
    }

    function queue(session, event) {
        session.events.push(event);
        const dropped = session.events.splice(0, Math.max(0, session.events.length - 24)).map(item => item.id);
        if (session.db && session.key) {
            persist(session.db, session.key, session.owner, event, () =>
                current(session) && session.events.includes(event), dropped).catch(() => {});
        }
        if (session.ready) schedule(session, 4);
    }

    async function start(session) {
        try {
            session.owner = await digest(encoder.encode(session.uid));
            if (!current(session)) return;
            const db = await openQueue();
            if (!current(session)) { db.close(); return; }
            session.db = db;
            const key = await unlock(db);
            if (!current(session)) return;
            const saved = await restore(db, key, session.owner);
            if (!current(session)) return;
            session.key = key;
            const pending = session.events;
            session.events = saved;
            for (const event of pending) queue(session, event);
        } catch {
            session.db?.close();
            session.db = null;
            session.key = null;
        } finally {
            if (current(session) && session.owner) {
                session.ready = true;
                schedule(session, 6);
            }
        }
    }

    function bind() {
        const uid = account();
        if (!uid) {
            if (active) {
                stop();
                clear().catch(() => {});
            }
            return;
        }
        if (active?.uid === uid) {
            schedule(active, 6);
            return;
        }
        stop();
        const session = { uid, events: [], busy: false, failures: 0, ready: false, single: false };
        active = session;
        start(session).catch(() => {});
    }

    function capture(event, stage) {
        if (capturing || !active || !current(active)) return;
        capturing = true;
        try {
            const bucket = Math.floor(now() / 60);
            if (minute !== bucket) { minute = bucket; count = 0; }
            if (count >= 5) return;
            const item = exception(event, stage);
            if (!item) return;
            count++;
            queue(active, item);
        } catch {} finally { capturing = false; }
    }

    async function transmit(session, bytes, signal) {
        const hash = await digest(bytes);
        if (!current(session) || signal.aborted) return 0;
        const options = { method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
            referrerPolicy: "no-referrer", signal };
        const issued = await fetch(DEFAULT_SIGNALING_URL + "/api/account/crash-ticket", {
            ...options,
            headers: { "Content-Type": "application/json", "X-Client-Version": WEB_CLIENT_VERSION,
                "X-Osmium-Client-Scope": "web", "X-LToken": state.wsToken },
            body: JSON.stringify({ platform: "web", digest: hash, owner: session.owner })
        });
        if (!issued.ok) return issued.status === 429 ? 429 : 0;
        const ticket = (await issued.json()).data?.ticket;
        if (!current(session) || typeof ticket !== "string" || !/^cr1:[\w.:-]{160,512}$/.test(ticket)) return 0;
        const response = await fetch("https://feedback.osmium.org.cn/feedback/crashes/ingest", {
            ...options, headers: { "Content-Type": "application/json", "X-Feedback-Ticket": ticket }, body: bytes
        });
        if (response.status !== 200) return response.status;
        return (await response.json()).ok === true ? 200 : 0;
    }

    async function flush(session) {
        if (session.busy || !session.events.length || !current(session)) return;
        session.busy = true;
        const controller = session.controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 24000);
        let delay = 16;
        try {
            const batch = session.events.slice(0, session.single ? 1 : 6);
            let bytes;
            do {
                bytes = encoder.encode(JSON.stringify({ events: batch }));
                if (bytes.length <= 32768 || batch.length <= 1) break;
                batch.pop();
            } while (batch.length);
            const status = bytes.length > 32768 ? 413 : await transmit(session, bytes, controller.signal);
            if (!current(session)) return;
            if ([200,400,413,422].includes(status)) {
                session.single = status !== 200 && batch.length > 1;
                if (!session.single) {
                    session.events = session.events.filter(item => !batch.includes(item));
                    if (session.db) await remove(session.db, batch.map(item => item.id));
                }
                session.failures = 0;
            } else if (status === 429) delay = 900;
            else throw new Error("retry");
        } catch {
            delay = 15 * (2 ** Math.min(6, ++session.failures));
        } finally {
            clearTimeout(timeout);
            session.busy = false;
            session.controller = null;
            schedule(session, delay);
        }
    }

    function configure(value) {
        enabled = value;
        if (toggle) toggle.checked = enabled;
        if (enabled) bind();
        else {
            stop();
            clear().catch(() => {});
        }
    }

    if (supported) {
        window.addEventListener("error", event => capture(event, "browser"));
        window.addEventListener("unhandledrejection", event => capture(event, "promise"));
        window.addEventListener("storage", event => {
            if (event.key === preference) configure(event.newValue !== "off");
        });
        window.addEventListener("pagehide", stop);
        window.addEventListener("pageshow", bind);
        window.addEventListener("online", () => { if (active) schedule(active, 2); });
        if (!enabled) clear().catch(() => {});
    }
    if (toggle) {
        toggle.checked = enabled;
        toggle.closest(".win-setting-row")?.classList.toggle("hidden", !supported);
    }
    return {
        bind,
        set(value) {
            configure(value);
            try { localStorage.setItem(preference, value ? "on" : "off"); return true; }
            catch { return false; }
        }
    };
}
