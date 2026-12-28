// cross-map.test.js — `cortex-cross-map.mjs refresh` (#719): a changed edge arrives as a pull request.
//
// Here because it stands on lib/fleet.js. As in fleet.test.js, bare repositories on disk stand behind
// github.com addresses through `insteadOf`, and `gh` is a stand-in that keeps its pull requests in a file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { refresh } from "../../tools/cortex-cross-map.mjs";
import { policyFor } from "../../core/profile.js";
import { tempDir } from "./tmp.js";

const TOOL = fileURLToPath(new URL("../../tools/cortex-cross-map.mjs", import.meta.url));
const GH = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const file = process.env.GH_FAKE_DIR + "/prs.json";
const args = process.argv.slice(2);
const opt = (k) => args[args.indexOf(k) + 1];
const prs = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
const save = () => writeFileSync(file, JSON.stringify(prs));
if (args[1] === "list") console.log(JSON.stringify(prs));
else if (args[1] === "create") {
  prs.push({ number: prs.length + 1, url: "https://github.com/acme/map/pull/" + (prs.length + 1), state: "OPEN", headRefName: opt("--head"), isCrossRepository: false, base: opt("--base"), body: readFileSync(0, "utf8") });
  save(); console.log(prs.at(-1).url);
} else if (args[1] === "edit") { prs[Number(args[2]) - 1].body = readFileSync(0, "utf8"); save(); }
else process.exit(9);
`;
const ROUTER = (path) => `const express = require("express");\nconst router = express.Router();\nrouter.get("${path}", show);\nmodule.exports = router;\n`;

function world() {
  const base = tempDir("cross-map-pr-");
  const remotes = join(base, "remotes");
  mkdirSync(remotes);
  writeFileSync(join(base, "gh.mjs"), GH);
  writeFileSync(join(base, "gitconfig"), `[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[url "${remotes.replace(/\\/g, "/")}/"]\n\tinsteadOf = https://github.com/acme/\n`);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(base, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GH_PATH: join(base, "gh.mjs"), GH_FAKE_DIR: base, HOME: base, USERPROFILE: base };
  for (const k of ["CORTEX_PROFILE", "CORTEX_PII", "CORTEX_DENYLIST", "CORTEX_DESTINATIONS", "CORTEX_ROOT", "AI_OS_ROOT"]) delete env[k];
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString();
  const w = {
    env, git, remote: (n) => join(remotes, n), work: (n) => join(base, n),
    push(name, files) {
      const dir = w.work(name);
      if (!existsSync(dir)) {
        mkdirSync(dir);
        git(dir, "init", "-q");
        git(base, "init", "-q", "--bare", w.remote(name));
        git(dir, "remote", "add", "origin", `https://github.com/acme/${name}`);
      } else git(dir, "pull", "-q", "origin", "main");
      for (const [rel, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), body); }
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "change");
      git(dir, "push", "-q", "origin", "HEAD:main");
    },
    prs: () => (existsSync(join(base, "prs.json")) ? JSON.parse(readFileSync(join(base, "prs.json"), "utf8")) : []),
    settle(i, state) {
      const all = w.prs();
      all[i].state = state;
      writeFileSync(join(base, "prs.json"), JSON.stringify(all));
      if (state === "MERGED") git(w.remote("map"), "update-ref", "refs/heads/main", `refs/heads/${all[i].headRefName}`);
    },
    refs: () => ["web", "api", "map"].map((n) => git(w.remote(n), "for-each-ref")),
    refresh: (more = {}) => refresh(w.work("map"), { env, policy: policyFor("home"), ...more }),
  };
  w.push("web", { "src/pages/Orders.tsx": "export default () => fetch(`/orders/${1}`);\n" });
  w.push("api", { "src/orders.js": ROUTER("/orders/:id") });
  w.push("map", { "fleet.json": JSON.stringify({ format: 1, repositories: ["https://github.com/acme/web", "https://github.com/acme/api"] }) });
  return w;
}

