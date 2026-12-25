const KEY = "osmium_web_keyboard_layout_v2";
const LEGACY_KEY = "osmium_web_keyboard_layout_v1";

export function clampKeyboardLayout(layout, viewportWidth, viewportHeight, minimum = {}) {
  const vw = Math.max(1, viewportWidth), vh = Math.max(1, viewportHeight);
  const minWidth = Math.min(vw, Math.max(1, Number(minimum.w) || 260));
  const minHeight = Math.min(vh, Math.max(1, Number(minimum.h) || 120));
  const w = Math.min(vw, Math.max(minWidth, Number(layout.w) || Math.min(740, vw)));
  const h = Math.min(vh, Math.max(minHeight, Number(layout.h) || 150));
  const x = Math.max(0, Math.min(vw - w, Number(layout.x) || 0));
  const y = Math.max(0, Math.min(vh - h, Number(layout.y) || 0));
  return { x, y, w, h };
}

export function installFloatingKeyboard(panel, drag, resize) {
  let loaded = false, operation = null, scheduled = false;
  const sizes = { collapsed: null, expanded: null };
  let activeMode = "collapsed";
  const bounds = () => ({ width: window.visualViewport?.width || window.innerWidth, height: window.visualViewport?.height || window.innerHeight });
  const mode = () => panel.querySelector("#full-keyboard").classList.contains("hidden") ? "collapsed" : "expanded";
  const current = () => { const r = panel.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const minimumWidth = (kind, width) => Math.min(width, kind === "expanded" ? 700 : 520);

  function apply(layout) {
    const b = bounds(), kind = mode();
    const width = Math.min(b.width, Math.max(minimumWidth(kind, b.width), Number(layout.w) || Math.min(740, b.width)));
    Object.assign(panel.style, { width: `${width}px`, height: "auto", minHeight: "0", bottom: "auto" });
    const keyboard = panel.querySelector("#full-keyboard");
    const availableWidth = Math.max(1, width - 20);
    const fit = Math.min(1, availableWidth / 940);
    const sizeKeyboard = zoom => {
      const scale = fit * zoom;
      keyboard.style.zoom = String(scale);
      keyboard.style.width = `${availableWidth / scale}px`;
      panel.style.setProperty("--keyboard-strip-zoom", String(Math.min(1, availableWidth / 480) * zoom));
      panel.style.setProperty("--keyboard-form-zoom", String(Math.min(1, availableWidth / 440) * zoom));
    };
    sizeKeyboard(1);
    panel.style.setProperty("--keyboard-zoom", "1");
    panel.style.setProperty("--keyboard-key-height", "34px");
    let natural = Math.ceil(panel.getBoundingClientRect().height);
    // Keep all controls accessible on short or narrow screens without scrollbars.
    let zoom = 1;
    while (natural > b.height && zoom > 0.36) {
      zoom = Math.max(0.35, zoom - 0.1);
      panel.style.setProperty("--keyboard-zoom", String(zoom));
      sizeKeyboard(zoom);
      panel.style.setProperty("--keyboard-key-height", zoom < 0.8 ? "28px" : "34px");
      natural = Math.ceil(panel.getBoundingClientRect().height);
    }
    const minHeight = Math.min(b.height, natural);
    const maxHeight = Math.min(b.height, natural + 80);
    const requestedHeight = Number(layout.h) || minHeight;
    const p = clampKeyboardLayout({ ...layout, w: width, h: Math.min(maxHeight, Math.max(minHeight, requestedHeight)) }, b.width, b.height,
      { w: minimumWidth(kind, b.width), h: minHeight });
    Object.assign(panel.style, { left: `${p.x}px`, top: `${p.y}px`, bottom: "auto", width: `${p.w}px`, height: `${p.h}px` });
    return p;
  }
  function save() {
    sizes[activeMode] = current();
    try { localStorage.setItem(KEY, JSON.stringify(sizes)); } catch {}
  }
  function restore() {
    if (!loaded) {
      loaded = true;
      try {
        const saved = JSON.parse(localStorage.getItem(KEY));
        if (saved && typeof saved === "object") Object.assign(sizes, { collapsed: saved.collapsed || null, expanded: saved.expanded || null });
        if (!sizes.collapsed) sizes.collapsed = JSON.parse(localStorage.getItem(LEGACY_KEY));
      } catch {}
      activeMode = mode();
      apply(sizes[activeMode] || current());
      return;
    }
    apply(current());
  }
  function setExpanded() {
    sizes[activeMode] = current();
    activeMode = mode();
    const previous = sizes[activeMode];
    const p = current();
    apply(previous || { ...p, h: 0, w: activeMode === "expanded" ? minimumWidth("expanded", bounds().width) : p.w });
  }
  function begin(event, kind) {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    operation = { id: event.pointerId, kind, x: event.clientX, y: event.clientY, start: current() };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event) {
    if (!operation || event.pointerId !== operation.id) return;
    const dx = event.clientX - operation.x, dy = event.clientY - operation.y, s = operation.start;
    apply(operation.kind === "drag" ? { ...s, x: s.x + dx, y: s.y + dy } : { ...s, w: s.w + dx, h: s.h + dy });
  }
  function end(event) {
    if (!operation || event.pointerId !== operation.id) return;
    operation = null;
    save();
  }
  for (const [element, kind] of [[drag, "drag"], [resize, "resize"]]) {
    element.addEventListener("pointerdown", event => begin(event, kind));
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", end);
    element.addEventListener("pointercancel", end);
  }
  const refit = () => {
    if (!loaded || panel.classList.contains("hidden") || operation || scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; if (!panel.classList.contains("hidden") && !operation) apply(current()); });
  };
  const observer = new MutationObserver(records => {
    if (records.some(record => record.target !== panel)) refit();
  });
  observer.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", refit);
  return { restore, setExpanded, ensureHeight: refit };
}


