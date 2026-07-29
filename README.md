# homelab

Private backup and working repository for a Raspberry Pi 4 running CasaOS with 23 Docker
containers, an mdadm RAID1 array, and WiFi as its only network link.

## Layout

```
cortex/   the Cortex codebase — a plain-markdown knowledge vault plus an optional Node MCP
          server exposing recall/capture. 499 commits, 46 tags.
brain/    the live brain: daily health digests, weekly audits, and homelab incident notes.
          Written by cortex/tools/server/cortex-cron.sh at 06:00 daily.
```

## Why this repository exists

`cortex/` is the **only surviving copy** of its codebase. Upstream
`github.com/marinvch/ai-os` was reset to a clean slate and force-pushed on 2026-07-27; the
repository under that name is now an unrelated product (`@marinvch/cortex-init`, an npx
installer with no MCP server and no vault). The 499 commits here exist nowhere else.

The Pi runs from an SD card, has hard-locked roughly every 19 hours, and its restic backup to
Google Drive has been broken since 2026-07-11. This repository is the working offsite backup.

## Operational notes

- The Pi pushes here as remote **`offsite`** over SSH. `brain/` is mirrored every morning by
  `cortex-cron.sh`, best-effort — a dropped WiFi link must never fail the ritual.
- Personal vault folders (`context/`, `daily/`, `notes/`, `projects/`, `areas/`, `decisions/`,
  `inbox/`) are gitignored inside `cortex/`, so no personal data lives under that tree.
  Personal content lives in `brain/` only.
- Both histories were grafted onto `main` as merge commits, so every original commit remains
  reachable. The `code`, `code-homelab-digest`, and `brain` branches were removed after the
  merge because they are fully contained in `main`.

## Health digests

`brain/digests/YYYY-MM-DD.md` records uptime, clean/unclean boot, `brcmf` SDIO error count,
`roamoff`, RAID state and `mismatch_cnt`, container count, temperature, throttling, and disk
usage — with `mismatch_cnt`, `unclean_boot`, and `brcmf_errors` in the YAML frontmatter so
trends are greppable:

```bash
grep -c 'unclean_boot: true' brain/digests/*.md
```

**Open question:** the BCM43455 WiFi firmware wedges on the SDIO bus and hangs the machine.
`roamoff=1` was applied 2026-07-29 against a baseline of 10 unclean reboots in 8 days. A clean
run past **2026-08-08** means the mitigation worked. See `brain/projects/homelab/` for the
full incident write-up.
