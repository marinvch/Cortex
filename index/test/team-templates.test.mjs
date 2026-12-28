// team-templates.test.mjs — the agent-team role templates are fit to stamp before anything stamps them.
//
// templates/team/ holds one Claude Code subagent per role (docs/specs/2026-09-28-agent-team-design.md).
// /setup-repo writes them through its `team` loop row (lib/team.mjs, team.test.mjs), and this pins what that
// row relies on:
//
//   - rendered with realistic values and committed at `.claude/agents/<role>.md`, every file passes
//     every claude-setup check (roadmap Q9), with a positive control proving the checker saw them;
//   - rendering is reproducible, and through the CLI /setup-repo will use, because stamps.json records
//     the values and re-renders from them;
//   - each role carries the tools the spec's roster table gives it and no more, and the two
//     read-only roles cannot edit;
//   - every placeholder is documented in templates/team/README.md, and nothing documented is unused;
//   - the prose the design depends on is there: the citation rule, the scoped-brief rule, the debate
//     pointer, the verifier's discipline in the Reviewer, and the Tester's fence: a hook declared in
//     its own frontmatter, running templates/team/test-paths.sh (behaviour: tools/test/test-paths.test.sh);
//   - the playbook appended to CLAUDE.md and the `team` skill (spec T1, T2, T5): stamped into the same
//     fixture, they pass the checker and the skill-frontmatter rules, the playbook names only the roles
//     that were stamped and has the session ask rather than decide, and the skill holds the debate's
//     round limit and its citation rule.

import { tempDir } from "./tmp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildIndex } from "../lib/build.mjs";
import { claudeSetupFindings, readFrontmatter } from "../lib/claude-setup.mjs";
import { placeholdersOf, renderTemplate, unfilledPlaceholders } from "../lib/placeholders.mjs";
import { rule } from "../../core/claude-code.js";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const TEAM = join(REPO, "templates", "team");
const STAMPS_CLI = join(REPO, "index", "cortex-stamps.mjs");

/** The roster, and each role's tools, as the spec's table gives them. */
const ROSTER = {
  architect: { tools: ["Read", "Grep", "Glob", "Bash"], readOnly: true },
  implementer: { tools: ["Read", "Edit", "Write", "Bash"], readOnly: false },
  tester: { tools: ["Read", "Grep", "Glob", "Bash", "Edit", "Write"], readOnly: false },
  reviewer: { tools: ["Read", "Grep", "Glob", "Bash"], readOnly: true },
  "project-manager": { tools: ["Read", "Grep", "Glob", "Bash", "Edit", "Write"], readOnly: false },
};
const ROLES = Object.keys(ROSTER);
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/** Values of the shape /setup-repo will fill from a real repo — a TypeScript service with two briefs. */
const VALUES = {
  TEST_CMD: "npm test",
  RUN: "npm run dev",
  ADR_DIR: "docs/adr/",
  TEST_PATHS: "`test/**`, `src/**/*.test.ts`",
  PLAN_DIRS: "`intent/`, `docs/plans/`",
  SCOPED_BRIEFS: "   - `src/billing/AGENTS.md`\n   - `src/auth/AGENTS.md`",
  TEST_GLOBS: '  "*/test/*"\n  "*.test.ts"',
  ROSTER: "`architect`, `implementer`, `tester`, `reviewer`",
  DEBATE_ROUNDS: "2",
};

/** Every template file, by the name the README's "Used by" column gives it. */
const TEMPLATES = {
  ...Object.fromEntries(ROLES.map((r) => [r, `${r}.md`])),
  "test-paths": "test-paths.sh",
  playbook: "playbook.md",
  "team-skill": "team-skill.md",
  "team-choice": "team-choice.md",
};
const FRONTMATTER_CLI = join(REPO, "tools", "cortex-frontmatter.mjs");
const FENCE_CMD = 'bash "${CLAUDE_PROJECT_DIR}/.claude/hooks/test-paths.sh" || exit 2';

