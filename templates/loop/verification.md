<!-- Appended to the target repo's CLAUDE.md by /setup-repo. This comment is for whoever stamps it and
     is left out. The block names no command on purpose: CLAUDE.md imports AGENTS.md, so a command
     written here too is a second copy, and the two drift (#730). Before appending it, make sure
     AGENTS.md § Running it holds each build, test and lint command cortex-loop.mjs DETECTED, word for
     word. One it did not detect is a question for the user, never a guess. Where the repo's own
     AGENTS.md lists its commands under another heading, name that heading below. -->

## Verifying your work

Before you say a change is done, run each build, test and lint command listed in
`AGENTS.md` § Running it. The build finishes with no error, every test passes with none skipped to get
there, and lint reports nothing that it did not report before your change.

"Done" means these ran and passed in this session, with their output shown — not that the edit
was made. A red test is information about the code; change the code until it is green, and leave
the test alone unless the task is explicitly to change what it asserts.
