// One order and one JSON reader for this package (lib/text.js).
//
// `localeCompare` asks the machine's collation, so two teammates publishing one contract wrote
// different bytes. A byte-order mark is what Windows editors and PowerShell put in front of a file, and
// `JSON.parse` refuses it: a joined repo was read as a repo with no team, without a word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { byText, parseJson } from "../lib/text.js";
import { parseContract } from "../lib/contract.js";
import { parseStoryLinks } from "../lib/story-links.js";
import { readRoster, setMember } from "../lib/roster.js";
import { readTeamDoc } from "../lib/integrations.js";
import { readTeamSource, seedTeamBrain } from "../lib/team.js";
import { resolveBrain } from "../lib/resolve.js";
import { listProjects } from "../lib/projects.js";
import { tempDir } from "./tmp.js";

const BOM = "\ufeff";
const MCP = join(dirname(fileURLToPath(import.meta.url)), "..");

test("text is ordered by code unit, never by the machine's locale", () => {
  assert.deepEqual(["b", "a", "B", "é", "Z", "a-b", "a_b", "aB"].sort(byText), ["B", "Z", "a", "a-b", "aB", "a_b", "b", "é"]);
  const files = [join(MCP, "cortex.js"), join(MCP, "server.js")];
  for (const d of ["lib", join("lib", "trackers")]) for (const f of readdirSync(join(MCP, d))) if (f.endsWith(".js")) files.push(join(MCP, d, f));
  const asks = files.filter((f) => /\.localeCompare\(/.test(readFileSync(f, "utf8")));
  assert.deepEqual(asks, [], "a list a teammate reads must not depend on who wrote it");
});

test("a contract's lists come out in code-unit order, the order index/lib/contract.mjs writes", () => {
  const ep = (path, method = "GET") => ({ method, path, files: [] });
  const c = parseContract(JSON.stringify({
    format: 1, source: "routes",
    serves: [ep("/a_b"), ep("/users"), ep("/Users"), ep("/a-b"), ep("/users", "DELETE")],
    calls: [{ ...ep("/x"), host: "b.example" }, { ...ep("/x"), host: "a.example" }],
    bases: [], events: [{ kind: "publish", name: "order", files: [] }, { kind: "consume", name: "Order", files: [] }],
    unread: [{ what: "b", why: "x" }, { what: "B", why: "x" }],
  }));
  assert.deepEqual(c.serves.map((r) => `${r.method} ${r.path}`), ["GET /Users", "GET /a-b", "GET /a_b", "DELETE /users", "GET /users"]);
  assert.deepEqual(c.calls.map((r) => r.host), ["a.example", "b.example"]);
  assert.deepEqual(c.events.map((r) => r.name), ["Order", "order"]);
  assert.deepEqual(c.unread.map((r) => r.what), ["B", "b"]);
});

test("projects are listed in code-unit order", () => {
  const root = tempDir("order-");
  mkdirSync(join(root, "projects"));
  for (const f of ["b.md", "a_b.md", "a-b.md", "Z.md"]) writeFileSync(join(root, "projects", f), "x\n");
  assert.deepEqual(listProjects(root).map((p) => p.slug), ["Z", "a-b", "a_b", "b"]);
});

test("parseJson drops one leading byte-order mark and nothing else", () => {
  assert.deepEqual(parseJson(`${BOM}{"a":"${BOM}"}`), { a: BOM });
  assert.deepEqual(parseJson(Buffer.from('{"a":1}')), { a: 1 });
  assert.throws(() => parseJson(`${BOM}${BOM}{}`), SyntaxError);
});

test("a connector saved with a byte-order mark still names the team", () => {
  const root = tempDir("bom-vault-");
  const repo = tempDir("bom-repo-");
  mkdirSync(join(repo, ".cortex"));
  writeFileSync(join(repo, ".cortex", "connector.json"), BOM + JSON.stringify({ team: "harbor", project: "shop" }));
  const b = resolveBrain({ cwd: repo, env: { CORTEX_ROOT: root } });
  assert.equal(b.team, "harbor");
  assert.equal(b.project, "shop");
});

test("team.json saved with a byte-order mark is read, and re-seeding the brain keeps its members", () => {
  const clone = tempDir("bom-clone-");
  const doc = { source: "acme/cortex", members: [{ handle: "dev-a", roles: ["backend"], projects: [] }], integrations: [] };
  const save = () => writeFileSync(join(clone, "team.json"), BOM + JSON.stringify(doc));
  save();
  assert.equal(readTeamSource(clone), "acme/cortex");
  assert.deepEqual(readTeamDoc(clone), doc);
  assert.equal(readRoster(clone).members[0].handle, "dev-a");
  assert.equal(setMember(clone, { handle: "dev-b", roles: ["qa"] }).action, "added");
  save();
  seedTeamBrain(clone, { name: "harbor", projects: [], source: "acme/other" });
  assert.deepEqual(readRoster(clone).members.map((m) => m.handle), ["dev-a"], "the members are not replaced by an empty document");
});

test("re-seeding a brain whose team.json cannot be read refuses, and writes over nothing", () => {
  const clone = tempDir("broken-clone-");
  for (const broken of ['{ "members": [{ "handle": "dev-a" }], }', "[]", "null"]) {
    writeFileSync(join(clone, "team.json"), broken);
    assert.throws(() => seedTeamBrain(clone, { name: "harbor", projects: ["shop"], source: "acme/other" }), /team\.json in the team-brain is not/, broken);
    assert.equal(readFileSync(join(clone, "team.json"), "utf8"), broken, "the members in it are still there to be fixed");
    assert.deepEqual(readdirSync(clone), ["team.json"], "nothing else was seeded");
  }
});

test("a contract or story links file saved with a byte-order mark is published, not refused", () => {
  assert.equal(parseContract(BOM + JSON.stringify({ format: 1, source: "none", serves: [], calls: [], events: [], unread: [] })).source, "none");
  assert.doesNotThrow(() => parseStoryLinks(BOM + JSON.stringify({ format: 1, stories: [] })));
});
