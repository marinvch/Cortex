#!/usr/bin/env node
// close.mjs — the last check of a /setup-repo pass, and the first task to suggest after it.
//
//   node skills/setup-repo/close.mjs <root> [--brief AGENTS.md] [--answered 1,3] [--json]
//
// `--brief` is given when this pass wrote the root brief. Each question of ASK.md must then be
// answered (its number in `--answered`) or stand under "Open questions" in that file. Unattended
// installs were told to list all five and did not, twice, so the promise is checked by code
// (ADR 0016). Exit 1 names each one missing, as the line to paste; exit 2 is a wrong call.
//
// Then it prints the first big task (#734), with the install command the repo's lockfile declares.
// Writes nothing.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stamp } from "../../core/date.js";
import { findSections } from "../../index/lib/section.mjs";

const read = (path) => { try { return readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"); } catch { return null; } };

/** ASK.md's numbered questions, `{ n, label, line }`: the one copy of what is asked. */
function questions() {
  const items = read(new URL("ASK.md", import.meta.url)).split(/\n(?=\d+\. \*\*)/).slice(1);
  return items.map((item) => {
    const [, n, label, rest] = /^(\d+)\. \*\*(.+?)\*\*([\s\S]*)/.exec(item);
    const asked = /^.*?[?.](?= |$)/.exec(rest.replace(/\s+/g, " ").trim())?.[0] ?? "";
    return { n: Number(n), label: label.replace(/\.$/, ""), line: `${label} ${asked}`.trim() };
  });
}

const words = (s) => s.toLowerCase().replace(/[*_`]/g, "").replace(/\s+/g, " ");

/** The questions neither answered nor listed as open in `text`. */
function unlisted(text, answered = []) {
  const [s] = findSections(text ?? "", "Open questions");
  const open = s ? words(text.slice(s.start, s.end)) : "";
  return questions().filter((q) => !answered.includes(q.n) && !open.includes(words(q.label)));
}

// The first file that is there decides. A lockfile outranks its manifest, because only the lockfile
// says which tool the team installs with.
const INSTALL = [
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
  ["yarn.lock", "yarn install"],
  ["bun.lock", "bun install --frozen-lockfile"],
  ["bun.lockb", "bun install --frozen-lockfile"],
  ["package-lock.json", "npm ci"],
  ["npm-shrinkwrap.json", "npm ci"],
  ["uv.lock", "uv sync"],
  ["poetry.lock", "poetry install"],
  ["Pipfile.lock", "pipenv sync --dev"],
  ["requirements.txt", "pip install -r requirements.txt"],
  ["composer.lock", "composer install"],
  ["Gemfile.lock", "bundle install"],
  ["go.mod", "go mod download"],
  ["Cargo.lock", "cargo fetch --locked"],
  ["package.json", "npm install"],
];

/** `{ command, from }` for the repo at `root`, or null when no file here declares one. */
function installCommand(root) {
  const hit = INSTALL.find(([file]) => existsSync(join(root, file)));
  return hit ? { command: hit[1], from: hit[0] } : null;
}

/** The step's lines. The settings rule: code.claude.com/docs/en/settings#settings-in-cloud-sessions. */
function firstTask(root) {
  const install = installCommand(root);
  let denies = 0;
  try { denies = JSON.parse(read(join(root, ".claude", "settings.json")))?.permissions?.deny?.length ?? 0; } catch { /* no readable settings: no rule to speak of */ }
  return [
    "First big task",
    "  Give Claude one task bigger than you usually would, and fix every place where it stalls.",
    install
      ? `  Cloud session: put \`${install.command}\` in the environment's setup script (from ${install.from}).`
      : "  Cloud session: no install command was detected. Take it from AGENTS.md, Running it.",
    denies
      ? "  The deny rules in .claude/settings.json travel with the repo once committed. A cloud session on this one repo reads them; one with several repos, or a thread in a project, does not."
      : "  No deny rule is in .claude/settings.json, so none reaches a cloud session.",
    "  For each stall, say \"keep this failure\": /resume-work writes it down, after your yes.",
  ];
}

function main(argv) {
  const usage = (why) => { console.error(`${why}\nusage: node close.mjs <root> [--brief FILE] [--answered 1,3] [--json]`); return 2; };
  let root = null, brief = null, json = false, answered = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--brief" || a === "--answered") {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return usage(`${a} needs a value`);
      if (a === "--brief") brief = v;
      else if (!/^[1-9](,[1-9])*$/.test(v)) return usage(`--answered takes question numbers, such as 1,3: ${v}`);
      else answered = v.split(",").map(Number);
    } else if (a.startsWith("--") || root !== null) return usage(`unexpected: ${a}`);
    else root = a;
  }
  if (root === null) return usage("name the repo");
  if (answered.length && !brief) return usage("--answered goes with --brief");

  const text = brief ? read(resolve(root, brief)) : null;
  if (brief && text === null) return usage(`${brief} cannot be read`);
  const missing = brief ? unlisted(text, answered) : [];
  const steps = firstTask(root);
  if (json) {
    console.log(JSON.stringify({ ok: !missing.length, missing: missing.map((q) => q.n), install: installCommand(root), firstTask: steps }, null, 2));
  } else if (missing.length) {
    console.log(`${brief}: ${missing.length} question(s) from ASK.md neither answered nor open. Add to "## Open questions":\n`);
    for (const q of missing) console.log(`- ${q.line} (asked ${stamp()})`);
    console.log("\nPass --answered <numbers> only for what the user, the prompt or a file here answered. Then run this again.");
  } else {
    console.log(steps.join("\n"));
  }
  return missing.length ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
