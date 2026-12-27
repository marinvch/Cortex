// stdout.test.js — a command that prints and exits has printed all of it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (rel) => new URL(`../../${rel}`, import.meta.url);

test("a megabyte written to a pipe nobody reads yet survives process.exit", async () => {
  const code = `await import(${JSON.stringify(at("core/stdout.js").href)}); console.log("x".repeat(1 << 20)); process.exit(0);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  // Nothing here reads for a while, so the pipe fills. Blocked, not awaited: Node throws away the output of a
  // child that exits before anybody listens, and the listener is attached in the same turn as this.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  let size = 0;
  for await (const chunk of child.stdout) size += chunk.length;
  assert.equal(size, (1 << 20) + 1);
});

test("every command that calls process.exit loads it, itself or through open.mjs", () => {
  const commands = ["index", "tools"].flatMap((d) => readdirSync(at(d)).filter((f) => f.endsWith(".mjs")).map((f) => `${d}/${f}`));
  const exits = [...commands, "mcp/cortex.js"].filter((f) => /process\.exit\(/.test(readFileSync(at(f), "utf8")));
  assert.ok(exits.length > 30, `only ${exits.length} commands found under ${fileURLToPath(at(""))}`);
  const loads = (f) => /^import ["']\.\.\/core\/stdout\.js["'];|^import .* from ["']\.\.?\/(index\/)?lib\/open\.mjs["'];/m.test(readFileSync(at(f), "utf8"));
  assert.deepEqual(exits.filter((f) => !loads(f)), []);
  assert.match(readFileSync(at("index/lib/open.mjs"), "utf8"), /^import "\.\.\/\.\.\/core\/stdout\.js";/m);
});
