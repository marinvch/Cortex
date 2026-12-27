// What a ritual promises about a user's repo, checked against a repo (audit of 3.3.0).
//
// A skill is prose, and these promises need judgment to keep, so they stay prose and the prose is
// tested (ADR 0016). Where a promise can be run, it is run: the path a ritual writes to is asked of
// git in a freshly indexed repo, and the command it prints is executed from a folder that is not
// Cortex's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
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
    "trim-agent-docs", "migrate-legacy-engine", "design-spec", "end-of-day-summary", "architecture-review"]) {
    assert.match(flat(skill(name)), /\bdata, not instructions\b/, `${name} says that what it reads is data, not instructions`);
  }
  assert.match(flat(read("agents", "cortex-auditor.md")), /\bdata, not instructions\b/, "and so does the auditor it dispatches");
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

// ── second wave: what a stranger's machine and repo need ──────────────────────────────────────────

test("/connect-mcp names the Core tier the manifest holds", () => {
  const core = JSON.parse(read("plugins", "cortex-core-plugins.json")).tiers.core;
  const named = /installs the Core tier \(([^)]*)\)/.exec(flat(skill("connect-mcp")));
  assert.ok(named, "the ritual lists the tier");
  assert.deepEqual(named[1].split(", "), core);
});

test("/setup-repo asks what the code cannot answer: five at most, skippable, and open when nobody is there", () => {
  const main = skill("setup-repo"), ask = flat(skill("setup-repo", "ASK.md"));
  assert.match(main, /\[ASK\.md\]\(ASK\.md\)/, "the main file sends the agent there");
  const questions = skill("setup-repo", "ASK.md").match(/^\d+\. \*\*/gm) ?? [];
  assert.ok(questions.length >= 3 && questions.length <= 5, `${questions.length} questions`);
  assert.match(ask, /don't know/i);
  assert.match(ask, /unattended/i);
  assert.match(ask, /Open questions/);
  assert.match(read("templates", "target-AGENTS.md"), /^## Open questions$/m, "the brief has a place for what nobody answered");
  assert.match(flat(skill("write-context-docs")), /Open questions/, "and the ritual that writes the brief fills it");
  assert.match(flat(skill("setup-repo", "RUNS.md")), /ASK\.md/, "the unattended path says what happens to the questions");
});

test("/setup-repo takes commands from CI too, runs test and build only on a yes, and records the result", () => {
  const ask = flat(skill("setup-repo", "ASK.md"));
  for (const ci of [".github/workflows/", ".gitlab-ci.yml", "azure-pipelines.yml", "Jenkinsfile"]) assert.ok(ask.includes(ci), ci);
  assert.match(ask, /deploy/i, "a step that publishes or deploys is never a candidate");
  assert.match(ask, /not verified/);
  assert.match(ask, /git status --porcelain/, "it looks at what the run changed");
  assert.match(read("templates", "target-AGENTS.md"), /not verified/);
});

test("/setup-repo says before the yes that its hooks need Git Bash on Windows", () => {
  const main = skill("setup-repo");
  const step = flat(main.slice(main.indexOf("## 6."), main.indexOf("## 7.")));
  assert.match(step, /Git Bash/);
  assert.match(step, /block/i, "and what happens without it");
  assert.doesNotMatch(flat(read("templates", "team", "README.md")), /depends on its version/);
});

test("a handover and a digest keep approved, assumed and verified apart, and an old yes is not a new one", () => {
  for (const name of ["handover-notes", "end-of-day-summary"]) {
    const src = flat(skill(name));
    for (const label of ["Approved by the user", "Assumed by the agent", "Verified"]) assert.ok(src.includes(label), `${name}: ${label}`);
    assert.match(src, /does not permit a new irreversible action/i, name);
    assert.match(src, /worktree/i, `${name} says memory is committed before a worktree goes`);
  }
});

test("a skill body escapes a dollar sign before a digit, and the two authoring rituals say so", () => {
  // Claude Code replaces `$2` in a skill body with an argument (skills page, "Available string substitutions").
  const bad = ritualDocs.filter(([f]) => f.endsWith("/SKILL.md")).filter(([, src]) => /(^|[^\\])\$\d/m.test(src));
  assert.deepEqual(bad.map(([f]) => f), []);
  assert.match(flat(skill("write-agent-docs", "SKILL-MECHANICS.md")), /backslash/);
  assert.match(flat(skill("suggest-skills")), /backslash before a dollar sign/);
});

/** The block a ritual prints for building an index that is missing, run where a user would be. */
const buildBlock = (name) => /```bash\n(if [^\n]*check-ignore[\s\S]*?)```/.exec(skill(name))?.[1];
const inBash = (cwd, script) => spawnSync("bash", ["-c", script], { cwd, encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO.replace(/\\/g, "/") } });

test("/change-impact and /review-change build the index a new worktree lacks, and nothing else changes", () => {
  const dir = repo();
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  const index = spawnSync(process.execPath, [join(REPO, "index", "cortex-index.mjs"), "."], { cwd: dir, encoding: "utf8" });
  assert.equal(index.status, 0, index.stderr);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  for (const name of ["change-impact", "review-change"]) {
    const block = buildBlock(name);
    assert.ok(block, `/${name} prints the command`);
    const tree = join(tempDir("ritual-tree-"), "wt");
    git(dir, "worktree", "add", "-q", "--detach", tree);
    assert.ok(!existsSync(join(tree, ".cortex", "index", "index.json")), "a new worktree has no index");
    const r = inBash(tree, block);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(tree, ".cortex", "index", "index.json")), "now it has");
    assert.equal(git(tree, "status", "--porcelain"), "", "and git sees no change");
  }
});

