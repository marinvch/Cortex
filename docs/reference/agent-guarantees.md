# What each agent guarantees

Cortex writes one set of files that several agents read. They do not all honour them in the same way. This
table says what each vendor's own documentation promises, as read on 2026-12-28. No Cortex test starts
Copilot, Cursor, Codex or Gemini CLI, so apart from Claude Code nothing here was tried.

- **enforced**: the docs describe the agent or the operating system applying it, not the model.
- **advisory**: the vendor calls it best effort, only asks, or names ways around it.
- **not documented**: the pages checked do not say. Do not rely on it.

No cell came out as "not supported". The letters lead to the sentence each cell rests on.

| Agent | Instructions loaded once | Hooks can block | Approved commands | Protected files |
|---|---|---|---|---|
| Claude Code | enforced [a](#a) | enforced [b](#b) | advisory [c](#c) | advisory [d](#d) |
| Copilot in VS Code | enforced, identical copies only [e](#e) | enforced [f](#f) | advisory [g](#g) | advisory [h](#h) |
| Copilot cloud agent | not documented [i](#i) | enforced [j](#j) | not documented [k](#k) | advisory [l](#l) |
| Cursor | not documented [m](#m) | enforced [n](#n) | advisory [o](#o) | advisory [p](#p) |
| Codex CLI | enforced, one file per directory [q](#q) | advisory [r](#r) | advisory [s](#s) | enforced, in beta [t](#t) |
| Gemini CLI | not documented [u](#u) | enforced [v](#v) | advisory [w](#w) | advisory [x](#x) |

## What to take from it

- **A hook that fails usually lets the action through.** Only an explicit refusal blocks everywhere. Copilot
  refuses when a command hook errors, and lets the action through when it times out. Claude Code and Cursor
  each have a setting that blocks on failure.
- **An approved command list is a convenience.** Every vendor matches the text of the command, and the same
  action can be written another way. What must not happen belongs in branch protection or the sandbox.
- **Only Codex documents protected files that hold for shell commands too**, and that feature is in beta.
- **Whether a committed hook waits for trust differs.** Claude Code holds it until the folder is trusted in an
  interactive session, and runs it untrusted with `claude -p`. Codex also asks for each hook to be reviewed.
- **The same instructions can arrive twice** where the table does not say enforced. The findings report names
  the two cases Cortex can see: a Claude Code `SessionStart` hook that prints the brief, and a Gemini CLI
  setting that lists two files where one imports the other.

## Sources

Cursor's documentation now redirects to `docs.grok.com`, where the product is called Grok Build. The cells
are about its agents window, the one that reads `.cursor/`. Codex's redirects to `learn.chatgpt.com`.

### Claude Code

- <a id="a"></a>**a.** "Claude Code skips an AGENTS.md it has already loaded, so one that your CLAUDE.md imports or symlinks to isn't read twice" ([memory](https://code.claude.com/docs/en/memory)). A hook that prints the file still adds a second copy.
- <a id="b"></a>**b.** Exit 2 or a deny from `PreToolUse` blocks; other failures do not, unless `onFailure` is `block`. With `-p`, "hooks committed in a repository's .claude/settings.json run in a folder you've never trusted" ([hooks](https://code.claude.com/docs/en/hooks)).
- <a id="c"></a>**c.** "a deny or ask rule covers the invocation Claude usually produces and isn't a security boundary around the program" ([permissions](https://code.claude.com/docs/en/permissions)).
- <a id="d"></a>**d.** "In Bash, some commands can still read or change a denied file." ([permissions](https://code.claude.com/docs/en/permissions)). The sandbox closes that where it runs.

### GitHub Copilot

- <a id="e"></a>**e.** "It removes duplicate copies of identical user-level copilot-instructions.md, repository-wide, and agent instructions" ([Copilot CLI instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions), which VS Code's reference points to). VS Code's own "Local" harness does not say.
- <a id="f"></a>**f.** "In Copilot sessions, repository hooks require a trusted working folder." ([hooks](https://code.visualstudio.com/docs/agent-customization/hooks)). The page also says hooks are not a substitute for enforced permissions.
- <a id="g"></a>**g.** "Command matching is best effort." ([approvals](https://code.visualstudio.com/docs/agents/run/approvals)). For Copilot sessions the rules are in user settings, so a repository cannot commit them.
- <a id="h"></a>**h.** "These rules don't prevent file reads or protect against every write made through terminal commands or other tools." ([review code edits](https://code.visualstudio.com/docs/agents/run/review-code-edits)).
- <a id="i"></a>**i.** Checked: [custom instructions support](https://docs.github.com/en/copilot/reference/custom-instructions-support).
- <a id="j"></a>**j.** "Command hook timeouts are always fail-open, even for preToolUse and admin-deployed policy hooks" ([hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)).
- <a id="k"></a>**k.** "The agent runs with all tool permissions pre-granted" (same page). No committed command list was found.
- <a id="l"></a>**l.** "Content exclusion is not a filesystem security boundary and cannot guarantee prevention of every form of file access." ([content exclusion](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/content-exclusion)). An administrator sets it; it is not a committed file.

### Cursor

- <a id="m"></a>**m.** "All applicable rules are merged; earlier sources take precedence when guidance conflicts." ([rules](https://docs.grok.com/build/agents-window/rules)). Nothing is said about a repeated text.
- <a id="n"></a>**n.** "Other exit codes - Hook failed, action proceeds (fail-open by default)" ([hooks](https://docs.grok.com/build/agents-window/hooks)). The page says both that project hooks need a trusted workspace and that they do not.
- <a id="o"></a>**o.** "Allowlists and autoRun instructions are best-effort convenience. They are not a security guarantee." ([permissions](https://docs.grok.com/build/agents-window/reference/permissions)).
- <a id="p"></a>**p.** "The terminal and MCP server tools used by Agent cannot block access to code governed by .cursorignore" ([ignore file](https://docs.grok.com/build/agents-window/reference/ignore-file)).

### Codex CLI

- <a id="q"></a>**q.** "Codex includes at most one file per directory." ([AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)). The same text in two directories arrives twice.
- <a id="r"></a>**r.** "Treat tool hooks as a useful guardrail, not a complete enforcement boundary." ([hooks](https://learn.chatgpt.com/docs/hooks)).
- <a id="s"></a>**s.** "Use rules to control which commands Codex can run outside the sandbox." ([rules](https://learn.chatgpt.com/docs/agent-configuration/rules)). They are marked experimental.
- <a id="t"></a>**t.** "Denies both reads and writes under the path." ([permissions](https://learn.chatgpt.com/docs/permissions)). The sandbox applies it. MCP tools and approved escalations are outside it.

### Gemini CLI

- <a id="u"></a>**u.** It "concatenates the contents of all found files" ([GEMINI.md](https://geminicli.com/docs/cli/gemini-md/)). Only circular imports are addressed.
- <a id="v"></a>**v.** Exit 2 or a deny from `BeforeTool` blocks. On another exit code "A warning is shown, but the interaction proceeds using original parameters." ([hooks](https://geminicli.com/docs/hooks/)).
- <a id="w"></a>**w.** "clever users may find ways to bypass simple string-based blocks" ([enterprise](https://geminicli.com/docs/cli/enterprise/)). A policy committed with the project has no effect.
- <a id="x"></a>**x.** `.geminiignore` "will exclude them from tools that support this feature" ([ignore](https://geminicli.com/docs/cli/gemini-ignore/)). Shell commands are not mentioned.

Vendors change these pages often. Read the source before you rely on a cell.
