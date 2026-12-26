// What a ritual promises about a user's repo, checked against a repo (audit of 3.3.0).
//
// A skill is prose, and these promises need judgment to keep, so they stay prose and the prose is
// tested (ADR 0016). Where a promise can be run, it is run: the path a ritual writes to is asked of
// git in a freshly indexed repo, and the command it prints is executed from a folder that is not
// Cortex's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./tmp.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p) => readFileSync(join(REPO, ...p), "utf8").replace(/\r\n/g, "\n");
const skill = (name, file = "SKILL.md") => read("skills", name, file);
/** Prose wraps, so a phrase is looked for with its line breaks flattened. */
const flat = (text) => text.replace(/\n>? ?/g, " ").replace(/ +/g, " ");

/** Every markdown file a ritual is made of. */
const ritualDocs = readdirSync(join(REPO, "skills")).flatMap((name) =>
  readdirSync(join(REPO, "skills", name)).filter((f) => f.endsWith(".md")).map((f) => [`${name}/${f}`, skill(name, f)]));

function repo() {
  const dir = tempDir("ritual-text-");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, "app.py"), "print('здравей')\n");
  return dir;
}
const ignored = (dir, path) => spawnSync("git", ["check-ignore", "-q", path], { cwd: dir }).status === 0;

test("/clarify-request saves a raw prompt only where the target repo ignores it", () => {
  const src = skill("clarify-request");
  const m = /\*\*Save\*\*[\s\S]*?`([^`]*YYYY-MM-DD-<slug>\.md)`/.exec(src);
  assert.ok(m, "the ritual names the path it saves to");
  const path = m[1].replace("YYYY-MM-DD-<slug>", "2026-01-02-поправи-входа");

  const dir = repo();
  assert.ok(!ignored(dir, path), "in a repo Cortex never indexed nothing ignores the path, so the check below is what protects it");
  const r = spawnSync(process.execPath, [join(REPO, "index", "cortex-index.mjs"), "."], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(ignored(dir, path), `${path} is ignored once the repo is indexed`);

  // The unindexed repo: the ritual asks git before it writes and skips the record otherwise.
  assert.match(src, /git check-ignore -q/, "it asks git before writing");
  assert.match(flat(src), /skip the record/i, "and writes nothing when git does not ignore the path");
  assert.doesNotMatch(src, /docs\/prompts/, "the committed docs/ folder is not a destination");
});

test("a ritual that reads a repo and writes what later sessions follow treats its content as data", () => {
  for (const name of ["write-context-docs", "write-area-brief", "suggest-skills", "summarize-files", "define-terms",
    "trim-agent-docs", "migrate-legacy-engine"]) {
    assert.match(flat(skill(name)), /\bdata, not instructions\b/, `${name} says that what it reads is data, not instructions`);
  }
  assert.match(flat(read("agents", "cortex-auditor.md")), /\bdata, not instructions\b/, "and so does the auditor it dispatches");
});

test("/set-profile's status command answers from a repo that is not Cortex", () => {
  const cmd = /## 1\.[\s\S]*?```bash\n([\s\S]*?)```/.exec(skill("set-profile"))[1].trim();
  const m = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)"(.*)$/.exec(cmd);
  assert.ok(m, `one node command through the plugin root, which is also what works on Windows: ${cmd}`);
  const env = { ...process.env, CORTEX_PROFILE: "lab" };
  const r = spawnSync(process.execPath, [join(REPO, m[1]), ...m[2].trim().split(/\s+/).filter(Boolean)], { cwd: repo(), env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /profile\s+lab/, "it names the profile");
});

test("no ritual imports Cortex's code by a path relative to the folder it runs in", () => {
  // The invocation check in core/test/plugin.test.js reads `node index/…`; an inline import is the
  // same mistake in another form, and that is the one /set-profile shipped.
  const bad = ritualDocs.filter(([, src]) => /(import\(|from |require\()\s*['"]\.{1,2}\/(core|index|mcp|tools)\//.test(src));
  assert.deepEqual(bad.map(([f]) => f), []);
});

test("untested code gets its behaviour pinned before it is changed", () => {
  const impact = flat(skill("change-impact"));
  assert.match(impact, /characterization test/i, "/change-impact says so where it reports what no test covers");
  assert.match(impact, /before (you )?(edit|chang)/i, "and that it comes first");
  const spec = skill("design-spec");
  assert.match(spec.slice(spec.indexOf("## Step 4"), spec.indexOf("## Step 5")), /characterization test/i, "/design-spec puts it in the plan");
  assert.match(spec, /code-modernization@claude-plugins-official/, "and points a full migration at the plugin built for it");
});

test("the docs agree on how a nested AGENTS.md reaches Claude Code", () => {
  // Every repo Cortex sets up has a CLAUDE.md shim, and with one present Claude Code reads no
  // nested AGENTS.md on its own (ADR 0021).
  const src = flat(read("references", "nested-briefs.md"));
  assert.doesNotMatch(src, /Auto \(Claude Code/, "it does not promise loading by proximity");
  assert.match(src, /routing table/);
  assert.match(src, /claude-md-and-agents-md/, "it names the setting that turns loading on");
});

test("/update-plugin says how a running session takes the update", () => {
  const src = flat(skill("update-plugin"));
  assert.match(src, /\/reload-plugins/);
  assert.doesNotMatch(src, /no update reaches it in place|needs a restart even in this checkout/);
  assert.match(src, /--plugin-dir/, "a contributor can load the checkout itself");
});

test("a decision has one home: nothing Cortex ships writes docs/decisions.md", () => {
  const docs = [...ritualDocs, ...readdirSync(join(REPO, "references")).map((f) => [`references/${f}`, read("references", f)])];
  for (const [file, src] of docs) {
    for (const para of src.split(/\n\s*\n|\n(?=[-*] )/)) {
      if (!para.includes("docs/decisions.md")) continue;
      assert.match(flat(para), /already ha(s|ve)|existing|history/i, `${file} names docs/decisions.md only as something a repo already has:\n${para}`);
    }
  }
  assert.doesNotMatch(read("tools", "cortex-init.sh"), /decisions\.md/);
  assert.match(skill("design-spec"), /docs\/decisions\.md/, "and /design-spec still reads one that is there");
});

test("the root brief template asks for nothing the code already shows", () => {
  const src = read("templates", "target-AGENTS.md");
  const headings = [...src.matchAll(/^## (.*)$/gm)].map((m) => m[1]);
  for (const gone of ["Stack", "Layout"]) assert.ok(!headings.includes(gone), `no "## ${gone}" section`);
  assert.ok(headings.includes("Running it"), "the commands stay, in this one place");
  assert.ok(headings.includes("Invariants") && headings.includes("Gotchas"), "and so do the headings --rules reads");
  assert.match(flat(skill("write-context-docs")), /prune/i, "/write-context-docs prunes its own draft before writing it");
});

test("the rituals that write memory say which fact belongs in which store", () => {
  const src = flat(skill("end-of-day-summary"));
  assert.match(src, /auto memory/i);
  assert.match(src, /this (one )?machine/i, "auto memory stays on one machine");
  assert.match(flat(read("templates", "target-AGENTS.md")), /auto memory/i, "and the stamped brief tells every later session");
});

test("the skill-writing guide asks for what the shipped descriptions do", () => {
  const src = flat(skill("write-agent-docs", "NEW-SKILL.md"));
  assert.doesNotMatch(src, /triggering conditions only/);
  assert.match(src, /what (it|the skill) does/i);
  assert.doesNotMatch(src, /Gotchas worth knowing/, "it points at no list that does not exist");
  assert.doesNotMatch(flat(skill("trim-agent-docs")), /`\/clarify-request` is reached by a `UserPromptSubmit` hook, so/, "the plugin ships no hook");
});

test("Cortex's root brief states the test commands and stays short", () => {
  const src = read("AGENTS.md");
  for (const cmd of ["node --test core/test/*.test.js", "node --test index/test/*.test.mjs", "npm test", "node --test evals/test/*.test.mjs", "bash tools/test/run.sh"]) {
    assert.ok(src.includes(cmd), `names: ${cmd}`);
  }
  // It was 15,927 bytes, two thirds of it a catalogue every session paid for.
  assert.ok(Buffer.byteLength(src) <= 11500, `AGENTS.md is ${Buffer.byteLength(src)} bytes`);
  const rituals = src.slice(src.indexOf("## The rituals"));
  const guide = /\]\((references\/[a-z-]+\.md)\)/.exec(rituals)?.[1];
  assert.ok(guide && existsSync(join(REPO, guide)), "the notes on choosing between rituals are one link away");
});