const source = (name) => readFileSync(join(TEAM, TEMPLATES[name]), "utf8");
const render = (role, values = VALUES) => renderTemplate(source(role), values);
const toolList = (v) => (v === undefined ? [] : Array.isArray(v) ? v : String(v).split(/[,\s]+/).filter(Boolean));

/** The README's placeholder table: name → the roles it says use it. */
function documented() {
  const readme = readFileSync(join(TEAM, "README.md"), "utf8").replace(/\r\n/g, "\n");
  const out = new Map();
  for (const line of readme.split("\n")) {
    const m = line.match(/^\|\s*`\{\{([A-Z_]+)\}\}`\s*\|([^|]*)\|/);
    if (m) out.set(m[1], [...m[2].matchAll(/`([a-z-]+)`/g)].map((x) => x[1]).sort());
  }
  return out;
}

/** Every placeholder a template uses: name → the templates using it. */
function used() {
  const out = new Map();
  for (const role of Object.keys(TEMPLATES)) {
    for (const token of placeholdersOf(source(role))) {
      const name = token.slice(2, -2).trim();
      out.set(name, [...(out.get(name) ?? []), role].sort());
    }
  }
  return out;
}

/**
 * A repo shaped like one /setup-repo serves, with each role stamped where step 14 will put it: the agents
 * in .claude/agents/, the fence in .claude/hooks/, the skill in .claude/skills/team/, and the playbook
 * appended to a CLAUDE.md that already carries the verification block.
 */
function stamp(bodies, { playbook = render("playbook"), skill = render("team-skill") } = {}) {
  const root = tempDir("cortex-team-");
  execFileSync("git", ["init", "-q", "."], { cwd: root });
  execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
  execFileSync("git", ["config", "user.name", "t"], { cwd: root });
  const put = (rel, body) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put("package.json", JSON.stringify({ name: "demo", scripts: { test: "node --test", dev: "node src/app.js" } }, null, 2));
  put("src/app.js", "export const app = () => 1;\n");
  put("src/billing/AGENTS.md", "# billing\n");
  put("AGENTS.md", "# demo\n");
  const verification = readFileSync(join(REPO, "templates", "loop", "verification.md"), "utf8").replace(/\{\{[^}]+\}\}/g, "value");
  put("CLAUDE.md", `@AGENTS.md\n\n${verification}\n${playbook}`);
  put(".claude/skills/team/SKILL.md", skill);
  for (const [role, body] of Object.entries(bodies)) put(`.claude/agents/${role}.md`, body);
  put(".claude/hooks/test-paths.sh", render("test-paths"));
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["update-index", "--chmod=+x", ".claude/hooks/test-paths.sh"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "stamp"], { cwd: root });
  return root;
}

const findingsFor = (bodies, extra) => {
  const root = stamp(bodies, extra);
  return claudeSetupFindings(buildIndex(root), root).map((f) => `${f.kind}: ${f.evidence.join(" | ")}`);
};
const allRendered = (values = VALUES) => Object.fromEntries(ROLES.map((r) => [r, render(r, values)]));

// --- the roster ---------------------------------------------------------------------------------

test("templates/team holds exactly the five roles, the fence, the playbook, its optional default, the team skill and a README", () => {
  const files = readdirSync(TEAM).sort();
  assert.deepEqual(files, [...Object.values(TEMPLATES), "README.md"].sort());
});

test("no team template is git-ignored — the repo's `team/` rule caught the whole directory once", () => {
  // .gitignore keeps a private team-brain clone out with an unanchored `team/`, which also matched
  // templates/team/. Every test here passed on the author's disk while the files would never have
  // been committed, so CI and every installed plugin would have had none of them.
  const files = readdirSync(TEAM).map((f) => `templates/team/${f}`);
  let ignored = "";
  try {
    ignored = execFileSync("git", ["check-ignore", "--no-index", ...files], { cwd: REPO, encoding: "utf8" });
  } catch (e) {
    if (e.status !== 1) throw e; // 1 is git's "nothing is ignored"
  }
  assert.equal(ignored.trim(), "", "git ignores these templates");
});

