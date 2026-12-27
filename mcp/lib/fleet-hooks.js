// fleet-hooks.js — merge a setup source's hook registrations into a repository's `.claude/settings.json` (#713).
//
// A hook script does nothing until settings.json names it, and settings.json is the team's file. So the
// source's `shared/.claude/settings.json` is never copied: its `hooks` entries are appended to the
// repository's own, as text, in the file's own style (`core/json-text.js`). What an earlier delivery
// added is known by hash from the delivery record, so an entry the source changed or dropped is taken
// out, and an entry the team wrote is never touched. Text in, text out; `fleet.js` writes it through
// `writeTracked`.

import { createHash } from "node:crypto";
import { appendItems, insertUnder, memberAt, removeItems, skipWs, textStyle } from "../../core/json-text.js";

export const SETTINGS_REL = ".claude/settings.json";

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** A hash of an entry's meaning: key order and layout do not change it. */
export function entryHash(value) {
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
    : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  return createHash("sha256").update(JSON.stringify(sorted(value)), "utf8").digest("hex");
}

/** Why a settings document's hooks cannot be merged, or null. */
export function hooksProblem(doc) {
  if (!isObject(doc)) return "is not a JSON object";
  if (doc.hooks === undefined) return null;
  if (!isObject(doc.hooks)) return "has a hooks value that is not an object";
  for (const [event, list] of Object.entries(doc.hooks)) {
    if (!Array.isArray(list) || !list.every(isObject)) return `has a ${JSON.stringify(event)} hook value that is not a list of objects`;
  }
  return null;
}

function parse(text) {
  let doc;
  try {
    doc = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { problem: "is not valid JSON" };
  }
  const problem = hooksProblem(doc);
  return problem ? { problem } : { doc };
}

/**
 * `{ text, added, removed }`, or `{ problem }` when the repository's file cannot be merged into.
 * `text` is the file as it should be (null for no file), `wanted` the source's `hooks` object, and
 * `earlier` the hashes a previous delivery recorded, by event.
 */
export function mergeHooks(text, wanted, earlier = {}) {
  if (text === null) {
    const added = Object.values(wanted).flat().length;
    return { text: added ? `${JSON.stringify({ hooks: wanted }, null, 2)}\n` : null, added, removed: 0 };
  }
  const first = parse(text);
  if (first.problem) return first;
  const root = skipWs(text, text.startsWith("\uFEFF") ? 1 : 0);
  const style = textStyle(text, root);
  const listAt = (t, event) => {
    const hooks = memberAt(t, root, "hooks");
    return hooks && memberAt(t, hooks.valueStart, event);
  };
  let added = 0;
  let removed = 0;
  let out = text;
  for (const event of new Set([...Object.keys(earlier), ...Object.keys(wanted)])) {
    const want = wanted[event] ?? [];
    const wantHashes = want.map(entryHash);
    const here = (first.doc.hooks?.[event] ?? []).map(entryHash);
    const stale = new Set((earlier[event] ?? []).filter((h) => !wantHashes.includes(h) && here.includes(h)));
    if (stale.size) {
      out = removeItems(out, listAt(out, event).valueStart, (v) => stale.has(entryHash(v)));
      removed += stale.size;
    }
    const missing = want.filter((_, i) => !here.includes(wantHashes[i]));
    if (missing.length) {
      const list = listAt(out, event);
      out = list ? appendItems(out, list.valueStart, missing, style) : insertUnder(out, root, "hooks", event, missing, style);
      added += missing.length;
    }
  }
  // Read back and compared, as every edit through json-text.js is.
  const after = parse(out);
  const whole = !after.problem && Object.entries(wanted).every(([event, want]) => {
    const now = (after.doc.hooks?.[event] ?? []).map(entryHash);
    return want.every((w) => now.includes(entryHash(w)));
  });
  if (!whole) return { problem: "could not be merged into without damaging it" };
  return { text: out, added, removed };
}
