import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  CORTEX_MARKETPLACE, CORTEX_PLUGIN, SETTINGS_REL, mergeSharedPlugin, pinSource, sharedPluginSource, sharedPluginStatus, teamServed,
} from "../lib/shared-plugin.mjs";
import { tempDir } from "./tmp.mjs";

// What a merge must add, as parsed JSON: the entry shapes are the documented ones
// (code.claude.com/docs/en/settings-reference, `extraKnownMarketplaces` and `enabledPlugins`).
const OURS = {
  extraKnownMarketplaces: { cortex: { source: { source: "github", repo: "marinvch/Cortex" } } },
  enabledPlugins: { "cortex@cortex": true },
};

// A settings.json a team already has: hooks, permissions, a marketplace and a plugin of their own.
const TEAM = `{
  "permissions": {
    "allow": ["Bash(npm test)", "Read(./src/**)"],
    "deny": ["Read(./.env)"]
  },
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{ "type": "command", "command": "echo \\"}\\" && bash .claude/hooks/format.sh" }]
      }
    ]
  },
  "extraKnownMarketplaces": {
    "acme-tools": {
      "source": { "source": "github", "repo": "acme-corp/claude-plugins" }
    }
  },
  "enabledPlugins": {
    "code-formatter@acme-tools": true,
    "experimental@personal": false
  },
  "model": "sonnet"
}
`;

/**
 * Every line of `before`, in order, is still a line of `after` — a merge only ever inserts. The one
 * change JSON forces is a comma after what used to be an object's last member.
 */
function onlyInserted(before, after) {
  const got = after.split(/\r?\n/);
  let j = 0;
  for (const line of before.split(/\r?\n/)) {
    while (j < got.length && got[j] !== line && got[j] !== line + ",") j++;
    assert.ok(j < got.length, `line kept verbatim: ${JSON.stringify(line)}`);
    j++;
  }
}

// --- the merge ----------------------------------------------------------------------------------

test("with no settings file, the merge writes the two documented entries and nothing else", () => {
  const r = mergeSharedPlugin(null);
  assert.equal(r.text, JSON.stringify(OURS, null, 2) + "\n");
  assert.deepEqual(r.added, ["extraKnownMarketplaces.cortex", "enabledPlugins.cortex@cortex"]);
  assert.deepEqual(r.kept, []);
});

test("the entry shapes are the documented ones", () => {
  assert.deepEqual(CORTEX_MARKETPLACE, { name: "cortex", entry: { source: { source: "github", repo: "marinvch/Cortex" } } });
  assert.equal(CORTEX_PLUGIN, "cortex@cortex");
  assert.equal(SETTINGS_REL, ".claude/settings.json");
});

test("a team's settings keep every key, marketplace and plugin they had — the merge only inserts", () => {
  const r = mergeSharedPlugin(TEAM);
  const want = JSON.parse(TEAM);
  want.extraKnownMarketplaces.cortex = OURS.extraKnownMarketplaces.cortex;
  want.enabledPlugins["cortex@cortex"] = true;
  assert.deepEqual(JSON.parse(r.text), want);
  onlyInserted(TEAM, r.text);
  assert.deepEqual(r.added, ["extraKnownMarketplaces.cortex", "enabledPlugins.cortex@cortex"]);
  // Inserted at the indentation the file already uses, so the diff is two small hunks.
  assert.match(r.text, /\n    "acme-tools": \{[\s\S]*\n    },\n    "cortex": \{\n      "source": \{\n        "source": "github",/);
  assert.match(r.text, /"experimental@personal": false,\n    "cortex@cortex": true\n  },\n  "model": "sonnet"\n}\n$/);
});

test("a second run changes nothing, byte for byte", () => {
  const once = mergeSharedPlugin(TEAM).text;
  const twice = mergeSharedPlugin(once);
  assert.equal(twice.text, once);
  assert.deepEqual(twice.added, []);
  assert.deepEqual(twice.kept, ["extraKnownMarketplaces.cortex", "enabledPlugins.cortex@cortex"]);
});

test("an entry already there is left alone, whatever it says", () => {
  // The team turned Cortex off on purpose, and registered a fork under the same name: both stand.
  const text = JSON.stringify({
    extraKnownMarketplaces: { cortex: { source: { source: "directory", path: "../cortex-fork" } } },
    enabledPlugins: { "cortex@cortex": false },
  }, null, 2) + "\n";
  const r = mergeSharedPlugin(text);
  assert.equal(r.text, text);
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.kept, ["extraKnownMarketplaces.cortex", "enabledPlugins.cortex@cortex"]);
});