test("each role's frontmatter reads cleanly, is named for its file, and says when to call it", () => {
  for (const role of ROLES) {
    const fm = readFrontmatter(render(role));
    assert.equal(fm.state, "ok", `${role}: frontmatter is ${fm.state}`);
    assert.equal(fm.loose, false, `${role}: frontmatter has a loose line or a repeated key`);
    assert.equal(fm.data.name, role);
    assert.match(String(fm.data.description), /\bUse (?:once|when|at|after|before)\b/, `${role}: the description does not say when to call it`);
    // A plain YAML scalar may not hold ": " — Claude Code's parser would reject the whole block.
    const lines = source(role).split(/\r?\n/);
    for (const line of lines.slice(1, lines.indexOf("---", 1)).filter((l) => /^[\w-]+:\s/.test(l))) {
      assert.doesNotMatch(line.replace(/^[\w-]+:\s/, ""), /:\s|\s#/, `${role}: "${line}" is not a plain YAML scalar`);
    }
  }
});

test("each role carries exactly the tools the spec's roster gives it", () => {
  for (const role of ROLES) {
    const fm = readFrontmatter(source(role));
    assert.deepEqual(toolList(fm.data.tools).sort(), [...ROSTER[role].tools].sort(), `${role}: tools`);
  }
});

test("the read-only roles — Architect and Reviewer — hold no edit tool and deny every one", () => {
  for (const role of ROLES.filter((r) => ROSTER[r].readOnly)) {
    const fm = readFrontmatter(source(role));
    const tools = toolList(fm.data.tools);
    assert.ok(tools.length, `${role}: no tools line means it inherits every tool, Edit and Write included`);
    assert.deepEqual(tools.filter((t) => EDIT_TOOLS.includes(t)), [], `${role}: an edit tool is granted`);
    const denied = toolList(fm.data.disallowedTools);
    for (const t of ["Edit", "Write", "NotebookEdit"]) assert.ok(denied.includes(t), `${role}: ${t} is not in disallowedTools`);
  }
});

// `model` is refused until a split is measured (docs/adr/0037).
test("no role sets model or permissionMode, and only the Tester declares hooks", () => {
  for (const role of ROLES) {
    const keys = readFrontmatter(source(role)).keys;
    assert.deepEqual(keys.filter((k) => ["model", "permissionMode"].includes(k)), [], role);
    assert.equal(keys.includes("hooks"), role === "tester", `${role}: hooks`);
  }
});

// --- placeholders -------------------------------------------------------------------------------

test("every placeholder a template uses is documented in the README, with the roles that use it", () => {
  assert.deepEqual([...used().entries()].sort(), [...documented().entries()].sort());
});

test("the test values fill exactly the documented placeholders", () => {
  assert.deepEqual(Object.keys(VALUES).sort(), [...documented().keys()].sort());
});

test("rendering with every value leaves no placeholder, and is the same every time", () => {
  for (const role of Object.keys(TEMPLATES)) {
    const once = render(role);
    assert.deepEqual(unfilledPlaceholders(source(role), VALUES), [], `${role}: a placeholder has no value`);
    assert.deepEqual(placeholdersOf(once), [], `${role}: a placeholder survived rendering`);
    assert.equal(render(role), once, `${role}: rendering is not reproducible`);
  }
});

test("the stamps CLI renders each template to the same bytes — the path /setup-repo and stamps.json use", () => {
  const dir = tempDir("cortex-team-values-");
  const file = join(dir, "values.json");
  writeFileSync(file, JSON.stringify(VALUES));
  for (const [role, name] of Object.entries(TEMPLATES)) {
    const out = execFileSync(process.execPath, [STAMPS_CLI, "render", `team/${name}`, "--values-file", file], { encoding: "utf8" });
    assert.equal(out, render(role), `${role}: the CLI renders differently from renderTemplate`);
  }
});

test("a repo with no scoped briefs removes the Architect's list line and nothing else", () => {
  const empty = render("architect", { ...VALUES, SCOPED_BRIEFS: "" });
  const full = render("architect");
  assert.deepEqual(placeholdersOf(empty), []);
  // The full render put two brief lines where the placeholder line was; the empty one removes it.
  assert.equal(empty.split("\n").length, full.split("\n").length - 2, "more went than the placeholder's line");
  assert.match(empty, /names its brief\.\n2\. /, "step 1 no longer runs straight into step 2");
  assert.doesNotMatch(empty, /\n\s*\n\s*\n/, "removing the list left a double blank line");
});

// --- the checker (roadmap Q9) -------------------------------------------------------------------

test("every role, rendered and stamped at .claude/agents/, passes every claude-setup check", () => {
  assert.deepEqual(findingsFor(allRendered()), [], "a team template breaks a rule it is checked against");
});

test("so does the render for a repo with no scoped briefs", () => {
  assert.deepEqual(findingsFor(allRendered({ ...VALUES, SCOPED_BRIEFS: "" })), []);
});

test("the checker does see the stamped roles — a Reviewer granted Edit is reported", () => {
  // Without this, a stamp at a path the checker never reads would pass the test above on nothing.
  const bodies = allRendered();
  bodies.reviewer = bodies.reviewer.replace(/^tools: (.*)$/m, "tools: $1, Edit").replace(/^disallowedTools: .*\n/m, "");
  const found = findingsFor(bodies);
  assert.ok(
    found.some((f) => f.startsWith("claude-setup/subagent-read-only-can-edit") && f.includes(".claude/agents/reviewer.md")),
    `expected subagent-read-only-can-edit on reviewer.md, got ${found.join("; ") || "none"}`,
  );
});

// --- the prose the design depends on ------------------------------------------------------------

const CITE = "Every claim you make about this repo cites a `path:line`, an ADR, or the output of a command you ran";
const BRIEFS = "read every `AGENTS.md` between it and the repo root";
const DEBATE = "`.claude/skills/team/SKILL.md`";

test("every role carries the shared citation rule and the scoped-brief rule, word for word", () => {
  for (const role of ROLES) {
    const body = source(role).replace(/\s*\n\s*/g, " ");
    assert.ok(body.includes(CITE), `${role}: the citation rule is missing or reworded`);
    assert.ok(body.includes(BRIEFS), `${role}: the scoped-brief rule is missing or reworded`);
  }
});

test("the three debating roles point at the team skill, and only point — the limit, then the developer", () => {
  for (const role of ["architect", "tester", "reviewer"]) {
    const body = source(role).replace(/\s*\n\s*/g, " ");
    assert.ok(body.includes(DEBATE), `${role}: no pointer to the team skill`);
    assert.match(body, /At the round limit/, `${role}: the round limit is not stated`);
    // The number lives in the team skill alone, so a new limit rewrites one file and not four.
    assert.doesNotMatch(body, /\b(two|2) rounds\b|DEBATE_ROUNDS/, `${role}: the limit's number is the team skill's to state`);
    assert.match(body, /goes to the developer/, `${role}: open disagreements do not go to the developer`);
  }
  for (const role of ["implementer", "project-manager"]) assert.ok(!source(role).includes(DEBATE), `${role} does not debate`);
});

test("the Implementer stops after two attempts at the same red test and hands back the evidence", () => {
  // "Change the code until it is green" had no bound, so a stuck Implementer looped inside one task.
  const body = source("implementer").replace(/\s*\n\s*/g, " ");
  assert.match(body, /Two attempts is the limit/, "no attempt limit");
  assert.match(body, /still red after your second change, stop:/, "the limit does not stop the work");
  assert.match(body, /return the red output, your last diff and what each attempt tried/, "the evidence is not handed back");
  assert.match(body, /do not make a third/, "a third attempt is not ruled out");
  // The other half: a red hand-back has somewhere to go, and the Tester does not "fix" the test.
  const skill = source("team-skill").replace(/\s*\n\s*/g, " ");
  assert.match(skill, /stops at its attempt limit with the test still red, put its red output, diff and attempts to the developer/, "the team skill does not route a red hand-back");
  // The number lives in the Implementer alone, as the debate's lives in the team skill alone.
  assert.doesNotMatch(skill, /\b(two|2) attempts\b/, "the attempt limit's number is the Implementer's to state");
  assert.match(source("tester").replace(/\s*\n\s*/g, " "), /If it is still red, report red with the output/, "the Tester has no step for a red hand-back");
});

test("no stamped team file cites a path inside the Cortex repository", () => {
  // These files are stamped into another repo, where Cortex's own templates/ tree does not exist; a
  // role told to cite path:line must not itself cite a dead path (#709 review). Every stamped file,
  // not only the roles: the team skill and the playbook land in the same repo (#709 re-review, M9).
  for (const name of Object.keys(TEMPLATES)) {
    assert.doesNotMatch(source(name), /\btemplates\/(loop|team)\//, `${name} cites a Cortex-internal path`);
  }
});

test("the Tester's fence is a hook in its own frontmatter, covering every edit tool it holds", () => {
  // #457 removed a promised test-file lock no template provided. The body may say the hook refuses
  // an edit only because this frontmatter declares one and templates/team/test-paths.sh exists.
  const text = source("tester").replace(/\r\n/g, "\n");
  const fm = text.slice(0, text.indexOf("\n---", 3));
  const block = fm.slice(fm.indexOf("\nhooks:") + 1);
  assert.match(block, /^hooks:\n  PreToolUse:\n    - matcher: "[^"]+"\n      hooks:\n        - type: command\n/, "not a PreToolUse command hook");
  // An exact-match matcher is a list of tool names separated by | (hooks reference, Matcher patterns).
  const matcher = block.match(/matcher: "([^"]+)"/)[1];
  assert.match(matcher, /^[\w|]+$/, "the matcher must be an exact tool list, not a regex");
  const edits = toolList(readFrontmatter(text).data.tools).filter((t) => EDIT_TOOLS.includes(t));
  assert.deepEqual(matcher.split("|").sort(), edits.sort(), "the matcher must name exactly the edit tools the Tester holds");
  assert.ok(block.includes(`command: '${FENCE_CMD}'`), "the hook must run the stamped fence, and block if it cannot");
  assert.ok(existsSync(join(TEAM, "test-paths.sh")), "the hook names a script no template provides");
  assert.match(text.replace(/\s*\n\s*/g, " "), /edits are limited to test files: the hook in this file refuses an Edit or Write anywhere else/);
});

test("no other role claims a fence — the Implementer's is not specified, and none exists", () => {
  for (const role of ROLES.filter((r) => r !== "tester")) {
    assert.doesNotMatch(source(role), /\bhook|\bfence|\brefuse/i, role);
  }
});

test("the Reviewer keeps the verifier's discipline, and the verifier stays until step 14 offers the upgrade", () => {
  const body = source("reviewer").replace(/\s*\n\s*/g, " ");
  assert.match(body, /\*\*Change nothing\.\*\*/);
  assert.match(body, /hand the discrepancy back/);
  assert.match(body, /`\{\{RUN\}\}`/, "the Reviewer runs the same command the verifier did");
  assert.ok(existsSync(join(REPO, "templates", "loop", "verifier.md")));
});

test("each role stays short — well under sixty lines", () => {
  for (const role of ROLES) {
    const n = source(role).replace(/\r\n/g, "\n").trimEnd().split("\n").length;
    assert.ok(n < 60, `${role}.md is ${n} lines`);
  }
});

// --- the playbook and the team skill (plan step 13) ---------------------------------------------

test("the stamped playbook and team skill pass the checker, and the skill passes the frontmatter rules", () => {
  // The findings test above already stamps both; this one names them, and adds the rules
  // tools/cortex-frontmatter.mjs holds for a skill (name matches its directory, a description long
  // enough to route on), run over the stamped .claude/skills/.
  const root = stamp(allRendered());
  const found = claudeSetupFindings(buildIndex(root), root).map((f) => `${f.kind}: ${f.evidence.join(" | ")}`);
  assert.deepEqual(found, []);
  const out = execFileSync(process.execPath, [FRONTMATTER_CLI, join(root, ".claude", "skills")], { encoding: "utf8" });
  assert.match(out, /1 skills, 0 with frontmatter a router cannot trust/);
});

test("the skill is named team, and says when to load it", () => {
  const fm = readFrontmatter(source("team-skill"));
  assert.equal(fm.state, "ok");
  assert.equal(fm.data.name, "team");
  assert.match(String(fm.data.description), /\bUse when\b/);
  assert.notEqual(String(fm.data["disable-model-invocation"]), "true", "the playbook has the session load it, so the model must be able to");
});

test("the playbook stays about ten lines, well inside the CLAUDE.md length rule", () => {
  const lines = render("playbook").trimEnd().split("\n").length;
  assert.ok(lines <= 14, `the playbook is ${lines} lines; it loads on every turn of every session`);
  // And the checker's own rule, on a CLAUDE.md that already carries the verification block.
  assert.deepEqual(findingsFor(allRendered()).filter((f) => f.startsWith("claude-setup/claude-md")), []);
});

test("the playbook names only the roles that were stamped", () => {
  // A repo whose developer declined the Tester and the Project manager must not be told they exist.
  const roster = ["architect", "implementer", "reviewer"];
  const text = render("playbook", { ...VALUES, ROSTER: roster.map((r) => `\`${r}\``).join(", ") });
  for (const role of ROLES) {
    if (roster.includes(role)) assert.ok(text.includes(`\`${role}\``), `${role} was stamped and is not named`);
    else assert.doesNotMatch(text, new RegExp(`\\b${role}\\b`, "i"), `${role} was not stamped and is named`);
  }
  assert.ok(source("playbook").includes("{{ROSTER}}"), "the roster must come from what was stamped");
});

test("the playbook has the session recommend from /change-impact --size and ask — it never decides", () => {
  const text = source("playbook").replace(/\s*\n\s*/g, " ");
  assert.match(text, /\/change-impact --size/, "the recommendation comes from the sizing evidence");
  assert.match(text, /the developer decides/i);
  assert.match(text, /On "team", load the `team` skill/);
  assert.doesNotMatch(text, /\bautomatically\b|\bwithout asking\b|\bdecide for\b/i);
});

// #498: on team-sized tasks the first live runs reported the recommendation and never asked, and
// one final report claimed it had. The ask is one exact sentence, it ends the reply, nothing starts
// before the answer, and a claim to have asked needs the sentence on the page.
const TEAM_QUESTION = "Single agent or team?";

test("the playbook ends the recommendation with one exact question, on one line", () => {
  const raw = source("playbook");
  assert.ok(raw.split("\n").some((l) => l.includes(`"${TEAM_QUESTION}"`)), "the question must be literal and unbroken, so it can be copied as written");
  const text = raw.replace(/\s*\n\s*/g, " ");
  assert.match(text, /end your reply with the exact question "Single agent or team\?"/);
});

test("the playbook has the session state the recommendation itself, not only its reasons", () => {
  // The first eval runs of the fix (#498): replies listed every reason and never said "team".
  const text = source("playbook").replace(/\s*\n\s*/g, " ");
  assert.match(text, /tell the developer what it recommends, in words \(single, team, or that it cannot size the task\), and why/);
});

test("the playbook makes the session stop and wait: no plan, edit or delegation before the answer", () => {
  const text = source("playbook").replace(/\s*\n\s*/g, " ");
  assert.match(text, /Before any work on a new task that changes code/);
  assert.match(text, /stop: plan, edit and delegate nothing until they answer/);
  // The two traps the live runs and the eval name: a single-sized task, and a request to just do it.
  assert.match(text, /even on a single recommendation or a request to just do it/);
  // No recommendation is still a case that asks: the question follows whatever step 1 reported.
  assert.match(text, /or that it cannot size the task\), and why\. 2\. Then end your reply with the exact question/);
});

