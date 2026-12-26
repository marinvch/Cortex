// A byte-order mark is what Notepad, Visual Studio and PowerShell put in front of a file. JSON.parse
// refuses it, so a manifest saved that way read as "no manifest": its workspaces, scripts and edges
// disappeared and nothing said so. UTF-16 is the same files written by PowerShell 5.1's `>`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeText, isBinary, parseJson, readJson, readTextFile, stripBom } from "../read-text.js";
import { loadDenylist, matchDenylist } from "../denylist.js";
import { loadDestinations } from "../destinations.js";
import { connectorSource } from "../source.js";
import { readRegistry } from "../plugin-registry.js";
import { readStamps } from "../stamp-record.js";
import { readEdits } from "../edit-record.js";
import { tempDir } from "./tmp.js";

const utf16le = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")]);
const utf16be = (s) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, "utf16le").swap16()]);
const utf8bom = (s) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(s, "utf8")]);
const FORMS = { plain: (s) => Buffer.from(s, "utf8"), "UTF-8 BOM": utf8bom, "UTF-16 LE": utf16le, "UTF-16 BE": utf16be };

test("every marked encoding decodes to the same text, with no mark left in it", () => {
  const text = 'import "плащане";\r\n// 日本\n';
  for (const [name, form] of Object.entries(FORMS)) {
    assert.equal(decodeText(form(text)), text, name);
    assert.equal(isBinary(form(text)), false, name);
  }
  assert.equal(stripBom("\uFEFFa\uFEFFb"), "a\uFEFFb", "only the first character is a mark");
});

test("a file cut inside a UTF-16 character still decodes", () => {
  assert.equal(decodeText(utf16be("ab").subarray(0, 5)), "a");
  assert.equal(decodeText(utf16le("ab").subarray(0, 5)), "a");
});

test("binary is a NUL a text file cannot hold, whatever the first bytes are", () => {
  assert.equal(isBinary(Buffer.from([0x4d, 0x5a, 0, 0])), true);
  assert.equal(isBinary(Buffer.from("ab", "utf16le")), true, "UTF-16 with no mark cannot be told from binary");
  assert.equal(isBinary(Buffer.from([0xff, 0xfe, 0, 0, 0x61, 0, 0, 0])), true, "UTF-32 is not UTF-16");
  assert.equal(isBinary(Buffer.alloc(0)), false);
});

test("JSON is read with and without a mark, and a real syntax error still throws", () => {
  assert.deepEqual(parseJson('\uFEFF{"a":1}'), { a: 1 });
  assert.throws(() => parseJson("{"), SyntaxError);
  const dir = tempDir("read-text-");
  for (const [name, form] of Object.entries(FORMS)) {
    const p = join(dir, "x.json");
    writeFileSync(p, form('{"a":"я"}'));
    assert.deepEqual(readJson(p), { a: "я" }, name);
    assert.equal(readTextFile(p), '{"a":"я"}', name);
  }
});

test("the files a person writes for Cortex are read in every one of those encodings", () => {
  for (const [name, form] of Object.entries(FORMS)) {
    const dir = tempDir("read-text-");
    mkdirSync(join(dir, ".cortex"));
    const put = (rel, text) => writeFileSync(join(dir, rel), form(text));

    put("deny", "org: Globex\n");
    const list = loadDenylist({ env: { CORTEX_DENYLIST: join(dir, "deny") } });
    assert.equal(list.problems.length, 0, name);
    assert.equal(matchDenylist("a note about Globex", list).length, 1, `denylist, ${name}`);

    put("dest", "git: git.example.com\n");
    const dest = loadDestinations({ env: { CORTEX_DESTINATIONS: join(dir, "dest") } });
    assert.deepEqual([dest.entries.length, dest.problems.length], [1, 0], `destinations, ${name}`);

    put(".cortex/connector.json", '{"source":"acme/cortex"}');
    assert.equal(connectorSource(dir), "acme/cortex", `connector, ${name}`);

    put("installed_plugins.json", '{"plugins":{}}');
    assert.equal(readRegistry(dir).state, "read", `registry, ${name}`);

    put(".cortex/stamps.json", '{"format":1,"cortex":null,"files":{}}');
    put(".cortex/edits.json", "{}");
    for (const read of [readStamps, readEdits]) {
      try { read(dir); } catch (e) { assert.doesNotMatch(e.message, /not readable as JSON/, `${read.name}, ${name}`); }
    }
  }
});
