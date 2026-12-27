import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { serve, capResult, MAX_RESULT_CHARS } from "../lib/stdio.js";

// The MCP stdio transport is newline-delimited JSON-RPC 2.0 and nothing more. These tests pin the
// parts an SDK used to provide, because the parts an SDK provides are exactly the parts nobody
// remembers to implement: notifications must not be answered, unknown methods must produce an
// error object rather than a crash, and a message split across two reads must still parse.

/** Run `serve` against in-memory streams; returns a writer and the parsed messages seen so far. */
function harness(handlers = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const seen = [];
  let buf = "";
  output.on("data", (d) => {
    buf += d.toString();
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) if (line.trim()) seen.push(JSON.parse(line));
  });

  serve({
    name: "cortex",
    version: "9.9.9",
    tools: [{ name: "echo", description: "d", inputSchema: { type: "object" } }],
    call: async (name, args) => {
      if (name === "boom") throw new Error("exploded");
      return { echoed: args };
    },
    ...handlers,
    input,
    output,
  });

  const flush = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  return {
    seen,
    async send(msg) {
      input.write(JSON.stringify(msg) + "\n");
      await flush();
    },
    async sendRaw(chunk) {
      input.write(chunk);
      await flush();
    },
  };
}

test("initialize answers with the server identity and a protocol version", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {} } });

  assert.equal(h.seen.length, 1);
  const res = h.seen[0];
  assert.equal(res.id, 1);
  assert.equal(res.jsonrpc, "2.0");
  assert.equal(res.result.serverInfo.name, "cortex");
  assert.equal(res.result.serverInfo.version, "9.9.9");
  assert.equal(res.result.protocolVersion, "2024-11-05", "a supported version is echoed back");
  assert.ok(res.result.capabilities.tools, "tools capability must be declared or no tool is offered");
});

test("initialize carries instructions when given, asks for them each time, and drops them when they fail", async () => {
  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {} } };
  assert.equal("instructions" in (await (async () => { const h = harness(); await h.send(init); return h.seen[0].result; })()), false, "none by default");

  let n = 0;
  const h = harness({ instructions: () => `call inbox (${++n})` });
  await h.send(init);
  await h.send({ ...init, id: 2 });
  assert.deepEqual(h.seen.map((m) => m.result.instructions), ["call inbox (1)", "call inbox (2)"]);

  for (const instructions of [() => { throw new Error("no clone"); }, () => null, () => "  "]) {
    const bad = harness({ instructions });
    await bad.send(init);
    assert.equal("instructions" in bad.seen[0].result, false);
    assert.equal(bad.seen[0].result.serverInfo.name, "cortex", "a failing line never costs the session");
  }
});

test("an unsupported protocol version falls back to one we do support", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.ok(h.seen[0].result.protocolVersion !== "1999-01-01");
  assert.match(h.seen[0].result.protocolVersion, /^\d{4}-\d{2}-\d{2}$/);
});

test("notifications are never answered", async () => {
  // A reply to a message with no id is a protocol violation, and clients differ in how loudly
  // they fail on it. `notifications/initialized` arrives on every single session.
  const h = harness();
  await h.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  await h.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
  assert.deepEqual(h.seen, []);
});

test("tools/list returns the declared tools", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(h.seen[0].result.tools.map((t) => t.name), ["echo"]);
});

test("tools/call routes to the handler and wraps the result as content", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { a: 1 } } });
  const res = h.seen[0].result;
  assert.equal(res.content[0].type, "text");
  assert.deepEqual(JSON.parse(res.content[0].text), { echoed: { a: 1 } });
  assert.ok(!res.isError);
});

test("a throwing tool becomes an error result, not a dead server", async () => {
  // isError on the result, not a JSON-RPC error: the call was delivered, the tool failed. A throw
  // that escapes the loop would take the whole brain down mid-session.
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "boom" } });
  assert.equal(h.seen[0].result.isError, true);
  assert.match(h.seen[0].result.content[0].text, /exploded/);
  await h.send({ jsonrpc: "2.0", id: 5, method: "tools/list" });
  assert.equal(h.seen[1].id, 5, "the server still answers after a tool threw");
});

test("an unknown method returns -32601 rather than silence", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 6, method: "resources/list" });
  assert.equal(h.seen[0].error.code, -32601);
  assert.ok(!("result" in h.seen[0]), "a response carries either result or error, never both");
});

