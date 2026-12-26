// The publish gate: every check a write must pass before it leaves this machine, in one call.
//
// Three checks, in this order, each refusing rather than sanitising:
//
//   1. a credential            core/scrub.js `assertWritable`    always
//   2. an employer name        core/denylist.js `assertNotDenied` on a profile that refuses employer
//                                                                 material (home), when a list exists
//   3. personal data           core/scrub.js `gatePersonal`      CORTEX_PII: warn | refuse | off; unset,
//                                                                 the profile's `pii` (refuse on work)
//
// Where the write then goes is a different question with its own gate: core/destinations.js
// `assertDestination`, which every push, pull, clone and tracker request asks before it starts.
//
// Two callers, and they are the two halves of "the gate" in CONTEXT.md: `append()` in memory.js,
// which every memory write goes through, and `assertPublishable` in mcp/lib/tools.js, which every
// publishing tool's declaration routes through. Each used to call `assertWritable` alone; a fourth
// check added to one of them and not the other is the drift this module exists to prevent.
//
// A write made of several values — a note and its project, tags or kind — passes `assertPublishedFields`,
// which gates each value on its own, so a refusal can name the one to change and its line in it.
//
// Returns `{ warnings }` — sentences for the caller to pass on to the person: a personal-data
// warning in `warn` mode, and a line for each denylist entry that could not be used.

import { assertWritable, gatePersonal, RefusedWriteError } from "./scrub.js";
import { assertNotDenied, denylistProblemNotes, loadDenylist } from "./denylist.js";

/**
 * Throws `RefusedWriteError` (a credential), `DeniedWriteError` (the employer denylist) or
 * `PersonalDataError` (CORTEX_PII=refuse) — all three are `RefusedWriteError`s — before anything is
 * written. `policy` is the profile's (`core/profile.js`), and is required: a missing policy is never
 * read as "refuses nothing".
 */
export function assertPublished(text, { policy, env = process.env, list } = {}) {
  assertWritable(text);
  const deny = assertNotDenied(text, { policy, env, list });
  // The policy sets the personal-data mode when CORTEX_PII is unset: work refuses, home and lab warn.
  const pii = gatePersonal(text, { env, policy });
  const warnings = denylistProblemNotes(deny.problems);
  if (pii.warning) warnings.push(pii.warning);
  return { warnings };
}

const SLUG = /^#?[\p{L}\p{N}]+(?:[-_]+[\p{L}\p{N}]+)+$/u;

/** Every piece of text in a value: a string, a number, a list, an object's keys and values. */
function textOf(value) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap(textOf);
  if (typeof value === "object") return Object.entries(value).flatMap(([k, v]) => [k, ...textOf(v)]);
  const s = String(value);
  // A project or a tag written as a slug, `example-corp`, is the name with its spaces out. The denylist
  // reads names as people write them, so it is shown both.
  return SLUG.test(s) ? [s, s.replace(/[-_]+/g, " ")] : [s];
}

/**
 * The gate over a write made of named values, `{ content, project, tags, … }`. Every one is checked,
 * whatever its name or its shape: a caller cannot forget to list a field, because nothing is listed.
 * A refusal carries `field`, and its message names the field unless it is the text itself.
 */
export function assertPublishedFields(fields, { policy, env = process.env, list } = {}) {
  const deny = list ?? (policy?.refuses === "employer" ? loadDenylist({ env }) : undefined);
  const warnings = new Set();
  for (const [field, value] of Object.entries(fields ?? {})) {
    try {
      for (const w of assertPublished(textOf(value).join("\n"), { policy, env, list: deny }).warnings) warnings.add(w);
    } catch (e) {
      if (e instanceof RefusedWriteError) {
        e.field = field;
        if (field !== "content") e.message = `${e.message.replace(/\.$/, "")}. It is in \`${field}\`.`;
      }
      throw e;
    }
  }
  return { warnings: [...warnings] };
}