test("only the missing half is added", () => {
  const text = '{\n  "enabledPlugins": {\n    "cortex@cortex": true\n  }\n}\n';
  const r = mergeSharedPlugin(text);
  assert.deepEqual(r.added, ["extraKnownMarketplaces.cortex"]);
  assert.deepEqual(JSON.parse(r.text), { enabledPlugins: { "cortex@cortex": true }, extraKnownMarketplaces: OURS.extraKnownMarketplaces });
});

test("a file that spells the key additionalMarketplaces gets the entry there, not a second key", () => {
  const text = '{\n  "additionalMarketplaces": {\n    "acme": { "source": { "source": "github", "repo": "a/b" } }\n  }\n}\n';
  const r = mergeSharedPlugin(text);
  const got = JSON.parse(r.text);
  assert.equal(got.extraKnownMarketplaces, undefined, "no second spelling beside the one the team uses");
  assert.deepEqual(got.additionalMarketplaces.cortex, OURS.extraKnownMarketplaces.cortex);
  assert.deepEqual(r.added, ["additionalMarketplaces.cortex", "enabledPlugins.cortex@cortex"]);
  assert.deepEqual(mergeSharedPlugin(r.text).added, [], "and a re-run sees it there");
});

test("a key written twice gets the entry in the copy Claude Code reads — the last", () => {
  // JSON.parse, and so Claude Code, keeps the last of two same-named keys. Writing into the first
  // would add an entry nobody reads and report it as done.
  const text = '{\n  "enabledPlugins": {\n    "a@x": true\n  },\n  "enabledPlugins": {\n    "b@x": true\n  }\n}\n';
  const r = mergeSharedPlugin(text);
  assert.deepEqual(JSON.parse(r.text).enabledPlugins, { "b@x": true, "cortex@cortex": true });
  assert.match(r.text, /^\{\n  "enabledPlugins": \{\n    "a@x": true\n  \},/, "the first copy is untouched");
});

test("CRLF, four-space and tab-indented files are written back in their own style", () => {
  const crlf = '{\r\n    "model": "sonnet"\r\n}\r\n';
  const a = mergeSharedPlugin(crlf).text;
  assert.ok(!/[^\r]\n/.test(a), "every line ending stays CRLF");
  assert.match(a, /\r\n    "enabledPlugins": \{\r\n        "cortex@cortex": true\r\n    \}\r\n\}\r\n$/);
  const tabs = '{\n\t"model": "sonnet"\n}\n';
  assert.match(mergeSharedPlugin(tabs).text, /\n\t"enabledPlugins": \{\n\t\t"cortex@cortex": true\n\t\}\n\}\n$/);
});

test("an empty object, a one-line file, a missing final newline and a BOM all merge to valid JSON", () => {
  for (const text of ["{}", "{}\n", '{"model":"sonnet"}', '{ "model": "sonnet" }\n', '{\n  "model": "sonnet"\n}', '\uFEFF{\n  "model": "sonnet"\n}\n']) {
    const r = mergeSharedPlugin(text);
    const body = r.text.replace(/^\uFEFF/, "");
    assert.deepEqual(JSON.parse(body), { ...JSON.parse(text.replace(/^\uFEFF/, "")), ...OURS }, JSON.stringify(text));
    assert.equal(r.text.startsWith("\uFEFF"), text.startsWith("\uFEFF"), "a BOM is kept exactly when it was there");
    assert.equal(/\n$/.test(r.text), /\n$/.test(text), "the final newline is kept as it was");
    assert.equal(mergeSharedPlugin(r.text).text, r.text, "and it is stable");
  }
  assert.equal(mergeSharedPlugin("{}\n").text, JSON.stringify(OURS, null, 2) + "\n");
  assert.equal(
    mergeSharedPlugin('{ "model": "sonnet" }\n').text,
    '{ "model": "sonnet", "extraKnownMarketplaces": {"cortex":{"source":{"source":"github","repo":"marinvch/Cortex"}}}, "enabledPlugins": {"cortex@cortex":true} }\n',
    "a one-line file stays one line",
  );
});

test("a settings file that is not JSON, or not an object, is refused with a sentence and never rewritten", () => {
  const cases = [
    ["{ not json", /not valid JSON/],
    ["", /not valid JSON/],
    ["// comment\n{}", /not valid JSON/],
    ["[]", /not a JSON object/],
    ["null", /not a JSON object/],
    ['{ "enabledPlugins": ["cortex@cortex"] }', /`enabledPlugins` is not an object/],
    ['{ "extraKnownMarketplaces": "cortex" }', /`extraKnownMarketplaces` is not an object/],
  ];
  for (const [text, why] of cases) {
    assert.throws(() => mergeSharedPlugin(text), (e) => e.code === "settings_unreadable" && why.test(e.message), JSON.stringify(text));
  }
});

