import test from "node:test";
import assert from "node:assert/strict";
import { clampKeyboardLayout } from "../public/floating-keyboard.js";

test("floating keyboard remains reachable after viewport resizing", () => {
  assert.deepEqual(clampKeyboardLayout({ x: 900, y: 700, w: 600, h: 400 }, 800, 600), { x: 200, y: 200, w: 600, h: 400 });
  assert.deepEqual(clampKeyboardLayout({ x: -20, y: -5, w: 1000, h: 800 }, 320, 500), { x: 0, y: 0, w: 320, h: 500 });
  assert.deepEqual(clampKeyboardLayout({ x: 10, y: 10, w: 5, h: 5 }, 800, 600), { x: 10, y: 10, w: 260, h: 120 });
});