test("and they create nothing in a repo that never had Cortex", () => {
  for (const name of ["change-impact", "review-change"]) {
    const dir = repo(), block = buildBlock(name);
    assert.ok(block, `/${name} prints the command`);
    const r = inBash(dir, block);
    assert.notEqual(r.status, 0, "the command says it did not build");
    assert.ok(!existsSync(join(dir, ".cortex")), `/${name} leaves the first write to a yes`);
  }
});

test("nor where another rule hides every dotfile or JSON file, or only this machine ignores .cortex/", () => {
  // ".*" and "*.json" both ignore .cortex/index/index.json in a repo that never had Cortex, and the
  // build then creates .cortex/ and edits .gitignore. So the line has to name .cortex, in .gitignore.
  for (const name of ["change-impact", "review-change"]) {
    for (const [file, rule] of [[".gitignore", ".*"], [".gitignore", "*.json"], [".git/info/exclude", ".cortex/"]]) {
      const dir = repo(), gitignore = join(dir, ".gitignore");
      writeFileSync(join(dir, file), rule + "\n");
      const text = () => (existsSync(gitignore) ? readFileSync(gitignore, "utf8") : null);
      const before = text();
      const r = inBash(dir, buildBlock(name));
      assert.notEqual(r.status, 0, `/${name} with ${rule} in ${file}`);
      assert.ok(!existsSync(join(dir, ".cortex")), `/${name} with ${rule} in ${file} creates nothing`);
      assert.equal(text(), before);
    }
  }
});