// --- which repos are a team's -------------------------------------------------------------------

function repoWith(files = {}) {
  const root = tempDir("cortex-team-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

test("the work profile makes a repo a team's, and says so", () => {
  const t = teamServed(repoWith(), { CORTEX_PROFILE: "work" });
  assert.equal(t.team, true);
  assert.match(t.why, /CORTEX_PROFILE=work/);
});

test("a team-brain connector makes a repo a team's on any profile, naming the team", () => {
  const root = repoWith({ ".cortex/connector.json": JSON.stringify({ team: "platform", project: "api", teamBrainRepo: "git@example.com:t/brain.git" }) });
  for (const env of [{}, { CORTEX_PROFILE: "home" }, { CORTEX_PROFILE: "lab" }]) {
    const t = teamServed(root, env);
    assert.equal(t.team, true, JSON.stringify(env));
    assert.match(t.why, /\.cortex\/connector\.json/);
    assert.match(t.why, /platform/);
  }
  // An older connector shape, or one that does not parse, is still a connector.
  assert.equal(teamServed(repoWith({ ".cortex/connector.json": "{ bad" }), {}).team, true);
});

test("an old {slug} connector is a team's repo, but its slug is not named as the team", () => {
  // `/join-team` wrote the PROJECT's slug into that field (mcp/lib/team.js), so on a real workspace
  // every repo was said to belong to a team named after itself: "the web-app team's brain".
  const t = teamServed(repoWith({ ".cortex/connector.json": JSON.stringify({ slug: "web-app", teamBrainRepo: "https://example.com/t/brain.git" }) }), {});
  assert.equal(t.team, true);
  assert.doesNotMatch(t.why, /web-app/, "the project slug is not a team name");
  assert.match(t.why, /connects this repo to a team brain/);
});

test("home and lab with no connector are not a team's — nothing is offered", () => {
  for (const env of [{}, { CORTEX_PROFILE: "home" }, { CORTEX_PROFILE: "lab" }, { CORTEX_PROFILE: "" }]) {
    assert.deepEqual(teamServed(repoWith(), env), { team: false, why: null }, JSON.stringify(env));
  }
});

test("a profile value that is not one of the three is not read as work, and does not throw", () => {
  assert.equal(teamServed(repoWith(), { CORTEX_PROFILE: "works" }).team, false);
  assert.equal(teamServed(repoWith(), { CORTEX_PROFILE: " WORK " }).team, true, "resolveProfile's own normalising");
});

// --- what is on disk now ------------------------------------------------------------------------

test("status reads the settings file: absent, served, half-served, or unreadable", () => {
  assert.deepEqual(sharedPluginStatus(repoWith()), { settings: "absent", served: false, problem: null, missing: ["extraKnownMarketplaces.cortex", "enabledPlugins.cortex@cortex"], autoUpdate: null, ref: null });
  const served = repoWith({ [SETTINGS_REL]: mergeSharedPlugin(TEAM).text });
  assert.deepEqual(sharedPluginStatus(served), { settings: "ok", served: true, problem: null, missing: [], autoUpdate: null, ref: null });
  const half = repoWith({ [SETTINGS_REL]: '{ "enabledPlugins": { "cortex@cortex": false } }' });
  assert.deepEqual(sharedPluginStatus(half), { settings: "ok", served: false, problem: null, missing: ["extraKnownMarketplaces.cortex"], autoUpdate: null, ref: null });
  const bad = sharedPluginStatus(repoWith({ [SETTINGS_REL]: "{ nope" }));
  assert.equal(bad.settings, "unreadable");
  assert.equal(bad.served, false);
  assert.match(bad.problem, /not valid JSON/);
});

// --- auto-update: its own choice, off unless asked --------------------------------------------------
//
// settings-reference, `extraKnownMarketplaces`: "an object with a `source` object and an optional
// `autoUpdate` Boolean". `"autoUpdate": true` makes Claude Code refresh the marketplace and update its
// plugins in the background after startup; third-party marketplaces default to false.

const WITH_AUTO = { source: { source: "github", repo: "marinvch/Cortex" }, autoUpdate: true };

test("without the choice, autoUpdate is never written", () => {
  for (const text of [null, "{}\n", TEAM]) {
    const r = mergeSharedPlugin(text);
    assert.equal(JSON.parse(r.text).extraKnownMarketplaces.cortex.autoUpdate, undefined, JSON.stringify(text));
    assert.equal(r.autoUpdate, "not asked");
  }
  assert.equal(mergeSharedPlugin(TEAM, { autoUpdate: false }).text, mergeSharedPlugin(TEAM).text, "false is the same as not asking");
});

test("with the choice, a new cortex entry carries autoUpdate: true", () => {
  const fresh = mergeSharedPlugin(null, { autoUpdate: true });
  assert.deepEqual(JSON.parse(fresh.text).extraKnownMarketplaces.cortex, WITH_AUTO);
  assert.equal(fresh.autoUpdate, "set");
  assert.equal(JSON.parse(fresh.text).enabledPlugins["cortex@cortex"], true, "the plugin entry stays the Boolean true");
  const team = mergeSharedPlugin(TEAM, { autoUpdate: true });
  assert.deepEqual(JSON.parse(team.text).extraKnownMarketplaces.cortex, WITH_AUTO);
  assert.equal(JSON.parse(team.text).enabledPlugins["cortex@cortex"], true, "in an existing file too");
  onlyInserted(TEAM, team.text);
  assert.match(team.text, /"repo": "marinvch\/Cortex"\n      \},\n      "autoUpdate": true\n    \}/, "in the file's own style");
});

