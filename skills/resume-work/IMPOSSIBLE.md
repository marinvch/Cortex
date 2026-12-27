# Recording what could not be done, and trying it again

Both are done only when the user asked. `/resume-work` itself only lists the open ones.

## Record one

Needed: a task an agent stopped on, usually the Implementer at its attempt limit, and the user's yes.

1. Write a JSON file outside the repo with exactly these fields. Copy, do not summarise: a later run has
   nothing else to go on. Leave out any line of output that holds a credential or a person's data.

   | Field | What it holds |
   |---|---|
   | `task` | the request, in one line |
   | `criteria` | a list: each acceptance criterion, with its ID when it has one |
   | `test` | the command that shows it red |
   | `output` | the red output, the part that says why |
   | `attempts` | a list: what each attempt tried |
   | `model` | the model that ran |
   | `diagnosis` | `missing-context`, `impossible-check`, `vague-request` or `model-limit` |
   | `note` | one sentence for the diagnosis |

   `model-limit` is the last one to choose: only when the request and the check are both sound.
2. When `.cortex/impossible/` does not exist, ask: "Commit these for the team, or keep them on this machine?
   They quote code and test output." Pass the answer as `--commit` or `--private`. Later entries take neither.
3. ```bash
   node "${CLAUDE_PLUGIN_ROOT}/index/cortex-impossible.mjs" . --record <file> --private
   ```
   Exit 2 means nothing was written, and says why. Commit nothing yourself.

## Try one again

Worth it when a new model is available, the check was fixed, or the request was rewritten. It costs a full run,
so say that and wait for a yes. Never on a schedule and never in CI.

1. Read the entry: `node "${CLAUDE_PLUGIN_ROOT}/index/cortex-impossible.mjs" . --json`.
2. Run its `test` first. Already green: something else fixed it, so close it and say so. Red for another reason
   than the recorded one: stop and show the user.
3. Do the task from its `criteria`. The earlier `attempts` say what not to repeat. Never change the test to
   make it pass.
4. Write down what happened, whichever way it went:
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/index/cortex-impossible.mjs" . --passed <id> --model <model>
   node "${CLAUDE_PLUGIN_ROOT}/index/cortex-impossible.mjs" . --failed <id> --model <model> --diagnosis <kind> --note "<why, this time>"
   ```
