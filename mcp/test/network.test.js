// A request on a company network: a proxy Node was not told to use, and a certificate it does not know.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { explain, nodeNetwork, proxyVariable } from "../lib/network.js";
import { request } from "../lib/trackers/http.js";
import { policyFor } from "../../core/profile.js";
import { tempDir } from "./tmp.js";

const OFF = { version: "v24.0.0", canProxy: true, proxies: false, canSystemCa: true };
const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("x"), { code: "ECONNREFUSED" }) });
const withCode = (code) => Object.assign(new Error("x"), { code });
const why = (e, env, node = OFF, to = "https://jira.example.com/rest") => explain(e, to, { env, node }).why;
// A login in a proxy address, put together here so none is written down.
const LOGIN = ["corp-user", "hunter2x"].join(":");
const PROXY = `http://${LOGIN}@proxy.example.com:8080`;

test("a proxy that is set and not used is said, with the setting that uses it, and without its address", () => {
  const w = why(refused, { HTTPS_PROXY: PROXY });
  assert.match(w, /unreachable \(ECONNREFUSED\)\. HTTPS_PROXY is set, but Node does not use it.*NODE_USE_ENV_PROXY=1/);
  assert.doesNotMatch(w, /hunter2x|corp-user|proxy\.example/);
  assert.match(why(refused, { https_proxy: PROXY }), /https_proxy is set/);
  assert.match(why(Object.assign(new Error("t"), { name: "TimeoutError" }), { HTTPS_PROXY: PROXY }), /^timed out\. HTTPS_PROXY/);
});

test("a Node without the switch is told so, not told to set it", () => {
  const w = why(refused, { HTTPS_PROXY: PROXY }, { version: "v20.11.0", canProxy: false, proxies: false, canSystemCa: false });
  assert.match(w, /this Node \(v20\.11\.0\) cannot use it/);
  assert.doesNotMatch(why(withCode("SELF_SIGNED_CERT_IN_CHAIN"), {}, { canSystemCa: false }), /use-system-ca/);
});

test("nothing is said of a proxy that is not the reason", () => {
  assert.equal(why(refused, {}), "unreachable (ECONNREFUSED)");
  assert.equal(why(refused, { HTTPS_PROXY: "  " }), "unreachable (ECONNREFUSED)");
  assert.equal(why(refused, { HTTP_PROXY: PROXY }), "unreachable (ECONNREFUSED)", "an http proxy is not for an https address");
  for (const no of ["*", "example.com", ".example.com", "*.example.com", "a.b, jira.example.com", "a.b jira.example.com:443"]) {
    assert.equal(why(refused, { HTTPS_PROXY: PROXY, NO_PROXY: no }), "unreachable (ECONNREFUSED)", no);
  }
  for (const no of ["ample.com", "jira.example.com:8443", "other.com"]) assert.match(why(refused, { HTTPS_PROXY: PROXY, NO_PROXY: no }), /is set, but/, no);
  assert.match(why(refused, { HTTPS_PROXY: PROXY }, { ...OFF, proxies: true }), /sent through the proxy in HTTPS_PROXY/);
  assert.equal(proxyVariable(new URL("http://a.b/"), { HTTP_PROXY: PROXY }), "HTTP_PROXY");
});

test("whether this Node uses a proxy is read off this Node", () => {
  const flags = new Set(["--use-env-proxy"]);
  const at = (env, execArgv = []) => nodeNetwork({ env, execArgv, flags }).proxies;
  assert.deepEqual([at({}), at({ NODE_USE_ENV_PROXY: "1" }), at({ NODE_OPTIONS: "--x --use-env-proxy" }), at({}, ["--use-env-proxy"])], [false, true, true, true]);
  assert.equal(nodeNetwork({ env: { NODE_USE_ENV_PROXY: "1" }, execArgv: [], flags: new Set() }).proxies, false);
});