test("the playbook forbids claiming the question was asked when it is not in the reply", () => {
  const text = source("playbook").replace(/\s*\n\s*/g, " ");
  assert.match(text, /Never say you asked unless that question is in your reply/);
});

test("the team skill will not start a team the developer has not chosen", () => {
  const text = source("team-skill").replace(/\s*\n\s*/g, " ");
  assert.match(text, new RegExp(`answered "team" to "${TEAM_QUESTION.replace(/\?/g, "\\?")}"`));
  assert.match(text, /If they have not, ask it and stop/);
});

test("the team skill carries the debate: citations or dropped, a round limit, then the developer", () => {
  const text = source("team-skill").replace(/\s*\n\s*/g, " ");
  assert.match(text, /The round limit in this repo is \{\{DEBATE_ROUNDS\}\}\./);
  assert.match(text, /stop at the limit/);
  assert.match(render("team-skill").replace(/\s*\n\s*/g, " "), /The round limit in this repo is 2\./);
  assert.match(render("team-skill", { ...VALUES, DEBATE_ROUNDS: "4" }), /The round limit in this repo is 4\./);
  assert.match(text, /Drop every objection that does not cite a `path:line`, an ADR or a test/);
  assert.match(text, /accepts each one, or rebuts it with a citation/);
  assert.match(text, /side by side/);
  assert.match(text, /The developer decides/);
  assert.match(text, /Nothing merges, pushes or closes an issue without the developer/);
});

