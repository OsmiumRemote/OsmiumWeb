import { DEFAULT_SIGNALING_URL, WEB_CLIENT_VERSION } from "../src/web-config.js";
import { getLocale, t } from "./i18n.js";

const site = "https://feedback.osmium.org.cn";
const storageKey = "osmium-feedback-sessions-v1";
const bounds = [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1000, 60000, 1000, 1000000, 1, 1, 1, 1, 1, 1, 1];
const now = () => Math.floor(Date.now() / 1000);
let busy = false;

export function safeRecord(input, local = false) {
    if (!input || !Number.isSafeInteger(input.at) || input.at < 1577836800 || input.at > now() + 86400 ||
        !Number.isSafeInteger(input.duration) || input.duration < 0 || input.duration > 604800 ||
        !Array.isArray(input.events) || !input.events.length || input.events.length > 48) return null;
    const events = [];
    for (const item of input.events) {
        if (!Array.isArray(item) || item.length !== 3 || !item.every(Number.isSafeInteger)) return null;
        const [offset, code, value] = item;
        if (offset < 0 || offset > 604800 || code < 1 || code >= bounds.length || value < 0 || value > bounds[code]) return null;
        events.push([offset, code, value]);
    }
    return { at: local ? input.at : Math.floor(input.at / 60) * 60, role: "controller", duration: input.duration, events };
}

function records(uid) {
    try {
        const stored = JSON.parse(sessionStorage.getItem(storageKey));
        if (uid && stored?.uid === uid && Array.isArray(stored.logs)) return stored.logs.slice(0, 30).map(item => safeRecord(item, true)).filter(Boolean);
    } catch {}
    return [];
}

export function clearFeedback() {
    try { sessionStorage.removeItem(storageKey); } catch {}
}

export function sessionDiagnostics(uid) {
    const started = now();
    let savedAt = 0, sampleAt = -5, route = 0, finished = false;
    const events = [[0, 1, 1]];
    const older = records(uid).slice(0, 29);
    const seconds = () => Math.min(604800, Math.max(0, now() - started));
    function save() {
        savedAt = seconds();
        const log = safeRecord({ at: started, duration: savedAt, events }, true);
        if (log && uid) {
            try { sessionStorage.setItem(storageKey, JSON.stringify({ uid, logs: [log, ...older] })); } catch {}
        }
    }
    function add(code, value = 1) {
        if (finished || !Number.isFinite(value)) return;
        if (events.length >= 48) events.splice(4, 1);
        events.push([seconds(), code, Math.min(bounds[code], Math.max(0, Math.round(value)))]);
    }
    save();
    return {
        connected() { if (!finished) { add(5); save(); } },
        sample(stats) {
            if (finished) return;
            const next = stats.connectionType === "relay" ? 4 : 3;
            if (next !== route) { add(next); route = next; }
            if (seconds() - sampleAt < 5) return;
            sampleAt = seconds();
            add(11, stats.rttMs);
            add(12, stats.fps);
            add(13, stats.mbps * 1000);
            if (stats.fps === 0) add(17);
            if (sampleAt - savedAt >= 5) save();
        },
        finish(code = 6) {
            if (finished) return;
            add(code);
            finished = true;
            save();
        }
    };
}

export async function openFeedback(state, ui, logs, destination = "/new", manual = false) {
    if (busy) return;
    if (destination === "/suggest" && logs.length) return ui.showToast(t("feedback_failed"));
    const page = new URL(destination, site);
    if (page.origin !== site) return;
    if (!manual) page.searchParams.set("lang", getLocale());
    const user = state.user?.user_id;
    if (!user || !state.wsToken) {
        if (logs.length) return ui.showToast(t("feedback_failed"));
        location.assign(page.href);
        return;
    }
    const safe = logs.map(item => safeRecord(item));
    if (safe.includes(null) || safe.length > 6) return ui.showToast(t("feedback_limit"));
    busy = true;
    const popup = manual ? null : window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    try {
        const issue = () => fetch(new URL("/api/account/feedback-ticket", DEFAULT_SIGNALING_URL), {
            method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
            headers: { "Content-Type": "application/json", "Accept-Language": getLocale(),
                "X-Client-Version": WEB_CLIENT_VERSION,
                "X-Osmium-Client-Scope": "web", "X-LToken": state.wsToken },
            signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(13000) : undefined,
            body: JSON.stringify({ platform: "web", logs: safe })
        });
        let response = await issue();
        if (response.status === 403) {
            await ui.refreshSessionToken();
            if (state.user?.user_id !== user) throw new Error();
            response = await issue();
        }
        const ticket = (await response.json()).data?.ticket;
        if (state.user?.user_id !== user || !response.ok || !/^fb_[a-zA-Z0-9_-]{43}$/.test(ticket || "")) throw new Error();
        const url = page.href + "#ticket=" + ticket;
        if (popup && !popup.closed) popup.location.replace(url);
        else if (manual) location.replace(url);
        else location.assign(url);
    } catch {
        if (popup && !popup.closed) popup.close();
        if (manual) document.getElementById("boot-screen").classList.add("hidden");
        ui.openDialog({ title: t("feedback_title"), bodyNode: t("feedback_failed"), actions: [
            manual ? { label: t("btn_retry"), onClick: () => location.reload() } : { label: t("btn_cancel") },
            { label: t("feedback_view"), onClick: () => location.assign(site + "/") }
        ] });
    } finally { busy = false; }
}

export function feedbackDialog(state, ui) {
    const owner = state.user?.user_id;
    const available = records(owner);
    const selected = new Set();
    const body = document.createElement("div");
    body.className = "feedback-dialog";
    const hint = document.createElement("p");
    hint.textContent = t(available.length ? "feedback_hint" : "feedback_none");
    body.append(hint);
    const send = (logs, destination) => {
        if (owner !== state.user?.user_id) return ui.showToast(t("feedback_failed"));
        return openFeedback(state, ui, logs, destination);
    };
    if (available.length) {
        const recent = document.createElement("button");
        recent.className = "win-btn";
        recent.textContent = t("feedback_latest");
        recent.onclick = () => { ui.closeDialog(); send([available[0]]); };
        const supplement = document.createElement("button");
        supplement.className = "win-btn hidden";
        supplement.type = "button";
        supplement.textContent = t("feedback_append");
        supplement.onclick = () => { ui.closeDialog(); send([...selected], "/mine"); };
        const list = document.createElement("div");
        list.className = "feedback-logs";
        for (const log of available) {
            const row = document.createElement("label");
            const check = document.createElement("input");
            check.type = "checkbox";
            check.onchange = () => {
                if (check.checked && selected.size >= 6) {
                    check.checked = false;
                    ui.showToast(t("feedback_limit"));
                } else if (check.checked) selected.add(log);
                else selected.delete(log);
                supplement.classList.toggle("hidden", selected.size === 0);
            };
            const date = new Date(log.at * 1000).toLocaleString(getLocale());
            row.append(check, document.createTextNode(t("feedback_record", { date, seconds: log.duration })));
            list.append(row);
        }
        body.append(recent, list, supplement);
    }
    ui.openDialog({ title: t("feedback_title"), bodyNode: body, actions: [
        { label: t("btn_cancel") },
        { label: t("feedback_view"), onClick: () => send([], "/mine") },
        { label: t("feedback_new"), className: "win-btn accent", onClick: () => send([...selected]) }
    ] });
}