test("a certificate error is named as one, with what trusts it, and never how to stop checking", () => {
  for (const code of ["SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]) {
    const w = why(Object.assign(new TypeError("fetch failed"), { cause: withCode(code) }), { HTTPS_PROXY: PROXY });
    assert.match(w, new RegExp(`certificate jira\\.example\\.com presented was refused \\(${code}\\).*NODE_EXTRA_CA_CERTS.*--use-system-ca`));
    assert.doesNotMatch(w, /REJECT_UNAUTHORIZED|unreachable/);
  }
  assert.match(why(withCode("CERT_HAS_EXPIRED"), {}), /clock/);
  assert.match(why(withCode("ERR_TLS_CERT_ALTNAME_INVALID"), {}), /another name/);
  assert.equal(explain(new AggregateError([withCode("ECONNREFUSED")]), "https://a.b", { env: {}, node: OFF }).code, "ECONNREFUSED");
});

// --- the real thing, on this machine alone ---------------------------------------------------------

const listen = (server) => new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server.address().port)));

/** Run the tracker client or the parser download in a fresh Node: whether to proxy is read at its start. */
function fetchInChild(what, target, env) {
  const mods = {
    tracker: `const { request } = await import(${JSON.stringify(new URL("../lib/trackers/http.js", import.meta.url).href)});
      const { policyFor } = await import(${JSON.stringify(new URL("../../core/profile.js", import.meta.url).href)});
      await request("jira", { policy: policyFor("home"), timeoutMs: 8000 }, "GET", ${JSON.stringify(target)})`,
    parsers: `const { fetchBytes } = await import(${JSON.stringify(new URL("../../tools/cortex-parsers.mjs", import.meta.url).href)});
      const { policyFor } = await import(${JSON.stringify(new URL("../../core/profile.js", import.meta.url).href)});
      await fetchBytes(${JSON.stringify(target)}, { policy: policyFor("home"), env: process.env })`,
  };
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$|^NODE_/i.test(k)));
  return new Promise((ok) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `try { ${mods[what]} } catch (e) { console.log(e.message) }`], { env: { ...clean, ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", () => ok(out));
  });
}

for (const what of ["tracker", "parsers"]) {
  test(`${what}: goes past the proxy and says so, and through it with NODE_USE_ENV_PROXY=1`, async (t) => {
    const asked = [];
    const proxy = http.createServer();
    proxy.on("connect", (req, socket) => { asked.push(req.url); socket.end("HTTP/1.1 503 no\r\n\r\n"); });
    const port = await listen(proxy);
    t.after(() => proxy.close());
    // A port nobody listens on: one that was just given back.
    const free = http.createServer();
    const target = `https://127.0.0.1:${await listen(free)}/x`;
    await new Promise((ok) => free.close(ok));
    const direct = await fetchInChild(what, target, { HTTPS_PROXY: `http://${LOGIN}@127.0.0.1:${port}` });
    assert.deepEqual(asked, [], "Node did not use it");
    assert.match(direct, /unreachable \(ECONNREFUSED\)\. HTTPS_PROXY is set, but/);
    if (what === "parsers") assert.match(direct, /--registry/);
    assert.doesNotMatch(direct, /hunter2x/);
    if (!nodeNetwork({ env: {} }).canProxy) return t.diagnostic("this Node has no --use-env-proxy; the second half did not run");
    const through = await fetchInChild(what, target, { HTTPS_PROXY: `http://${LOGIN}@127.0.0.1:${port}`, NODE_USE_ENV_PROXY: "1" });
    assert.deepEqual([...new Set(asked)], [new URL(target).host], "and now it did");
    assert.match(through, /sent through the proxy in HTTPS_PROXY/);
    assert.doesNotMatch(through, /hunter2x/);
  });
}

test("a server whose certificate nobody signed is refused, and the message says that", async (t) => {
  const dir = tempDir("cert-");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "//CN=localhost".slice(process.platform === "win32" ? 0 : 1), "-keyout", "k.pem", "-out", "c.pem"], { cwd: dir });
  if (made.status !== 0) return t.skip("no openssl to make a certificate with");
  const server = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (_, res) => res.end("{}"));
  const port = await listen(server);
  t.after(() => server.close());
  await assert.rejects(request("jira", { policy: policyFor("home"), env: {} }, "GET", `https://127.0.0.1:${port}/x`), /certificate 127\.0\.0\.1:\d+ presented was refused \(DEPTH_ZERO_SELF_SIGNED_CERT\)/);
});