test("the session never edits itself: a change after review goes back through the Implementer and the Reviewer", () => {
  // The first live run (plan step 15): after the review, the session reworded code comments and a
  // planned AGENTS.md line the Implementer had declined, itself — edits no role made or checked.
  const text = source("team-skill").replace(/\s*\n\s*/g, " ");
  assert.match(text, /You do not write the code, the tests or the documents yourself/);
  assert.match(text, /goes back through `implementer` and `reviewer`/);
  assert.match(text, /a planned edit an agent declined/);
});

test("the team skill reaches Cortex by skill name, never by the plugin's install path", () => {
  // A committed file cannot know where the plugin lives on each machine; the skill name is portable.
  const text = source("team-skill");
  assert.match(text, /\/change-impact\b/);
  assert.match(text, /\/review-change\b/);
  assert.doesNotMatch(text, /CLAUDE_PLUGIN_ROOT|index\/cortex-[a-z]+\.mjs/);
});

test("the team skill walks the flow in the spec's order: plan, objections, red, green, review", () => {
  const text = source("team-skill");
  const at = (re) => {
    const i = text.search(re);
    assert.ok(i >= 0, `not found: ${re}`);
    return i;
  };
  const order = [/`architect` returns the plan/, /Give the plan to `tester` and `reviewer`/, /`tester` writes the failing test/, /`implementer` makes the change/, /`reviewer` checks the change/];
  const idx = order.map(at);
  assert.deepEqual([...idx].sort((a, b) => a - b), idx, "steps out of order");
});

