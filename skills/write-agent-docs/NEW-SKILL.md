# Creating a new Cortex skill

Turn a repeated need into a reusable **ritual**: a plain `skills/<name>/SKILL.md` that any AI
agent can discover and run as a `/slash` command. A skill captures a *reusable technique*, not a
one-off — if it's a single task, just do it; if you'd reach for it again, make a skill.

These are the steps that scaffold and wire a skill. [SKILL.md](SKILL.md) is how to *write* it well, and
[SKILL-MECHANICS.md](SKILL-MECHANICS.md) decides the one choice these steps cannot make for you: model-invoked (the
description stays loaded every turn, and other skills can reach it) versus user-invoked
(`disable-model-invocation: true`, zero context load, only a human can fire it).

## What to do

1. **Capture intent.** In one line, state what the skill should let the user do and *when* they'd
   reach for it. If that's genuinely unclear, ask **one or two** questions — no more. Speed matters.
2. **Name it.** Verb-first kebab-case describing the action: `weekly-review`, `write-area-brief`,
   `review-change` — not `review_helper`. Letters, numbers, hyphens only.
3. **Write `skills/<name>/SKILL.md`** with frontmatter + a concise body:
   - `name:` the kebab name.
   - `description:` **what the skill does, then when to use it** — one clause saying what comes out
     of it, its key word first, then `Triggers —` and one phrase per distinct situation, in the words
     a user would type. Say what, not how: a description that lists the steps gets followed instead
     of the body. At most 320 characters, no trigger another ritual owns, and data-free (this file
     is committed). A model-invocable ritual also needs `evals/triggers/<name>.json`.
   - `metadata:` holding `capability:` — `mechanical`, `judgment` or `strong`;
     `node "${CLAUDE_PLUGIN_ROOT}/tools/cortex-capability.mjs"` shows what each tier means. Cortex's
     own keys go under that map, never top-level: Claude Code ignores a top-level key it does not know.
   - `effort:` follows the floor — `low` for `mechanical`, `high` for `strong`, absent for `judgment`.
   - Body: a short **## What to do** (numbered steps), a **## Don't** guardrail list, and *one*
     concrete example if it clarifies. Keep `SKILL.md` under 500 **lines** — the limit Anthropic's
     skills docs set — and move reference material into a file beside it that the body points at.
     Link related skills as `[[name]]`.
   - **Follow [[context-engineering]]** when shaping the body — Rules 1–3 especially: principles
     over enumeration, long material in `templates/`, don't restate what the code already says.
4. **Wire it in** so it's discoverable and runnable:
   - Add a row to the ritual **table** in `AGENTS.md` (`| /name | when | does |`), one line, a few
     words per cell: every session in this repo loads it. An ordering constraint or an overlap with
     a sibling ritual goes in [`references/choosing-a-ritual.md`](../../references/choosing-a-ritual.md)
     instead.
   - `README.md` shows only a fixed handful of the most-used rituals and states the total. Raise the
     total; add a row only when the new ritual belongs in that handful.
   - Expose it as a slash command: `bash tools/cortex-sync-skills.sh`. Not a hand-rolled `cp -r` —
     that copies once and thereafter never refreshes a changed skill or removes a deleted one, which
     is how the mirror drifted to 22 of 30 skills with 9 stale copies.
   - **Give it at least one edge.** A ritual that names no other ritual and is named by none is
     unreachable in practice: it runs when you type its name, so only someone who already knows it
     exists ever gets there. Name the ritual it hands off to, or add the handoff to the ritual that
     should reach it — in the body, where a reader arrives, not only in the table.
     `node "${CLAUDE_PLUGIN_ROOT}/tools/cortex-skill-graph.mjs" --check` fails until one of those is true. If nothing honestly
     reaches it because a hook or a git state does, declare that: `reached-by: <the trigger>` under
     `metadata:`. Do not invent a decorative link to turn the check green — that makes the graph agree
     with itself while telling the next reader something false.
5. **Verify.** Run `node --test core/test/plugin.test.js`, `bash tools/test/run.sh skill`,
   `bash tools/test/run.sh ritual-table` and `node evals/run.mjs --check`. They catch a
   missing capability floor, a table row that names no skill, and a stranded ritual. Then read it
   back with fresh eyes: does the description trigger on the right phrases? Are the steps followable
   by an agent with zero context? For a rigorous or discipline-enforcing skill,
   test it — **REQUIRED BACKGROUND for that: `superpowers:writing-skills`** (baseline → write → close
   loopholes). Confirm in one line what you created and how to run it.

## Don't
- Don't write a narrative ("how I solved it once") — write the reusable technique.
- Don't put the steps in the `description:` — they belong in the body.
- Don't put personal/business facts in the committed skill (privacy firewall).
- Don't build heavy tooling here — Cortex skills are plain files. Need eval/benchmark rigor? Use the
  `skill-creator` **plugin** (shipped in the Core bundle) or `superpowers:writing-skills`.

## Credits
Adapted for Cortex's plain-files convention from Anthropic's `skill-creator`
(github.com/anthropics/skills) and `superpowers:writing-skills`. Pairs with [[audit-notes]], which
keeps the vault's file structure healthy, and [[trim-agent-docs]], which audits agent context
files in other repos against the same rules this skill follows when writing new ones.