test("an existing cortex entry's autoUpdate is never changed — true, false or unset", () => {
  for (const auto of [true, false, undefined]) {
    const entry = { source: { source: "github", repo: "marinvch/Cortex" }, ...(auto === undefined ? {} : { autoUpdate: auto }) };
    const text = JSON.stringify({ extraKnownMarketplaces: { cortex: entry } }, null, 2) + "\n";
    for (const ask of [true, false]) {
      const r = mergeSharedPlugin(text, { autoUpdate: ask });
      assert.deepEqual(JSON.parse(r.text).extraKnownMarketplaces.cortex, entry, `${auto} / asked ${ask}`);
      assert.equal(r.autoUpdate, `kept ${auto === undefined ? "unset" : auto}`);
    }
  }
});

test("the choice is idempotent: a second run with it changes nothing", () => {
  const once = mergeSharedPlugin(TEAM, { autoUpdate: true }).text;
  const twice = mergeSharedPlugin(once, { autoUpdate: true });
  assert.equal(twice.text, once);
  assert.deepEqual(twice.added, []);
  assert.equal(twice.autoUpdate, "kept true");
});

// --- the source: an organisation's fork (#622) ------------------------------------------------------

test("a new cortex entry points at the source it is given, in each documented shape", () => {
  for (const source of [
    { source: "github", repo: "acme/cortex" },
    { source: "git", url: "https://git.example.com/acme/cortex.git" },
    { source: "directory", path: "/srv/marketplaces/cortex" },
  ]) {
    for (const text of [null, "{}\n", TEAM]) {
      const r = mergeSharedPlugin(text, { source });
      assert.deepEqual(JSON.parse(r.text).extraKnownMarketplaces.cortex, { source }, JSON.stringify(source));
      assert.equal(JSON.parse(r.text).enabledPlugins["cortex@cortex"], true);
      if (text === TEAM) onlyInserted(TEAM, r.text);
    }
    const auto = mergeSharedPlugin(null, { source, autoUpdate: true });
    assert.deepEqual(JSON.parse(auto.text).extraKnownMarketplaces.cortex, { source, autoUpdate: true }, "autoUpdate follows the fork");
  }
  assert.match(mergeSharedPlugin(TEAM, { source: { source: "github", repo: "acme/cortex" } }).text, /"repo": "acme\/cortex"/);
});

test("with no source given, the merge is byte-for-byte what it was before sources existed", () => {
  for (const text of [null, "{}\n", TEAM, '{ "model": "sonnet" }\n']) {
    const plain = mergeSharedPlugin(text).text;
    assert.equal(mergeSharedPlugin(text, { source: CORTEX_MARKETPLACE.entry.source }).text, plain, JSON.stringify(text));
    assert.equal(mergeSharedPlugin(text, { source: sharedPluginSource(repoWith(), { env: {} }).source }).text, plain, "the resolved default too");
  }
});

test("an existing cortex entry from another source is still left alone when a fork is the source", () => {
  const text = JSON.stringify({ extraKnownMarketplaces: { cortex: OURS.extraKnownMarketplaces.cortex } }, null, 2) + "\n";
  const r = mergeSharedPlugin(text, { source: { source: "github", repo: "acme/cortex" } });
  assert.deepEqual(JSON.parse(r.text).extraKnownMarketplaces.cortex, OURS.extraKnownMarketplaces.cortex, "upstream stays upstream");
  assert.deepEqual(r.kept, ["extraKnownMarketplaces.cortex"]);
});

