import { getLocale, t } from "./i18n.js";

const byId = id => document.getElementById(id);
const supported = () => window.isSecureContext && window.PublicKeyCredential &&
    navigator.credentials?.get && navigator.credentials?.create;
const desktop = () => !navigator.userAgentData?.mobile &&
    !/android|iphone|ipad|ipod|mobile|harmonyos|openharmony|tablet|windows phone/i.test(navigator.userAgent) &&
    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function encode(value) {
    if (!value) throw new Error(t("factor_unavailable"));
    const bytes = new Uint8Array(value);
    if (!bytes.length || bytes.length > 4096) throw new Error(t("factor_unavailable"));
    return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(value) {
    if (!/^[a-zA-Z0-9_-]{1,1400}$/.test(value)) throw new Error(t("factor_unavailable"));
    const raw = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
}

function verifyRelyingParty(options) {
    if (!supported() || options.rp_id !== location.hostname || options.origin !== location.origin) {
        throw new Error(t("factor_unavailable"));
    }
}

async function createKey(options, signal) {
    verifyRelyingParty(options);
    const credential = await navigator.credentials.create({ signal, publicKey: {
        rp: { id: options.rp_id, name: "Osmium" },
        user: { id: decode(options.user_handle), name: options.user_name, displayName: options.user_name },
        challenge: decode(options.challenge),
        pubKeyCredParams: [-7, -257].map(alg => ({ type: "public-key", alg })),
        authenticatorSelection: { requireResidentKey: true, residentKey: "required", userVerification: "required" },
        excludeCredentials: options.exclude.map(id => ({ type: "public-key", id: decode(id) })),
        hints: ["client-device", "security-key"], timeout: 100000, attestation: "none"
    } });
    if (!credential?.response?.getAuthenticatorData) throw new Error(t("factor_unavailable"));
    return { credential_id: encode(credential.rawId), client_data: encode(credential.response.clientDataJSON),
        authenticator_data: encode(credential.response.getAuthenticatorData()), challenge_id: options.challenge_id };
}

async function authenticate(options, signal) {
    verifyRelyingParty(options);
    const credential = await navigator.credentials.get({ signal, publicKey: {
        challenge: decode(options.challenge), rpId: options.rp_id, userVerification: "required", timeout: 100000
    } });
    if (!credential) throw new Error(t("key_cancelled"));
    const proof = credential.response;
    return { challenge_id: options.challenge_id, credential_id: encode(credential.rawId),
        client_data: encode(proof.clientDataJSON), authenticator_data: encode(proof.authenticatorData),
        signature: encode(proof.signature), user_handle: encode(proof.userHandle) };
}

function textNode(tag, text, className = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
}

function problem(error) {
    if (error?.name === "InvalidStateError") return t("key_duplicate");
    if (error?.name === "NotAllowedError" || error?.name === "AbortError") return t("key_cancelled");
    if (error instanceof DOMException) return t("factor_unavailable");
    if (error instanceof TypeError) return t("err_network");
    return error?.message || t("err_network");
}

export function accountFactors(ui) {
    let generation = 0;
    let enabled = false;
    let emailEnabled = false;
    let emailSelected = false;
    let emailDestination = "";
    let emailTimer;
    let emailGeneration = 0;
    let retryAt = 0;
    let phoneLocked = false;
    let phone = null;
    let timer;
    let signing;
    let managing;
    const send = async (path, body = {}, signal) => {
        const res = await ui.apiRequest("/web-api/" + path, {
            method: "POST", csrf: path.startsWith("account/"), body, signal
        });
        if (!res.ok || !res.json?.ok) throw new Error(ui.mapApiError(res.json?.code));
        return res.json.data;
    };
    const phoneLogin = (action, data) => send("auth/login/2fa/phone/" + action, data);
    const keyAccount = (action, data, signal) => send("account/passkeys/" + action, data, signal);
    function renderEmail() {
        const button = byId("btn-email-factor");
        const toggle = byId("btn-switch-factor");
        const wait = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
        const locked = ui.state.authBusy || phoneLocked || !ui.agreementsAccepted();
        button.classList.toggle("hidden", !emailEnabled);
        button.disabled = locked || wait > 0;
        button.textContent = t(emailDestination ? "factor_email_resend" : "factor_email_send") + (wait ? ` (${wait}s)` : "");
        toggle.classList.toggle("hidden", !emailEnabled || !emailDestination);
        toggle.disabled = locked;
        toggle.textContent = t(emailSelected ? "factor_totp" : "factor_email_existing");
        const instruction = emailSelected ? t("rec_sent_hint", { masked: emailDestination }) : t("twofa_desc");
        if (byId("twofa-instructions").textContent !== instruction) byId("twofa-instructions").textContent = instruction;
        if (!wait) clearInterval(emailTimer);
    }
    function resetEmail() {
        emailGeneration++;
        clearInterval(emailTimer);
        retryAt = 0;
        emailSelected = false;
        emailDestination = "";
        renderEmail();
    }
    function selectEmail(value) {
        emailSelected = value;
        ui.setTwoFaError("");
        byId("login-2fa-code").value = "";
        renderEmail();
        byId("login-2fa-code").focus();
    }
    function emailSent(data) {
        if (!ui.state.inTwoFa || !emailEnabled || !data?.masked_email || data.state !== "login_email_sent") return;
        clearInterval(emailTimer);
        emailDestination = data.masked_email;
        retryAt = Date.now() + Math.min(300, Math.max(60, Number(data.retry_after) || 60)) * 1000;
        emailTimer = setInterval(renderEmail, 1000);
        selectEmail(true);
        void ui.watchMail(data.delivery, "login_2fa_email");
    }
    async function requestEmail() {
        if (!emailEnabled || phoneLocked || !ui.state.inTwoFa || !ui.agreementsAccepted() ||
            ui.state.authBusy || Date.now() < retryAt) return;
        ui.setTwoFaError("");
        ui.stopAuthPolling();
        ui.resetMail();
        ui.setLoginFormDisabled(true);
        const current = ++emailGeneration;
        try {
            const response = await ui.apiRequest("/web-api/auth/login/2fa/email/send-code", { method: "POST", body: {} });
            if (current !== emailGeneration || !ui.state.inTwoFa) return;
            const data = response.json?.data;
            if (response.status === 202 && data?.captcha_url) {
                ui.runAuthCaptchaChallenge(data.captcha_url, "login_2fa_email", null, data.challenge_id);
                return;
            }
            ui.setLoginFormDisabled(false);
            if (response.ok && data?.state === "login_email_sent") {
                emailSent(data);
            } else if (response.json?.code === 3020 || response.status === 410) {
                ui.exitTwoFaStep();
                ui.setAuthError(ui.mapApiError(3020));
            } else {
                ui.setTwoFaError(ui.mapApiError(response.json?.code));
            }
        } catch {
            if (current !== emailGeneration || !ui.state.inTwoFa) return;
            ui.setLoginFormDisabled(false);
            ui.setTwoFaError(t("err_network"));
        }
    }
    function stop(sendCancel = true) {
        generation++;
        signing?.abort();
        signing = null;
        clearTimeout(timer);
        if (phone && sendCancel) phoneLogin("cancel", { request_id: phone.request_id }).catch(() => {});
        phone = null;
        if (phoneLocked) {
            phoneLocked = false;
            ui.setLoginFormDisabled(false);
        }
        byId("phone-match-code").textContent = "";
        byId("phone-wait").classList.add("hidden");
        byId("btn-phone-request").classList.add("hidden");
        byId("btn-phone-request").disabled = ui.state.authBusy || !ui.agreementsAccepted();
        for (const node of byId("twofa-form").querySelectorAll("[data-totp]")) node.classList.remove("hidden");
    }
    function ready() {
        stop();
        if (!enabled || !desktop()) return;
        const current = generation;
        phoneLogin("options").then(result => {
            if (current === generation && result.available && ui.state.inTwoFa) byId("btn-phone-request").classList.remove("hidden");
        }).catch(() => {});
    }
    async function requestPhone() {
        if (phone || phoneLocked || ui.state.authBusy || !ui.state.inTwoFa || !ui.agreementsAccepted()) return;
        phoneLocked = true;
        ui.setLoginFormDisabled(true);
        ui.setTwoFaError("");
        const current = ++generation;
        byId("btn-phone-request").disabled = true;
        try {
            const result = await phoneLogin("request");
            if (current !== generation || !ui.state.inTwoFa) {
                await phoneLogin("cancel", { request_id: result.request_id }).catch(() => {});
                return;
            }
            if (!/^\d{6}$/.test(result.code)) throw new Error(t("factor_unavailable"));
            phone = result;
            const until = Date.now() + result.expires_in * 1000;
            byId("login-2fa-code").value = "";
            byId("phone-match-code").textContent = result.code;
            byId("phone-wait").classList.remove("hidden");
            byId("btn-phone-request").classList.add("hidden");
            for (const node of byId("twofa-form").querySelectorAll("[data-totp]")) node.classList.add("hidden");
            let errors = 0;
            const poll = async () => {
                if (current !== generation || !phone) return;
                if (Date.now() >= until) {
                    stop();
                    ui.setTwoFaError(t("phone_expired"));
                    return;
                }
                try {
                    const status = await phoneLogin("status", { request_id: result.request_id });
                    if (current !== generation) return;
                    errors = 0;
                    if (status.user) {
                        stop(false);
                        ui.enterAuthenticatedApp(status);
                        return;
                    }
                    if (status.state !== "pending") {
                        stop(false);
                        ui.setTwoFaError(t(status.state === "denied" ? "phone_denied" : "phone_expired"));
                        return;
                    }
                } catch (error) {
                    if (current !== generation) return;
                    if (++errors >= 3) {
                        stop();
                        ui.setTwoFaError(problem(error));
                        return;
                    }
                }
                timer = setTimeout(poll, 1700);
            };
            timer = setTimeout(poll, 1400);
        } catch (error) {
            if (current !== generation) return;
            stop();
            ui.setTwoFaError(problem(error));
        }
    }
    async function signIn() {
        if (ui.state.authBusy || !ui.state.providersAvailable || signing) return;
        if (!supported()) return ui.setLoginKeyError(t("factor_unavailable"));
        ui.stopAuthPolling();
        ui.setLoginFormDisabled(true);
        ui.setLoginKeyError("");
        const operation = signing = new AbortController();
        try {
            const options = await send("auth/login/passkey/options", {}, operation.signal);
            const proof = await authenticate(options, operation.signal);
            const result = await send("auth/login/passkey/verify", proof, operation.signal);
            if (operation.signal.aborted) return;
            if (result.state === "two_fa_required") ui.enterTwoFaStep();
            else if (result.user) ui.enterAuthenticatedApp(result);
            else throw new Error(t("factor_unavailable"));
        } catch (error) {
            if (!operation.signal.aborted) ui.setLoginKeyError(problem(error));
        } finally {
            if (signing === operation) {
                signing = null;
                ui.setLoginFormDisabled(false);
            }
        }
    }

    function field(form, key, type, max, autoComplete) {
        const label = textNode("label", t(key), "factor-field");
        const input = document.createElement("input");
        Object.assign(input, { type, maxLength: max, autocomplete: autoComplete, required: true, className: "ms-input" });
        label.append(input);
        form.append(label);
        return input;
    }

    function addKey(twoFa) {
        if (!supported()) return ui.showToast(t("factor_unavailable"));
        const form = textNode("form", "", "passkey-fields");
        const name = field(form, "key_name", "text", 40, "off");
        name.value = "Osmium Web";
        const password = field(form, "ph_password", "password", 128, "current-password");
        const code = twoFa ? field(form, "ph_twofa_code", "text", 6, "one-time-code") : null;
        if (code) Object.assign(code, { inputMode: "numeric", pattern: "[0-9]{6}" });
        const error = textNode("div", "", "ms-error");
        error.setAttribute("role", "alert");
        form.append(textNode("small", t("key_hint")), error);
        const submit = async () => {
            if (managing || !form.reportValidity() || !name.value.trim()) return;
            const operation = managing = new AbortController();
            const button = byId("modal-actions").lastElementChild;
            button.disabled = true;
            error.textContent = "";
            try {
                const options = await keyAccount("options", {
                    password: password.value, name: name.value.trim(), code: code?.value.trim()
                }, operation.signal);
                password.value = "";
                if (code) code.value = "";
                const proof = await createKey(options, operation.signal);
                await keyAccount("register", proof, operation.signal);
                if (!operation.signal.aborted) {
                    ui.closeDialog();
                    ui.showToast(t("key_added"));
                }
            } catch (failure) {
                error.textContent = problem(failure);
            } finally {
                button.disabled = false;
                if (managing === operation) managing = null;
            }
        };
        form.onsubmit = event => { event.preventDefault(); submit(); };
        ui.openDialog({ title: t("key_add"), bodyNode: form, actions: [
            { label: t("btn_cancel") }, { label: t("key_add"), className: "win-btn primary", keepOpen: true, onClick: submit }
        ] });
        password.focus();
    }

    function renameKey(item, owner) {
        if (!owner || ui.state.user !== owner) return;
        const form = textNode("form", "", "passkey-fields");
        const name = field(form, "key_name", "text", 40, "off");
        name.value = item.name;
        const error = textNode("div", "", "ms-error");
        error.setAttribute("role", "alert");
        form.append(error);
        const submit = async () => {
            const label = name.value.trim();
            if (managing || owner !== ui.state.user || !form.reportValidity() || !label) return;
            const operation = managing = new AbortController();
            const button = byId("modal-actions").lastElementChild;
            button.disabled = true;
            error.textContent = "";
            try {
                await keyAccount("rename", { id: item.id, name: label }, operation.signal);
                if (operation.signal.aborted || ui.state.user !== owner) return;
                ui.closeDialog();
                await manage();
            } catch (failure) {
                if (!operation.signal.aborted) error.textContent = problem(failure);
            } finally {
                button.disabled = false;
                if (managing === operation) managing = null;
            }
        };
        form.onsubmit = event => { event.preventDefault(); submit(); };
        ui.openDialog({ title: t("key_rename"), bodyNode: form, actions: [
            { label: t("btn_cancel") }, { label: t("key_save"), className: "win-btn primary", keepOpen: true, onClick: submit }
        ] });
        name.focus();
        name.select();
    }

    function removeKey(item) {
        ui.openDialog({ title: t("key_remove"), bodyNode: item.name + " - " + t("key_revoke_hint"), actions: [
            { label: t("btn_cancel") },
            { label: t("key_remove"), className: "win-btn danger-text", onClick: async () => {
                try { await keyAccount("remove", { id: item.id }); await manage(); }
                catch (error) { ui.showToast(problem(error)); }
            } }
        ] });
    }

    async function manage() {
        const trigger = byId("btn-passkey-manage");
        trigger.disabled = true;
        const owner = ui.state.user;
        try {
            const result = await keyAccount("list");
            if (!owner || ui.state.user !== owner) return;
            const list = textNode("div", "", "passkey-fields");
            if (!result.keys.length) list.append(textNode("p", t("key_empty")));
            for (const item of result.keys) {
                const row = textNode("div", "", "passkey-row");
                const text = textNode("div", "");
                text.append(textNode("strong", item.name), textNode("small",
                    (item.backup_eligible ? t("key_sync") : t("key_device")) + " - " + new Date(item.created_at).toLocaleDateString(getLocale())));
                const remove = textNode("button", t("key_remove"), "win-btn danger-text");
                remove.type = "button";
                remove.onclick = () => removeKey(item);
                const rename = textNode("button", t("key_rename"), "win-btn");
                rename.type = "button";
                rename.onclick = () => renameKey(item, owner);
                const actions = textNode("div", "", "passkey-actions");
                actions.append(rename, remove);
                row.append(text, actions);
                list.append(row);
            }
            list.append(textNode("small", t("key_hint")));
            ui.openDialog({ title: t("key_manage"), bodyNode: list, actions: [
                { label: t("btn_cancel") },
                { label: t("key_add"), className: "win-btn primary", onClick: () => addKey(result.two_fa_enabled) }
            ] });
        } catch (error) { ui.showToast(problem(error)); }
        finally { trigger.disabled = false; }
    }

    byId("btn-email-factor").onclick = requestEmail;
    byId("btn-switch-factor").onclick = () => {
        if (emailDestination && !ui.state.authBusy && !phoneLocked && ui.state.inTwoFa) selectEmail(!emailSelected);
    };
    byId("btn-phone-request").onclick = requestPhone;
    byId("btn-phone-cancel").onclick = () => { ready(); byId("login-2fa-code").focus(); };
    byId("btn-passkey-login").onclick = signIn;
    byId("btn-passkey-manage").onclick = manage;
    window.addEventListener("pagehide", () => { stop(); resetEmail(); close(); });
    function close() {
        managing?.abort();
        managing = null;
    }
    function enable(value, email) {
        enabled = value === true;
        if (email !== undefined) {
            emailEnabled = email === true && window.isSecureContext;
            resetEmail();
        }
        for (const id of ["btn-passkey-login", "passkey-split", "passkey-account", "passkey-line"]) {
            byId(id).classList.toggle("hidden", !enabled);
        }
    }
    return { ready, stop, close, enable, renderEmail, resetEmail, emailSent, usingEmail: () => emailSelected };
}
