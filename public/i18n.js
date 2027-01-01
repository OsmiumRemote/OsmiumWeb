import deDE from "./locales/de-DE.js";
import enUS from "./locales/en-US.js";
import esES from "./locales/es-ES.js";
import esMX from "./locales/es-MX.js";
import frFR from "./locales/fr-FR.js";
import hiIN from "./locales/hi-IN.js";
import idID from "./locales/id-ID.js";
import itIT from "./locales/it-IT.js";
import jaJP from "./locales/ja-JP.js";
import koKR from "./locales/ko-KR.js";
import ptBR from "./locales/pt-BR.js";
import ruRU from "./locales/ru-RU.js";
import zhCN from "./locales/zh-CN.js";
import zhHK from "./locales/zh-HK.js";
import zhTW from "./locales/zh-TW.js";
import { matchLanguage } from "./languages.js";

const STRINGS = {
    "de-DE": deDE,
    "en-US": enUS,
    "es-ES": esES,
    "es-MX": esMX,
    "fr-FR": frFR,
    "hi-IN": hiIN,
    "id-ID": idID,
    "it-IT": itIT,
    "ja-JP": jaJP,
    "ko-KR": koKR,
    "pt-BR": ptBR,
    "ru-RU": ruRU,
    "zh-CN": zhCN,
    "zh-HK": zhHK,
    "zh-TW": zhTW
};

export function resolveLocale(pref) {
    const choice = matchLanguage(pref);
    if (choice) return choice;
    if (typeof navigator === "undefined") return "zh-CN";
    for (const language of [navigator.language, ...(navigator.languages || [])]) {
        const supported = matchLanguage(language);
        if (supported) return supported;
    }
    return "en-US";
}

let currentLocale = resolveLocale("auto");

export function setLocale(pref) {
    currentLocale = resolveLocale(pref);
    if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.lang = currentLocale;
    }
    return currentLocale;
}

export function getLocale() {
    return currentLocale;
}

export function t(key, vars = null) {
    const dict = STRINGS[currentLocale] || STRINGS["zh-CN"];
    let text = Object.prototype.hasOwnProperty.call(dict, key)
        ? dict[key]
        : (STRINGS["zh-CN"][key] || key);
    if (vars && typeof vars === "object") {
        text = text.replace(/\{(\w+)\}/g, (token, name) => Object.hasOwn(vars, name) ? String(vars[name]) : token);
    }
    return text;
}

export function applyI18nToDom() {
    if (typeof document === "undefined") return;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
        el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
        el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
    });
    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
        el.setAttribute("title", t(el.dataset.i18nTitle));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
        el.setAttribute("aria-label", t(el.dataset.i18nAria));
    });
}
