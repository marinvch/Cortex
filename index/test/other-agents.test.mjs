// The loop reads whether an agent's config holds a `cortex` server; tools/_setup-agents.mjs decides
// the same thing when it writes. index/ does not import tools/, so there are two readers, and this
// holds them together: keep ↔ served, add ↔ not served, ConfigUnreadable ↔ problem (#708).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loopPlan, readLoopState } from "../lib/loop.mjs";
import * as reading from "../lib/other-agents.mjs";
import { ConfigUnreadable, INBOX_LINE, OLD_INBOX_LINE, entryFor, mergeJsonServer } from "../../tools/_setup-agents.mjs";

const AGENTS = [
  { agent: "copilot", label: ".vscode/mcp.json", key: "servers" },
  { agent: "gemini", label: ".gemini/settings.json", key: "mcpServers" },
];

// `null` is no file at all: the agent shows only by its directory.
const CASES = (key) => [
  ["no file", null],
  ["an empty file", ""],
  ["no servers yet", "{}"],
  ["another server", `{ "${key}": { "other": { "command": "x" } } }`],
  ["a cortex entry", `{ "${key}": { "cortex": { "command": "node" } } }`],
  ["a cortex entry that is not an object", `{ "${key}": { "cortex": false } }`],
  ["a BOM before a cortex entry", `﻿{ "${key}": { "cortex": {} } }`],
  ["a BOM before an empty object", "﻿{}"],
  ["a top that is not an object", "[]"],
  ["a null document", "null"],
  ["servers that are not an object", `{ "${key}": [] }`],
  ["comments", `{\n  // ours\n  "${key}": {}\n}`],
  ["a trailing comma", `{ "${key}": {}, }`],
];

const writer = (text, { agent, label, key }) => {
  try {
    return mergeJsonServer(text, { label, key, entry: entryFor(agent) }).action === "keep" ? "served" : "not served";
  } catch (e) {
    if (!(e instanceof ConfigUnreadable)) throw e;
    return "problem";
  }
};

const reader = (root, agent) => {
  const found = readLoopState(root, null).otherAgents?.detected.find((d) => d.agent === agent);
  assert.ok(found, `${agent} was not detected`);
  if (found.problem) return "problem";
  return found.served ? "served" : "not served";
};

const fixture = (label, build) => {
  const root = mkdtempSync(join(tmpdir(), "cortex-agents-"));
  mkdirSync(join(root, dirname(label)), { recursive: true });
  build(join(root, label));
  return root;
};

test("the loop's reader of agent configs agrees with the writer on every shape of file", () => {
  for (const spec of AGENTS) {
    for (const [name, text] of CASES(spec.key)) {
      const root = fixture(spec.label, (at) => text !== null && writeFileSync(at, text));
      assert.equal(reader(root, spec.agent), writer(text, spec), `${spec.label}: ${name}`);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a directory where the config should be is a problem, never a throw", () => {
  // cortex-setup refuses it too: "is not a file".
  for (const spec of AGENTS) {
    const root = fixture(spec.label, (at) => mkdirSync(at));
    assert.equal(reader(root, spec.agent), "problem", spec.label);
    rmSync(root, { recursive: true, force: true });
  }
});

// --- the inbox line -------------------------------------------------------------------------------

const SETUP_CLI = fileURLToPath(new URL("../../tools/cortex-setup.mjs", import.meta.url));

const teamRepo = (brief) => {
  const root = mkdtempSync(join(tmpdir(), "cortex-agents-"));
  for (const dir of [".gemini", ".cortex"]) mkdirSync(join(root, dir));
  writeFileSync(join(root, ".gemini/settings.json"), "{}");
  writeFileSync(join(root, ".cortex/connector.json"), "{}");
  writeFileSync(join(root, "AGENTS.md"), brief);
  return root;
};

test("the reader's inbox lines are the writer's, word for word", () => {
  assert.equal(reading.INBOX_LINE, INBOX_LINE);
  assert.equal(reading.OLD_INBOX_LINE, OLD_INBOX_LINE);
});

test("on a team's repo the row lists exactly the files cortex-setup would write", () => {
  const briefs = {
    "no inbox line": "# brief\n",
    "the line": `# brief\n\n${INBOX_LINE}\n`,
    "the older line": `# brief\n\n${OLD_INBOX_LINE}\n`,
    "a sentence of the team's own that only resembles it": "# brief\n\nAlways call the Cortex `inbox` tool first.\n",
  };
  for (const [name, brief] of Object.entries(briefs)) {
    const root = teamRepo(brief);
    const run = spawnSync(process.execPath, [SETUP_CLI, "--agents", "gemini", "--repo", root, "--dry-run", "--json"], {
      encoding: "utf8",
      env: { ...process.env, HOME: root, USERPROFILE: root },
    });
    assert.equal(run.status, 0, run.stderr);
    const writes = JSON.parse(run.stdout).files.filter((f) => f.action === "add").map((f) => f.path);
    const row = loopPlan(root, null).missing.find((r) => r.id === "other-agents");
    assert.deepEqual([...row.paths].sort(), writes.sort(), name);
    rmSync(root, { recursive: true, force: true });
  }
});

// --- a config that cannot be read -----------------------------------------------------------------

const cannotDenyReading = process.platform === "win32" || process.getuid?.() === 0;

test("a config that cannot be read blocks the row and says so, not that it is bad JSON", { skip: cannotDenyReading && "chmod does not deny reading here" }, () => {
  for (const spec of AGENTS) {
    const root = fixture(spec.label, (at) => {
      writeFileSync(at, "{}");
      chmodSync(at, 0o000);
    });
    const row = loopPlan(root, null).blocked.find((r) => r.id === "other-agents");
    assert.ok(row, `${spec.label}: the row is blocked`);
    assert.ok(row.why.includes(spec.label), row.why);
    assert.match(row.why, /EACCES/);
    assert.doesNotMatch(row.why, /not plain JSON|comments or trailing commas/);
    chmodSync(join(root, spec.label), 0o600);
    rmSync(root, { recursive: true, force: true });
  }
});