test("ping is answered — clients use it to decide the server is alive", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 7, method: "ping" });
  assert.deepEqual(h.seen[0].result, {});
});

test("a message split across reads is still parsed once complete", async () => {
  const h = harness();
  await h.sendRaw('{"jsonrpc":"2.0","id":8,"me');
  assert.deepEqual(h.seen, [], "a partial line must not be parsed");
  await h.sendRaw('thod":"ping"}\n');
  assert.equal(h.seen[0].id, 8);
});

test("two messages in one read are both handled", async () => {
  const h = harness();
  await h.sendRaw('{"jsonrpc":"2.0","id":9,"method":"ping"}\n{"jsonrpc":"2.0","id":10,"method":"ping"}\n');
  assert.deepEqual(h.seen.map((m) => m.id), [9, 10]);
});

test("unparseable input returns a parse error and the server survives", async () => {
  const h = harness();
  await h.sendRaw("this is not json\n");
  assert.equal(h.seen[0].error.code, -32700);
  await h.send({ jsonrpc: "2.0", id: 11, method: "ping" });
  assert.equal(h.seen[1].id, 11);
});

// ---------------------------------------------------------------------------
// The result cap — every tool result, in one place
// ---------------------------------------------------------------------------

test("a result under the cap is passed through byte for byte", () => {
  const text = JSON.stringify({ a: "x".repeat(100) }, null, 2);
  assert.equal(capResult(text, 1000), text);
});

test("a result over the cap becomes a marked, parseable document that fits", () => {
  // Quotes and newlines double in size when escaped into `partial` — the case a naive slice gets wrong.
  const text = JSON.stringify({ content: 'line "quoted"\n'.repeat(5000) }, null, 2);
  const out = capResult(text, 2000);
  assert.ok(out.length <= 2000, `capped output is ${out.length} characters`);
  const doc = JSON.parse(out);
  assert.equal(doc.truncated, true);
  assert.equal(doc.totalChars, text.length);
  assert.equal(doc.shownChars, doc.partial.length);
  assert.ok(doc.shownChars > 0, "it still shows the start of the result");
  assert.ok(text.startsWith(doc.partial), "the partial is the head of the real result, not a summary");
  assert.match(doc.hint, /Narrow the request/);
});

test("the default cap keeps a result far under Claude Code's 25,000-token MCP limit", () => {
  // Pessimistic 3 characters per token: code and JSON escapes tokenize denser than prose.
  assert.ok(MAX_RESULT_CHARS / 3 < 25_000 * 0.6, `${MAX_RESULT_CHARS} characters could approach the limit`);
});

test("tools/call applies the cap, so no tool can skip it", async () => {
  const h = harness({ maxResultChars: 500, call: async () => ({ big: "y".repeat(5000) }) });
  await h.send({ jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "echo", arguments: {} } });
  const text = h.seen[0].result.content[0].text;
  assert.ok(text.length <= 500);
  assert.equal(JSON.parse(text).truncated, true);
});

test("a line that is JSON and not a request object is answered, and the session goes on", async () => {
  const h = harness();
  for (const line of ["null", "1", '"x"', "true", "[]", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]']) {
    h.seen.length = 0;
    await h.sendRaw(`${line}\n`);
    assert.equal(h.seen.length, 1, line);
    assert.equal(h.seen[0].id, null);
    assert.equal(h.seen[0].error.code, -32600, line);
    await h.send({ jsonrpc: "2.0", id: 7, method: "ping" });
    assert.equal(h.seen[1].id, 7, `the next message after ${line} is answered`);
  }
});

test("null params or arguments are a refused call, not a crash", async () => {
  const h = harness();
  await h.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: null });
  await h.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: null } });
  assert.deepEqual(h.seen.map((m) => m.id), [1, 2]);
  assert.deepEqual(JSON.parse(h.seen[1].result.content[0].text), { echoed: {} });
});

test("a message split inside a character arrives whole, wherever the read cuts it", async () => {
  const text = "плащане 支付 😀";
  const bytes = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "echo", arguments: { text } } }) + "\n");
  const got = [];
  const h = harness({ call: async (name, args) => { got.push(args.text); return {}; } });
  for (let cut = 1; cut < bytes.length; cut++) {
    await h.sendRaw(bytes.subarray(0, cut));
    await h.sendRaw(bytes.subarray(cut));
  }
  assert.equal(got.length, bytes.length - 1);
  assert.deepEqual([...new Set(got)], [text]);
});
