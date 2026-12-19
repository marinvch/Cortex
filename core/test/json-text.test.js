// json-text.js — the text insertion both JSON writers share (index/lib/shared-plugin.mjs and
// tools/cortex-setup.mjs). What matters is that only the inserted entry changes: every other byte,
// the file's indentation and its line endings stay what they were.

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendItems, arrayAt, insertUnder, memberAt, objectAt, removeItems, skipWs, textStyle } from "../json-text.js";

const add = (t, key, name, value) => {
  const root = skipWs(t, 0);
  return insertUnder(t, root, key, name, value, textStyle(t, root));
};

test("a new top-level key goes at the end of the root, in the file's own indent", () => {
  const t = '{\n    "a": [1, 2, 3],\n    "b": "x"\n}\n';
  const out = add(t, "servers", "cortex", { command: "node" });
  assert.equal(out, '{\n    "a": [1, 2, 3],\n    "b": "x",\n    "servers": {\n        "cortex": {\n            "command": "node"\n        }\n    }\n}\n');
  assert.deepEqual(JSON.parse(out), { a: [1, 2, 3], b: "x", servers: { cortex: { command: "node" } } });
});

test("an existing key gains the entry as its last member; its other members are untouched", () => {
  const t = '{\r\n  "servers": {\r\n    "other": { "command": "x", "args": [ "a",  "b" ] }\r\n  }\r\n}\r\n';
  const out = add(t, "servers", "cortex", { command: "node" });
  assert.ok(out.startsWith('{\r\n  "servers": {\r\n    "other": { "command": "x", "args": [ "a",  "b" ] },'), "the inline object keeps its spacing");
  assert.ok(!out.replace(/\r\n/g, "").includes("\n"), "CRLF stays CRLF");
  assert.deepEqual(Object.keys(JSON.parse(out).servers), ["other", "cortex"]);
});

test("a one-line object stays one line, and an empty one is opened up", () => {
  assert.equal(add('{"a": 1}', "s", "c", 1), '{"a": 1, "s": {"c":1}}');
  assert.deepEqual(JSON.parse(add("{}\n", "s", "c", { x: 1 })), { s: { c: { x: 1 } } });
  assert.deepEqual(JSON.parse(add('{ "s": {} }', "s", "c", 2)), { s: { c: 2 } });
});

test("a key written twice gains the entry in the occurrence JSON.parse keeps — the last", () => {
  const t = '{\n  "s": { "a": 1 },\n  "s": { "b": 2 }\n}\n';
  assert.deepEqual(JSON.parse(add(t, "s", "c", 3)).s, { b: 2, c: 3 });
});

// --- arrays: index/lib/guards.mjs appends deny rules and a hook group -------------------------------

/** Append `values` to the array under top-level key `key`. */
const push = (t, key, values) => {
  const root = skipWs(t, 0);
  return appendItems(t, memberAt(t, root, key).valueStart, values, textStyle(t, root));
};

test("an array's items are found, strings with brackets and commas included", () => {
  const t = '{"a": [1, "x ] , y", {"b": [2]}, [3]]}';
  const { items } = arrayAt(t, memberAt(t, 0, "a").valueStart);
  assert.deepEqual(items.map((i) => JSON.parse(t.slice(i.start, i.end))), [1, "x ] , y", { b: [2] }, [3]]);
  assert.deepEqual(arrayAt("[ ]", 0).items, []);
  assert.equal(memberAt('{"a": 1}', 0, "z"), null);
});

test("a multi-line array gains items on their own lines at its items' indent; nothing else moves", () => {
  const t = '{\n    "deny": [\n        "Read(./a)"\n    ],\n    "x": 1\n}\n';
  const out = push(t, "deny", ["Read(./.env)", "Bash(rm -rf *)"]);
  assert.equal(out, '{\n    "deny": [\n        "Read(./a)",\n        "Read(./.env)",\n        "Bash(rm -rf *)"\n    ],\n    "x": 1\n}\n');
});

test("a one-line array stays one line, an empty one is opened up, and CRLF stays CRLF", () => {
  assert.equal(push('{"d": ["a"]}', "d", ["b"]), '{"d": ["a", "b"]}');
  assert.deepEqual(JSON.parse(push('{"d": []}', "d", ["a", "b"])).d, ["a", "b"]);
  const crlf = push('{\r\n  "d": [\r\n    "a"\r\n  ]\r\n}\r\n', "d", [{ matcher: "Bash", hooks: [] }]);
  assert.ok(!crlf.replace(/\r\n/g, "").includes("\n"), "CRLF stays CRLF");
  assert.deepEqual(JSON.parse(crlf).d, ["a", { matcher: "Bash", hooks: [] }]);
  assert.equal(push('{"d": [1]}', "d", []), '{"d": [1]}', "nothing to add changes nothing");
});

test("strings holding braces, quotes and escapes do not move the scanner", () => {
  const t = '{\n  "k": "a } \\" { ]",\n  "s": { "x": "}" }\n}\n';
  const members = objectAt(t, 0).members.map((m) => m.key);
  assert.deepEqual(members, ["k", "s"]);
  assert.deepEqual(JSON.parse(add(t, "s", "c", true)).s, { x: "}", c: true });
});

test("removeItems takes out every matching item with its separator, in one-line and multi-line arrays", () => {
  const rm = (t, values) => removeItems(t, t.indexOf("["), values);
  assert.equal(rm('{"a": ["x", "y", "z"]}', ["y"]), '{"a": ["x", "z"]}');
  assert.equal(rm('{"a": ["x", "y", "z"]}', ["z"]), '{"a": ["x", "y"]}');
  assert.equal(rm('{"a": ["x", "y", "z"]}', ["x"]), '{"a": ["y", "z"]}');
  assert.equal(rm('{"a": ["x"]}', ["x"]), '{"a": []}');
  assert.equal(rm('{"a": ["x", "y", "x"]}', ["x"]), '{"a": ["y"]}', "a duplicate goes too");
  assert.equal(rm('{"a": ["x", "y"]}', ["q"]), '{"a": ["x", "y"]}', "nothing to remove, the same text");
  const crlf = '{\r\n  "a": [\r\n    "x",\r\n    "y",\r\n    "z"\r\n  ]\r\n}\r\n';
  assert.equal(rm(crlf, ["y"]), '{\r\n  "a": [\r\n    "x",\r\n    "z"\r\n  ]\r\n}\r\n');
  assert.equal(rm(crlf, ["z"]), '{\r\n  "a": [\r\n    "x",\r\n    "y"\r\n  ]\r\n}\r\n');
  assert.equal(rm(crlf, ["y", "z"]), '{\r\n  "a": [\r\n    "x"\r\n  ]\r\n}\r\n');
  assert.deepEqual(JSON.parse(rm(crlf, ["x", "y", "z"])), { a: [] });
});
