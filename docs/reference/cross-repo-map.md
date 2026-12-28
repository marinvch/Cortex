# A map across repositories

For a team whose front end and services live in several repositories. One committed file, `cross-repo-map.json`,
says which screen makes which API call, and which service and handler serves it. It is built from the code
without a model, and a change to it arrives as a pull request. `/ask-another-repo` answers from it.

It is tested against local git repositories with a stand-in for GitHub. Try it on two real ones first.

`<cortex>` below is a clone of Cortex at a release tag.

## 1. See it once

With the repositories checked out side by side:

```bash
node <cortex>/tools/cortex-cross-map.mjs build <the folder that holds them>
```

It prints the map and writes nothing. What Cortex reads calls and handlers from is listed in
[the CLI table](repo-map.md#see-the-repo-dont-read-about-it) under `cortex-routes`.

## 2. Choose where it lives

A repository with a `fleet.json` that lists the others. If you already deliver
[one setup to many repositories](fleet.md), use that one.

```json
{
  "format": 1,
  "repositories": ["https://github.com/your-org/web", "https://github.com/your-org/orders"]
}
```

```bash
node <cortex>/tools/cortex-cross-map.mjs refresh --dry-run   # in a checkout of that repository
node <cortex>/tools/cortex-cross-map.mjs refresh
```

`refresh` clones each repository, builds the map, and opens one pull request when it differs from the
committed one. The pull request lists each call that changed, with the old and the new handler. While it is open
a later change is a commit on top of it. Closed without a merge, that same change is not opened again. Nothing is
ever merged for you. If one repository cannot be read, nothing is opened.

It needs the [GitHub CLI](https://cli.github.com), signed in. On the `work` profile only
[approved destinations](privacy.md#approved-destinations-on-work) are reached. `lab` sends nothing.

## 3. Refresh it on a schedule

In the repository that keeps the map, as `.github/workflows/cross-repo-map.yml`. The token comes from a GitHub
App with **Contents** (read) on the listed repositories, and **Contents** and **Pull requests** (write) on this one.

```yaml
name: cross-repo map
on:
  schedule: [{ cron: "0 5 * * 1-5" }]
  workflow_dispatch:
permissions: {}
jobs:
  refresh:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e # v3.5.0
        id: app
        with:
          app-id: ${{ vars.MAP_APP_ID }}
          private-key: ${{ secrets.MAP_APP_KEY }}
          owner: ${{ github.repository_owner }}
      - env:
          GH_TOKEN: ${{ steps.app.outputs.token }}
        run: |
          gh auth setup-git
          git clone -q "https://github.com/$GITHUB_REPOSITORY" map
          git clone -q --depth 1 --branch <release tag> https://github.com/marinvch/Cortex cortex
          node cortex/tools/cortex-cross-map.mjs refresh --source map
```

## 4. Ask it

```
/ask-another-repo who serves GET /orders/:id
```

It reads the map from this repository or from a checkout beside it. The same without Claude:

```bash
node <cortex>/tools/cortex-cross-map.mjs ask "GET /orders/:id" --map path/to/cross-repo-map.json
```

## What it does not know

- **It is a floor.** A URL put together at runtime is counted in `unread` and not in the map. No edge does not
  mean nobody calls it.
- **A screen is a file** in a `pages`, `views`, `screens` or `routes` folder, or a Next.js `page` or SvelteKit
  `+page`. Where a project has none, it is the file nothing else imports.
- **There are no line numbers in it**, so an unrelated edit does not change it.