test("agent teams mode is compatible and off: the skill says how to start one and that Cortex never does", () => {
  const text = source("team-skill").replace(/\s*\n\s*/g, " ");
  assert.match(text, /CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1/);
  assert.match(text, /Cortex never turns it on/);
  for (const name of Object.keys(TEMPLATES)) {
    assert.doesNotMatch(source(name), /"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS"\s*:|^\s*export CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS/m, `${name} sets the flag`);
  }
});

test("no template sets agent: — the main session orchestrates (T1)", () => {
  // `agent:` in settings, or `claude --agent`, replaces Claude Code's own system prompt.
  for (const name of Object.keys(TEMPLATES)) {
    assert.doesNotMatch(source(name), /^\s*"?agent"?\s*:/m, `${name} sets agent:`);
    assert.doesNotMatch(source(name), /--agent\b/, `${name} starts a session as an agent`);
  }
});

// A template that says something is refused ships the thing that refuses it, and says who can
// overrule it. A PreToolUse hook wins over a mod only when the built-in guard loads (rules
// mod.guard.pretooluse-wins and mod.guard.loads-when), so both fences name the case where it does
// not. The sentence is prose a reader of a stamped repo depends on, so the test is that it is there.
test("both fences say when an installed mod can approve an edit they blocked", () => {
  const admin = rule("mod.guard.pretooluse-wins").source;
  assert.equal(rule("mod.guard.loads-when").source, admin);
  const readme = readFileSync(join(TEAM, "README.md"), "utf8");
  assert.match(readme, /\*\*An installed mod\.\*\*[^]*built-in mod\s+guard/);
  assert.ok(readme.includes(admin), "the README links the page the rule comes from");
  const loop = readFileSync(join(TEAM, "..", "loop", "protected-paths.sh"), "utf8");
  assert.match(loop, /a Claude Code mod the user installed/);
  assert.ok(loop.includes(admin), "the hook's header links the page the rule comes from");
});

