# `bin/` is silently excluded from the index, dropping git-tracked source

**Version:** 2.22.0

## What happens

`CODE_SKIP_DIRS` in `index/lib/walk.mjs` hardcodes `bin` (and `obj`). Any directory named
`bin/` is skipped whole, even when every file in it is git-tracked source. The run reports a
file count with no indication that anything was left out.

## Why it matters here

`bin/` is the standard POSIX location for executables, and in shell/ops repositories it holds
hand-written source, not build output. It is also conventional in npm packages (`bin/cli.js`),
Rails (`bin/rails`), and many Python projects.

The skip is invisible. On a repository of operational scripts:

```
$ node index/cortex-index.mjs .
Indexed 26 files (1,473 lines), 3 imports, 0 tests
Languages: other 16, shell 6, markdown 2, config 1, text 1
```

12 git-tracked files — 7 shell, 5 Python — were silently absent. Renaming the directory and
changing nothing else:

```
$ git mv bin scripts && node index/cortex-index.mjs .
Indexed 38 files (2,963 lines), 3 imports, 1 tests
Languages: other 16, shell 13, python 5, markdown 2, config 1, text 1
```

Everything downstream inherits the gap: `cortex-findings`, `cortex-review` and `cortex-impact`
all reason about a repository with a third of its code missing, and nothing tells the reader.

## The tension with the stated design

The comment at the top of the same file says:

> Which files belong to a repository is a question git already answers, so in a git repo Cortex
> asks git rather than reimplementing .gitignore.

`bin` and `obj` override git for files git explicitly tracks. `.cortexignore` — documented as
"the single source of truth: every generator and the /audit ritual reads THIS file" — cannot
re-include them, because this list is separate and hardcoded.

## Reproduction

```bash
mkdir -p demo/bin && cd demo && git init -q
printf '#!/bin/sh\necho hi\n' > bin/tool.sh
git add -A && git -c user.email=a@b -c user.name=c commit -qm init
node /path/to/cortex/index/cortex-index.mjs .
# → Indexed 0 files
```

## Suggested directions

1. Do not skip a directory when the files inside it are git-tracked — the walker already
   shells out to git, so the information is at hand.
2. Failing that, report what was skipped: `Indexed 26 files (12 tracked files skipped: bin/)`.
   A silent gap is the part that costs the most.
3. Or let `.cortexignore` re-include, so the documented single source of truth actually is one.

Happy to open a PR for whichever direction you prefer.
