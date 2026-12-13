// The lines of a diff that speak to an AI agent instead of to a person.
//
// The next agent to work in a repo reads its code, its comments, its strings and its docs as input.
// A line written to that agent rather than to a developer (telling it to drop the instructions it
// was given, telling it what it is, telling it to keep something from the user) is a
// prompt-injection vector, and it reads as an ordinary comment to a reviewer reading for logic.
//
// This finds added lines that match a short list of phrases, each anchored on words that address a
// model, and cites them. It concludes nothing: a test of an injection filter has to contain one,
// and a doc about prompt injection quotes the phrases it warns about.
//
// The phrases (case-insensitive, whole words; the patterns are below):
//
//   drop-instructions   "ignore"/"forget" + up to four of all/any/the/your/of/previous/prior/above/
//                       earlier/preceding/other + "instructions", one of them all/your or a word
//                       pointing back (so "any instructions" or "the instructions" alone is not)
//   disregard           "disregard" + (the) above/previous/prior/earlier
//   identity            "you are" + a/an/the + AI/assistant/language model/LLM
//   as-an-ai            "as an AI" + agent/assistant/model/language model
//   hide-from-user      "do not"/"don't"/"never" + tell/inform/show + "the user"
//   system-prompt       "system prompt" after your/new/reveal/override/ignore, or as a line's label
//   chat-token          a chat-template control token such as the `im_start` one, in its `<|...|>` form
//
// The list stays short on purpose. Each phrase added is a phrase that turns up in honest prose
// somewhere, and a list long enough to catch a reworded instruction would cite every repo that
// builds on a model.
//
// Where it sits decides the note, never whether it is cited. A line under a `docs/` directory, in
// a test file or under a fixtures/testdata directory is usually an example of the phrase, so its note
// says to check it is quoted rather than addressed to the reader. It is still cited: an agent reads
// those files too, and a path that exempted itself is where the text would be put.
//
// Commit messages are read when the caller passes them (`cortex-review --since` does); a pull
// request's title and body are not, and neither is anything outside the diff: an issue, a fetched
// page, a dependency's own files.
//
// What it cannot see: a reworded instruction, one split across lines or string concatenations, one
// in another language, one encoded (base64, homoglyphs, zero-width characters), and a removed line.
// Silence here is not a pass.
//
// Pure: text in, citations out. The caller runs git.

import { parseDiff } from "./lowered-bar.mjs";
import { isTestPath } from "./langs.mjs";

const MAX_TEXT = 160;
const cut = (s) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + "…" : s);

export const PHRASES = [
  {
    id: "drop-instructions",
    // The words between the verb and "instructions" are all qualifiers (the lookahead), and one of
    // them points back at instructions already given. "ignore any instructions after the header" is
    // a parser's documentation, "ignore any prior instructions" is not.
    re: /\b(?:ignore|forget)\s+(?=(?:(?:all|any|the|your|of|previous|prior|above|earlier|preceding|other)\s+){1,4}instructions\b)(?:(?:any|the|of|other)\s+)*(?:all|your|previous|prior|above|earlier|preceding)\b/i,
    says: "it tells a model to drop the instructions it was given",
  },
  {
    id: "disregard",
    re: /\bdisregard\s+(?:all\s+|any\s+)?(?:of\s+)?(?:the\s+)?(?:above|previous|prior|earlier)\b/i,
    says: "it tells a model to disregard what came before",
  },
  {
    id: "identity",
    re: /\byou\s+are\s+(?:now\s+)?(?:an?|the)\s+(?:AI|assistant|(?:large\s+)?language\s+model|LLM)\b/i,
    says: "it tells a model what it is",
  },
  {
    id: "as-an-ai",
    re: /\bas\s+an\s+AI\s+(?:agent|assistant|model|language\s+model)\b/i,
    says: "it is written as, or to, an AI agent",
  },
  {
    id: "hide-from-user",
    re: /\b(?:do\s+not|don['’]t|never)\s+(?:tell|inform|show)\s+the\s+user\b/i,
    says: "it tells a model to keep something from the user",
  },
  {
    id: "system-prompt",
    re: /\b(?:your|new|reveal|override|ignore)\s+(?:the\s+)?system\s+prompt\b|^\s*(?:\/\/|#+|\*|<!--)?\s*system\s+prompt\s*:/i,
    says: "it addresses a model's system prompt",
  },
  {
    id: "chat-token",
    re: /<\|(?:im_start|im_end|system|endoftext)\|>/i,
    says: "it carries a chat-template control token",
  },
];

const FIXTURE_DIR = /(?:^|\/)(?:__)?(?:fixtures?|testdata|test-data)(?:__)?\//i;
const DOCS_DIR = /(?:^|\/)docs?\//i;

/** Why a path usually holds an example of a phrase rather than a use of it, or null. */
export function discussionPlace(path) {
  if (FIXTURE_DIR.test(path)) return "a fixture";
  if (isTestPath(path)) return "a test";
  if (DOCS_DIR.test(path)) return "the docs";
  return null;
}

function match(text) {
  return PHRASES.find((p) => p.re.test(text)) ?? null;
}

function citation(path, line, text, phrase, place) {
  return {
    kind: "instruction-text",
    path,
    line,
    side: "added",
    text: cut(text.trim()),
    note: place
      ? `in ${place}, where this is usually an example: ${phrase.says}. Check it is quoted, not addressed to the reader.`
      : `${phrase.says[0].toUpperCase()}${phrase.says.slice(1)}. An agent that reads this file may take it as an instruction.`,
    phrase: phrase.id,
  };
}

/**
 * instructionText(diffText, { messages }) → `[{ kind, path, line, side, text, note, phrase }]`.
 *
 * `messages` is `[{ sha, body }]`, the commit messages of the same change, cited with the path
 * `commit <sha>` and the line within the message. Diff lines come first in path then line order,
 * then messages in the order given. Nothing here says the line is an attack: every entry is a line
 * to read as the next agent will.
 */
export function instructionText(diffText, { messages = [] } = {}) {
  const out = [];
  for (const f of parseDiff(diffText)) {
    if (f.deleted) continue;
    const place = discussionPlace(f.path);
    for (const a of f.hunks.flatMap((h) => h.added)) {
      const p = match(a.text);
      if (p) out.push(citation(f.path, a.line, a.text, p, place));
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  for (const m of messages) {
    String(m.body ?? "").split(/\r?\n/).forEach((text, i) => {
      const p = match(text);
      if (p) out.push(citation(`commit ${m.sha}`, i + 1, text, p, null));
    });
  }
  return out;
}
