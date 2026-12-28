// cross-map.mjs — the cross-repository map: which screen calls which endpoint in which service (#719).
//
// `routes.mjs` joins the calls and the handlers of several repos. This turns that answer into a file a
// team commits: it adds the screen a call is reached from, drops what moves on every unrelated edit, and
// compares two versions. Pure and deterministic: no clock, no network, no writes. Cloning the repos
// and opening the pull request is `tools/cortex-cross-map.mjs`'s job.
//
// What is left out, so that a map changes only when an edge does: line numbers, commits, and the
// absolute root. A query string never gets here, because a route path has none.
//
// Every edge is a floor, like the route map's: a URL built at runtime is counted in `unread`, not guessed.

import { byText } from "./order.mjs";
import { callReaches, normalizeRoutePath } from "../../core/route-path.js";

export const MAP_FORMAT = 1;
export const MAP_FILE = "cross-repo-map.json";

// Where the common front-end frameworks keep what a person navigates to.
const SCREEN = /(?:^|\/)(?:pages|views|screens|routes)\/.*\.(?:[jt]sx?|vue|svelte)$|(?:^|\/)app\/(?:.*\/)?page\.[jt]sx?$|\+page\.svelte$/;

/**
 * The UI entry points that reach `file`, nearest first found on each import path: files in a screen
 * folder, or, on a path that has none, the file nothing else imports. Tests are never an entry point.
 */
export function entriesOf(index, file) {
  const tests = new Set(index.files.filter((f) => f.isTest).map((f) => f.path));
  const importers = new Map();
  for (const e of index.edges) {
    if (tests.has(e.from) || e.from === e.to) continue;
    if (!importers.has(e.to)) importers.set(e.to, new Set());
    importers.get(e.to).add(e.from);
  }
  const screens = new Set();
  const tops = new Set();
  const seen = new Set([file]);
  for (const queue = [file]; queue.length; ) {
    const at = queue.shift();
    if (SCREEN.test(at)) { screens.add(at); continue; }
    const up = importers.get(at);
    if (!up) { tops.add(at); continue; }
    for (const next of up) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  }
  // A circle of imports has no top and may hold no screen: the calling file is what is known.
  const found = screens.size ? screens : tops;
  return [...(found.size ? found : [file])].sort(byText);
}

const callKey = (e) => JSON.stringify([e.call.repo, e.call.file, e.call.method, e.call.path]);
const edgeKey = (e) => JSON.stringify([callKey(e), e.via, e.handler]);

/**
 * `repos` is `[{ name, index }]` and `resolved` what `resolveRoutes` made of the same repos. One edge per
 * call and handler. `handler` null is a call no handler Cortex can see serves; `host` says it named
 * another host.
 */
export function crossMap(repos, resolved) {
  const indexOf = new Map(repos.map((r) => [r.name, r.index]));
  const entries = new Map();
  const entriesFor = (repo, file) => {
    const k = JSON.stringify([repo, file]);
    if (!entries.has(k)) entries.set(k, entriesOf(indexOf.get(repo), file));
    return entries.get(k);
  };
  const edges = new Map();
  for (const { call: c, targets } of resolved.links) {
    const call = { repo: c.repo, file: c.file, method: c.method ?? null, path: c.path, ...(c.host ? { host: c.host } : {}) };
    const from = { entries: entriesFor(c.repo, c.file), call };
    const rows = targets.length
      ? targets.map((t) => ({
        ...from,
        via: t.gateway ? { repo: t.gateway.repo, prefix: t.gateway.prefix } : null,
        handler: { repo: t.handler.repo, file: t.handler.file, name: t.handler.name ?? null, method: t.handler.method, path: t.handler.path },
      }))
      : [{ ...from, via: null, handler: null }];
    for (const row of rows) edges.set(edgeKey(row), row);
  }
  return {
    format: MAP_FORMAT,
    repositories: resolved.repos.map((r) => ({ name: r.name, calls: r.calls, handlers: r.handlers, unread: r.unread })),
    edges: [...edges.entries()].sort(([a], [b]) => byText(a, b)).map(([, e]) => e),
  };
}

export const mapText = (map) => `${JSON.stringify(map, null, 2)}\n`;