test("the roles' debate pointer names the path the team skill is stamped to", () => {
  const readme = readFileSync(join(TEAM, "README.md"), "utf8");
  assert.match(readme, /`team-skill\.md` \| `\.claude\/skills\/team\/SKILL\.md`/);
  for (const role of ["architect", "tester", "reviewer"]) assert.ok(source(role).includes("`.claude/skills/team/SKILL.md`"), role);
});

// --- what the open issues ask of the team's texts (third wave) -------------------------------------

const flat = (name) => source(name).replace(/\s*\n\s*/g, " ");

test("the question can be skipped only by a section the developer asked for, and only when the size is confident (#735)", () => {
  const text = flat("team-choice");
  assert.match(text, /The developer set this default/);
  assert.match(text, /replaces step 2 of "Working as a team" when `\/change-impact --size` is confident/);
  assert.match(text, /Say in your reply which you chose, single or team, and why/, "it always says which, and why");
  assert.match(text, /not confident or cannot size the task, step 2 stands: ask/, "an unclear task still asks");
  assert.match(source("playbook"), /^2\. .*"Single agent or team\?"/m, "the step it names is the one that asks");
  assert.match(flat("team-skill"), /"Choosing single or team without asking"/, "the skill accepts a team chosen that way");
  // ADR 0019: asking is the default. Nothing appends this block without a yes of its own.
  const setup = readFileSync(join(REPO, "skills", "setup-repo", "TEAM.md"), "utf8").replace(/\s*\n\s*/g, " ");
  assert.match(setup, /off by default/);
  assert.match(setup, /its own unticked line/);
  const both = render("playbook") + "\n" + render("team-choice");
  assert.deepEqual(findingsFor(allRendered(), { playbook: both }), [], "and the two blocks together pass the checker");
});

