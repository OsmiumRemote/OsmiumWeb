import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

class Element {
  constructor() { this.children = []; this.dataset = {}; this.classList = { add() {} }; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute() {}
}
function menuFixture() {
  const source = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const render = source.slice(source.indexOf("function renderSessionMoreMenu("), source.indexOf("function openSessionActionsDialog("));
  const menu = new Element(), calls = [];
  const session = { viewOnly: false, hostStatus: { displays: [{ index: 0 }, { index: 1 }], activeDisplayIndex: 0 },
    switchDisplay: value => calls.push(["display", value]), updateVideoParams: value => calls.push(["video", value]),
    sendSystemAction: value => calls.push(["action", value]), requestKeyframe: () => calls.push(["frame"]) };
  const context = { state: { session, settings: { resolution: "native", fps: 60, bitrateKbps: 8000, clipboardEnabled: true }, caps: { allowHighFps: true } },
    document: { createElement: () => new Element() }, $: id => id === "session-more-menu" ? menu : new Element(),
    t: key => key, VIDEO_FPS_OPTIONS: [30, 60, 120], saveSettings() {}, syncSettingsToControls() {},
    closeSessionMoreMenu() {}, openClipboardDialog() { calls.push(["clipboard"]); } };
  vm.runInNewContext(render, context);
  const click = label => { const find = items => { for (const el of items) { if (el.textContent?.includes(label)) return el; const found = find(el.children); if (found) return found; } }; const el = find(menu.children); assert.ok(el, label); el.onclick(); };
  return { context, menu, calls, click };
}
test("session menu changes display, quality, bitrate and sends actions", () => {
  const f = menuFixture();
  f.context.renderSessionMoreMenu(); f.click("aria_switch_display"); f.click("display_item");
  assert.deepEqual(f.calls[0], ["display", 0]);
  f.context.renderSessionMoreMenu(); f.click("dialog_quality_title"); f.click("1080p");
  assert.equal(f.calls[1][0], "video"); assert.equal(f.calls[1][1].resolution, "1080p");
  f.context.renderSessionMoreMenu(); f.click("set_br_title"); f.click("24 Mbps");
  assert.equal(f.calls[2][1].bitrateKbps, 24000);
  f.context.renderSessionMoreMenu(); f.click("action_taskmgr"); f.click("action_cad"); f.click("action_refresh_frame"); f.click("tb_clipboard");
  assert.deepEqual(f.calls.slice(3), [["action", 2], ["action", 1], ["frame"], ["clipboard"]]);
});
test("session popups sit above the remote input overlay", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  for (const selector of ["session-more-menu", "session-volume-popup"]) {
    const rule = css.match(new RegExp(`^\\.${selector}\\s*\\{([^}]*)\\}`, "m"));
    assert.match(rule?.[1] ?? "", /position:\s*fixed/);
    assert.match(rule?.[1] ?? "", /z-index:\s*70/);
  }
});