/** Why `doc` is not a map this version reads, or null. */
export function mapProblem(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return "it is not a JSON object";
  if (doc.format !== MAP_FORMAT) return `its format is ${JSON.stringify(doc.format)}, and this Cortex reads ${MAP_FORMAT}`;
  const isEdge = (e) => e && Array.isArray(e.entries) && e.call && typeof e.call.path === "string" && typeof e.call.repo === "string" && (e.handler === null || typeof e.handler?.repo === "string");
  if (!Array.isArray(doc.repositories) || !Array.isArray(doc.edges) || !doc.edges.every(isEdge)) return "its repositories or edges are not lists of the expected rows";
  return null;
}

const said = (h) => (h ? `${h.repo}/${h.file}${h.name ? ` ${h.name}()` : ""} (${h.method} ${h.path})` : "no handler Cortex can see");

/** One edge in one line. */
export function edgeLine(e) {
  const via = e.via ? ` via ${e.via.prefix}` : "";
  return `${e.call.method ?? "ANY"} ${e.call.path} from ${e.call.repo}/${e.call.file}${via} → ${e.handler || !e.call.host ? said(e.handler) : `another host (${e.call.host})`}`;
}

/**
 * What differs from `before` to `after`: `{ added, removed, changed }`. A call present in both whose
 * handlers or gateway differ is `changed`, `{ call, before: [edge], after: [edge] }`: that is a renamed or moved
 * endpoint. A call reached from other screens is `changed` too.
 */
export function diffMaps(before, after) {
  const group = (map) => {
    const m = new Map();
    for (const e of map?.edges ?? []) m.set(callKey(e), [...(m.get(callKey(e)) ?? []), e]);
    return m;
  };
  const [a, b] = [group(before), group(after)];
  const out = { added: [], removed: [], changed: [] };
  for (const [k, edges] of b) {
    if (!a.has(k)) out.added.push(...edges);
    else if (JSON.stringify(a.get(k)) !== JSON.stringify(edges)) out.changed.push({ call: edges[0].call, before: a.get(k), after: edges });
  }
  for (const [k, edges] of a) if (!b.has(k)) out.removed.push(...edges);
  return out;
}

/** The difference as markdown, for a pull request and for a terminal. */
export function diffText({ added, removed, changed }) {
  const lines = [];
  const section = (title, rows) => { if (rows.length) lines.push(`**${title}**`, "", ...rows, ""); };
  section("Changed", changed.flatMap((c) => [
    `- \`${c.call.method ?? "ANY"} ${c.call.path}\` from \`${c.call.repo}/${c.call.file}\``,
    ...c.before.map((e) => `  - was: ${edgeLine(e)}, reached from ${e.entries.join(", ")}`),
    ...c.after.map((e) => `  - now: ${edgeLine(e)}, reached from ${e.entries.join(", ")}`),
  ]));
  section("Added", added.map((e) => `- ${edgeLine(e)}`));
  section("Removed", removed.map((e) => `- ${edgeLine(e)}`));
  return lines.join("\n").trimEnd();
}

/**
 * The edges a question names. A path is matched the way the route map matches one, with or without a
 * method in front, against the call and the endpoint. Anything else is looked for as text in the files,
 * the screens, the handler and the repository names.
 */
export function askMap(map, question) {
  const q = String(question ?? "").trim();
  if (!q) return [];
  const m = /^(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(\/\S*)$/i.exec(q);
  if (m) {
    const method = m[1]?.toUpperCase() ?? null;
    const path = normalizeRoutePath(m[2]);
    const hit = (p) => typeof p === "string" && (p === path || callReaches(path, p) || callReaches(p, path));
    const okMethod = (e) => !method || [e.call.method, e.handler?.method].some((x) => !x || x === method || x === "ANY");
    return map.edges.filter((e) => okMethod(e) && (hit(e.call.path) || hit(e.handler?.path)));
  }
  const needle = q.toLowerCase();
  return map.edges.filter((e) =>
    [e.call.repo, e.call.file, ...e.entries, e.handler?.repo, e.handler?.file, e.handler?.name].some((s) => s && s.toLowerCase().includes(needle)));
}
