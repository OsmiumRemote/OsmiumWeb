export const languages = Object.freeze({
    "de-DE": "Deutsch",
    "en-US": "English (US)",
    "es-ES": "Español (España)",
    "es-MX": "Español (México)",
    "fr-FR": "Français",
    "hi-IN": "हिन्दी",
    "id-ID": "Bahasa Indonesia",
    "it-IT": "Italiano",
    "ja-JP": "日本語",
    "ko-KR": "한국어",
    "pt-BR": "Português (Brasil)",
    "ru-RU": "Русский",
    "zh-CN": "简体中文",
    "zh-HK": "繁體中文（香港）",
    "zh-TW": "繁體中文（台灣）"
});

const spanishAmerica = new Set("419 AR BO BZ CL CO CR CU DO EC GT HN MX NI PA PE PR PY SV US UY VE".split(" "));

export function matchLanguage(value) {
    if (typeof value !== "string" || !value || value === "auto") return null;
    if (Object.hasOwn(languages, value)) return value;
    try {
        const { language, region, script } = new Intl.Locale(value.replaceAll("_", "-"));
        if (language === "zh") {
            if (script === "Hans") return "zh-CN";
            if (region === "HK" || region === "MO") return "zh-HK";
            return script === "Hant" || region === "TW" ? "zh-TW" : "zh-CN";
        }
        if (language === "es") return spanishAmerica.has(region) ? "es-MX" : "es-ES";
        return Object.keys(languages).find(tag => tag.startsWith(language + "-")) || null;
    } catch {
        return null;
    }
}