test("the first map is a pull request, a second run opens nothing, and a renamed endpoint is a new one with the changed edge", () => {
  const w = world();
  assert.equal(w.refresh().result, "opened");
  assert.equal(w.refresh().result, "already-open");
  assert.equal(w.prs().length, 1);
  w.settle(0, "MERGED");
  assert.equal(w.refresh().result, "unchanged");

  w.push("api", { "src/orders.js": ROUTER("/purchases/:id") });
  const main = w.git(w.remote("map"), "rev-parse", "main");
  const again = w.refresh();
  assert.equal(again.result, "opened");
  assert.equal(again.diff.changed.length, 1);
  const pr = w.prs()[1];
  assert.equal(pr.base, "main");
  assert.match(pr.body, /\*\*Changed\*\*[\s\S]*was: GET \/orders\/\{\}.*api\/src\/orders\.js[\s\S]*now: .*no handler Cortex can see/);
  assert.equal(w.git(w.remote("map"), "rev-parse", "main"), main, "nothing is merged");
  assert.equal(JSON.parse(w.git(w.remote("map"), "show", `${pr.headRefName}:cross-repo-map.json`)).edges[0].handler, null);
});

test("an open map pull request gets a commit on top, and never a second pull request", () => {
  const w = world();
  w.refresh();
  const branch = w.prs()[0].headRefName;
  const first = w.git(w.remote("map"), "rev-parse", branch).trim();
  w.push("api", { "src/orders.js": ROUTER("/purchases/:id") });
  assert.equal(w.refresh().result, "updated");
  assert.equal(w.prs().length, 1);
  assert.doesNotThrow(() => w.git(w.remote("map"), "merge-base", "--is-ancestor", first, branch), "the branch was rewritten");
  assert.match(w.prs()[0].body, /no handler Cortex can see/);
});

test("a change closed without a merge is not opened again, and the next change is", () => {
  const w = world();
  w.refresh();
  w.settle(0, "CLOSED");
  assert.equal(w.refresh().result, "declined");
  w.push("api", { "src/orders.js": ROUTER("/purchases/:id") });
  assert.equal(w.refresh().result, "opened");
});

test("a dry run, the lab profile and an unreadable repository push nothing", () => {
  const w = world();
  const before = w.refs();
  assert.equal(w.refresh({ dryRun: true }).result, "would-open");
  assert.throws(() => w.refresh({ policy: policyFor("lab") }), /sends nothing off this machine/);
  w.push("map", { "fleet.json": JSON.stringify({ format: 1, repositories: ["https://github.com/acme/web", "https://github.com/acme/gone"] }) });
  assert.throws(() => w.refresh(), /gone could not be read, so no map was made/);
  assert.deepEqual(w.refs().slice(0, 2), before.slice(0, 2));
  assert.equal(w.git(w.remote("map"), "for-each-ref", "--format=%(refname)").trim(), "refs/heads/main");
  assert.deepEqual(w.prs(), []);
});

test("the command builds, asks, and refuses what it does not understand", () => {
  const w = world();
  const run = (cwd, ...a) => spawnSync(process.execPath, [TOOL, ...a], { cwd, env: w.env, encoding: "utf8" });
  const root = dirname(w.work("web"));
  assert.equal(run(root, "build", root, "--out", join(w.work("map"), "cross-repo-map.json")).status, 0);
  const asked = run(w.work("web"), "ask", "GET /orders/:id"); // found in the checkout beside this one
  assert.equal(asked.status, 0, asked.stderr);
  assert.match(asked.stdout, /api\/src\/orders\.js[\s\S]*reached from src\/pages\/Orders\.tsx/);
  assert.equal(run(w.work("web"), "ask", "/nope").status, 1);
  assert.equal(run(w.work("map"), "refresh", "--dryrun").status, 2);
  assert.equal(run(root, "ask", "x", "--map", join(w.work("map"), "fleet.json")).status, 2);
});