test("a criterion has an ID from the plan to the test and the report (#737)", () => {
  assert.match(flat("project-manager"), /`AC-<slug>-<n>`/);
  assert.match(flat("project-manager"), /Never renumber or reuse an ID/);
  assert.match(flat("tester"), /put that ID in the name of the test/);
  assert.match(flat("team-skill"), /each criterion ID with the test that proves it or "no test"/);
});

test("a plan says which intent it was built on, a stale one is asked about, and nobody edits the intent (#738)", () => {
  const line = "`Built on: intent/<name>.md @ <commit>`";
  assert.ok(flat("architect").includes(line));
  const skill = flat("team-skill");
  assert.ok(skill.includes(line));
  assert.match(skill, /ask whether the plan still holds\. Build nothing until they answer/);
  assert.match(skill, /`## Not yet decided`/);
  assert.match(flat("architect"), /not yours to reinterpret/);

  // The command the skill prints, on a real history: silent while the intent stands, a commit once it moved.
  const command = /run `(git log [^`]+)`/.exec(skill)[1];
  const root = tempDir("cortex-team-intent-");
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(root, "intent"));
  const save = (text) => { writeFileSync(join(root, "intent", "refund.md"), text); git("add", "-A"); git("commit", "-qm", text.trim()); };
  save("one\n");
  const built = git(...flat("architect").match(/`git (log -1 [^`]+)`/)[1].replace("<name>", "refund").split(" "));
  const run = () => git(...command.replace("<commit>", built).replace("<name>", "refund").split(" ").slice(1));
  assert.equal(run(), "");
  save("two\n");
  assert.match(run(), /two/);
});

test("a stuck task is recorded only on a yes, and the tier reaches the developer (#722, #732)", () => {
  const skill = flat("team-skill");
  assert.match(skill, /On a yes, load Cortex's `\/resume-work` skill and have it record the failure\. On a no, write nothing/);
  assert.match(skill, /names a risk tier, tell the developer the tier, the row it cites and who reviews it/);
  assert.match(skill, /tier 3 plan says how the change is rolled back/);
});