test("sharedPluginSource reads the connector's source below CORTEX_SOURCE and --source", () => {
  const connected = repoWith({ ".cortex/connector.json": JSON.stringify({ team: "platform", project: "api", teamBrainRepo: "git@example.com:t/brain.git", source: "acme/cortex" }) });
  assert.deepEqual(sharedPluginSource(connected, { env: {} }), {
    text: "acme/cortex", from: "connector", source: { source: "github", repo: "acme/cortex" }, isDefault: false,
    cloneUrl: "https://github.com/acme/cortex.git",
  });
  assert.equal(sharedPluginSource(connected, { env: { CORTEX_SOURCE: "other-org/cortex" } }).text, "other-org/cortex");
  assert.equal(sharedPluginSource(connected, { argument: "third/cortex", env: { CORTEX_SOURCE: "other-org/cortex" } }).text, "third/cortex");
  const plain = sharedPluginSource(repoWith(), { env: {} });
  assert.equal(plain.isDefault, true);
  assert.equal(plain.cloneUrl, "https://github.com/marinvch/Cortex.git");
  assert.equal(sharedPluginSource(repoWith(), { env: { CORTEX_SOURCE: "/srv/cortex" } }).cloneUrl, null, "CI cannot clone a directory");
  assert.throws(() => sharedPluginSource(repoWith(), { env: { CORTEX_SOURCE: "../cortex" } }), (e) => e.code === "source_refused");
});

// --- a pin (F26) ------------------------------------------------------------------------------------
//
// plugins/marketplace-reference, "Fields by type": `ref` on a github or git marketplace source is a
// "Branch, tag, or the full lowercase SHA of a commit on a branch or tag". Cortex's plugin entry is
// a path inside its marketplace, so pinning the marketplace pins the plugin.

const SHA = "a1b2c3d4".repeat(5);

test("a pin is written as the source's ref, on the default and on a fork", () => {
  for (const source of [CORTEX_MARKETPLACE.entry.source, { source: "github", repo: "acme/cortex" }, { source: "git", url: "https://git.example.com/acme/cortex.git" }]) {
    for (const ref of ["v3.3.0", "stable", "release/2026", "релийз/3", SHA]) {
      const r = mergeSharedPlugin(TEAM, { source: pinSource(source, ref) });
      assert.deepEqual(JSON.parse(r.text).extraKnownMarketplaces.cortex, { source: { ...source, ref } });
      onlyInserted(TEAM, r.text);
    }
  }
});

test("no pin leaves the source exactly as it was", () => {
  for (const none of [null, undefined]) assert.deepEqual(pinSource({ source: "github", repo: "acme/cortex" }, none), { source: "github", repo: "acme/cortex" });
});

test("a pin that git or Claude Code could not follow is refused before anything is written", () => {
  const gh = { source: "github", repo: "acme/cortex" };
  for (const bad of ["", "  ", "-upload-pack=x", "a b", "a..b", "a//b", "/a", "a/", "a.lock", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{1}", "@", ".a", "x/.a", "a.", "a\nb"]) {
    assert.throws(() => pinSource(gh, bad), (e) => e.code === "source_refused", JSON.stringify(bad));
  }
  assert.throws(() => pinSource(gh, SHA.slice(0, 12)), /full 40-character/, "a shortened commit is not a pin");
  assert.throws(() => pinSource(gh, SHA.toUpperCase()), /full 40-character/);
  assert.throws(() => pinSource({ source: "directory", path: "/srv/cortex" }, "v1"), /local path/);
});

test("status names the ref an existing entry is pinned to", () => {
  const pinned = mergeSharedPlugin(null, { source: pinSource(CORTEX_MARKETPLACE.entry.source, "v3.3.0") }).text;
  assert.equal(sharedPluginStatus(repoWith({ [SETTINGS_REL]: pinned })).ref, "v3.3.0");
});

test("status says what the cortex entry's autoUpdate is", () => {
  assert.equal(sharedPluginStatus(repoWith()).autoUpdate, null, "no entry");
  assert.equal(sharedPluginStatus(repoWith({ [SETTINGS_REL]: mergeSharedPlugin(null).text })).autoUpdate, null, "entry, unset");
  assert.equal(sharedPluginStatus(repoWith({ [SETTINGS_REL]: mergeSharedPlugin(null, { autoUpdate: true }).text })).autoUpdate, true);
  const off = JSON.stringify({ extraKnownMarketplaces: { cortex: { ...OURS.extraKnownMarketplaces.cortex, autoUpdate: false } } });
  assert.equal(sharedPluginStatus(repoWith({ [SETTINGS_REL]: off })).autoUpdate, false);
});
