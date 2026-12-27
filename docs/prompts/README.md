# docs/prompts/

**Retired.** `/clarify-request` used to save the prompts it sharpened here, one file each. It now saves
them to `.cortex/index/prompts/YYYY-MM-DD-<slug>.md` in the repo you are working in, and only where git
ignores that path: a real prompt names clients, repos and plans, and this folder is ignored in Cortex's own
checkout only, not in yours.

Files already here stay yours and stay ignored (`docs/prompts/*` in `.gitignore`). Nothing reads them, so
delete them when you like.

The records are what to look at before tuning the vagueness threshold in
`.claude/hooks/optimize-prompt.mjs`.
