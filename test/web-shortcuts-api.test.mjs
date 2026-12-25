import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

test("shortcut proxy requires an authenticated session and CSRF for writes", async () => {
  const seen = [];
  const env = { WEB_COOKIE_SECRET: "test-secret-123456789012345678901234567890", SIGNALING_ORIGIN: "https://example.test",
    SIGNALING: { async fetch(req) {
      const path = new URL(req.url).pathname; seen.push(path);
      if (path === "/api/auth/login") return Response.json({ ok: true, data: { user_id: "user-1", username: "User", stoken: "wst_test", ltoken: "wlt_test", expires_in: 900 } });
      if (path === "/api/account/web-shortcuts") {
        assert.equal(req.headers.get("X-LToken"), "wlt_test");
        return Response.json({ ok: true, data: req.method === "GET" ? { shortcuts: [], revision: 0 } : { revision: 1 } });
      }
      return new Response(null, { status: 404 });
    } } };
  const base = "https://example.test";
  const request = (path, init = {}) => worker.fetch(new Request(base + path, init), env);
  assert.equal((await request("/web-api/shortcuts")).status, 401);
  const unconfirmed = await request("/web-api/auth/login", { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ email: "test@example.test", password: "test" }) });
  assert.equal(unconfirmed.status, 428);
  const login = await request("/web-api/auth/login", { method: "POST", headers: { Origin: base, "Content-Type": "application/json", "X-Osmium-Terms": "a".repeat(64), "X-Osmium-Privacy": "b".repeat(64) }, body: JSON.stringify({ email: "test@example.test", password: "test" }) });
  assert.equal(login.status, 200);
  const data = await login.json();
  const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  assert.equal((await request("/web-api/shortcuts", { headers: { Cookie: cookie } })).status, 200);
  const write = token => request("/web-api/shortcuts", { method: "POST", headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json", ...(token ? { "X-CSRF-Token": token } : {}) }, body: JSON.stringify({ revision: 0, shortcuts: [] }) });
  assert.equal((await write(null)).status, 403);
  assert.equal((await write(data.data.csrfToken)).status, 200);
  assert.equal(seen.filter(path => path === "/api/account/web-shortcuts").length, 2);
});