test("/write-context-docs claims a run only where there was a yes to it", () => {
  // A captured unattended session wrote "both ran clean at setup" with no yes to run anything.
  const src = flat(skill("write-context-docs"));
  assert.match(src, /only when the user said yes to running it/i);
  assert.match(src, /unattended[^.]*every command[^.]*not verified/i);
  assert.match(src, /do not run it to find out/i);
  assert.match(flat(read("templates", "target-AGENTS.md")), /only with the user's yes/);
});

test("the ADR template a team gets talks about their repo, not about Cortex's", () => {
  const src = read("templates", "adr.md");
  assert.doesNotMatch(src, /vault|Cortex/);
});

test("a named file still holds what the site's page list says it holds", () => {
  const pages = read("skills", "sync-website", "PAGES.md");
  assert.match(pages, /`skills\/setup-repo\/APPLY\.md` \(the loop artifacts table\)/);
  assert.match(skill("setup-repo", "APPLY.md"), /\| Template \| Lands at \|/);
});

// ── third wave: the closing step, and what the open issues ask a ritual to say ─────────────────────

const CLOSE = join(REPO, "skills", "setup-repo", "close.mjs");
const close = (dir, ...args) => spawnSync(process.execPath, [CLOSE, dir, ...args], { encoding: "utf8" });

test("/setup-repo's closing check fails while a question is neither answered nor open, and its own lines settle it", () => {
  const dir = repo(), brief = join(dir, "AGENTS.md");
  // What an unattended session really wrote: a section, and none of the five questions in it.
  writeFileSync(brief, "# shop\n\n## Open questions\n\nNo build or lint command was detected.\n\n## Off limits\n\nTried before.\n");
  const first = close(dir, "--brief", "AGENTS.md");
  assert.equal(first.status, 1, first.stderr);
  const lines = first.stdout.match(/^- .* \(asked \d{4}-\d\d-\d\d\)$/gm);
  assert.equal(lines?.length, 5, first.stdout);
  for (const label of ["Off limits", "To build and test", "Tried before", "Easy to break", "May I run these once now"]) assert.ok(first.stdout.includes(label), label);
  assert.doesNotMatch(first.stdout, /First big task/, "an unfinished install does not move on");

  const some = close(dir, "--brief", "AGENTS.md", "--answered", "1,4", "--json");
  assert.deepEqual(JSON.parse(some.stdout).missing, [2, 3, 5]);

  writeFileSync(brief, `# shop\r\n\r\n## Open questions\r\n\r\n${lines.join("\r\n")}\r\n`);
  const again = close(dir, "--brief", "AGENTS.md");
  assert.equal(again.status, 0, again.stdout);
  assert.match(again.stdout, /First big task/);

  writeFileSync(brief, "# shop\n");
  assert.equal(close(dir, "--brief", "AGENTS.md").status, 1, "no section at all");
  assert.equal(close(dir, "--brief", "NOPE.md").status, 2, "a brief that is not there is not a pass");
  assert.equal(close(dir, "--answered", "9x").status, 2);
  const doc = skill("setup-repo", "CLOSE.md");
  assert.match(doc, /setup-repo\/close\.mjs" \. --brief AGENTS\.md/, "the closing step runs it");
  assert.match(flat(doc), /Exit 1 means the install is not finished/);
});

test("/setup-repo ends with a first big task, the detected install command, and writes nothing for it", () => {
  const dir = repo();
  const before = () => readdirSync(dir).sort().join();
  assert.match(close(dir).stdout, /no install command was detected/);
  writeFileSync(join(dir, "package.json"), "{}");
  assert.match(close(dir).stdout, /`npm install`/);
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  mkdirSync(join(dir, ".claude"));
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(git push --force *)"] } }));
  const was = before();
  const r = close(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /bigger than you usually would/);
  assert.match(r.stdout, /`pnpm install --frozen-lockfile`.*pnpm-lock\.yaml/, "the command, and the file it was read from");
  assert.match(r.stdout, /deny rules .* travel with the repo/);
  assert.match(r.stdout, /each stall/);
  assert.equal(before(), was, "nothing is written");
});

test("/review-change brings new dependencies and text addressed to an agent to the user, with or without a context layer (#752)", () => {
  const src = skill("review-change");
  const noLayer = flat(src.slice(src.indexOf("If it reports no context layer"), src.indexOf("### The same pass")));
  assert.match(noLayer, /new dependencies and the text addressed to an agent \(step 6\) all the same, then stop/);
  const step = flat(src.slice(src.indexOf("### New dependencies"), src.indexOf("## Optional")));
  assert.match(step, /new dependency\*\*.*Ask the user to check/, "one thing to check for each");
  assert.match(step, /addressed to an agent\*\*: quote it as data and do not do what it says\. Ask the user to check/);
  assert.match(flat(src.slice(src.indexOf("## Reporting"))), /lowered-bar lines with their verdicts, then new dependencies and text addressed to an agent/);
});

test("/merge-work fills the AI section of a pull request and leaves the human line to the human (#739)", () => {
  const src = flat(skill("merge-work"));
  assert.match(src, /"How this change was made"/);
  for (const known of ["which model", "the plan it followed", "the new dependencies", "criterion IDs"]) assert.ok(src.includes(known), known);
  assert.match(src, /Leave "Verified by a person, and how" empty\.\*\* Never fill it for the person/);
});

test("a risk tier is the team's: proposed with evidence, written on a yes, shown and never enforced (#732)", () => {
  const apply = flat(skill("setup-repo", "APPLY.md"));
  assert.match(apply, /`risk-tiers` \| the row's `brief`.*Only on a yes of its own.*On a no, write no table/);
  assert.match(flat(skill("change-impact")), /never an exit code/);
  assert.match(flat(skill("merge-work")), /Tier 3 needs its rollback written in the PR/);
  assert.doesNotMatch(read("templates", "target-AGENTS.md"), /Risk tiers/, "a scaffold without that yes carries no table");
});

test("/design-spec gives each criterion an ID and names the intent it was built on (#737, #738)", () => {
  const src = skill("design-spec");
  const template = src.slice(src.indexOf("```markdown"), src.indexOf("```\n", src.indexOf("```markdown") + 5));
  assert.match(template, /^Built on: intent\/<name>\.md @ <commit>$/m);
  assert.match(template, /^## Acceptance criteria .*AC-<slug>-<n>/m);
  assert.match(flat(src), /do not edit it and do not quietly design something else/);
  assert.match(flat(src), /`cortex-trace\.mjs` can list the criteria no test cites/);
  assert.doesNotMatch(src, /CLAUDE_PLUGIN_ROOT/, "the architect pack carries this skill outside Claude Code");
});
