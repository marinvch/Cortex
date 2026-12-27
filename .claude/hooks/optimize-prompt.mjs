import { closeSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Score at or above which the optimizer fires. Tune here after reviewing .cortex/index/prompts/. */
export const THRESHOLD = 4;

/**
 * The word lists are exported so the test can hold skills/clarify-request/SKILL.md to them — the
 * skill restates them for agents without this hook, and a copy nobody checks drifts.
 *
 * Verbs match with an inflection (`merged`, `fixing`). The second half of the list came from real
 * misfires: "restore last session and give me what was done" scored as having no action at all.
 */
export const ACTION_VERB_LIST = [
  'add', 'create', 'update', 'delete', 'fix', 'remove', 'migrate', 'refactor', 'write', 'build',
  'review', 'audit', 'explain', 'document', 'test', 'rename', 'move', 'debug', 'optimi[sz]e',
  'install', 'scan', 'implement', 'generate', 'wire', 'split', 'merge', 'run',
  'restore', 'resume', 'continue', 'investigate', 'research', 'interview', 'check', 'verify',
  'compare', 'analy[sz]e', 'summari[sz]e', 'plan', 'ship', 'commit', 'push', 'deploy', 'clean',
  'finish', 'list', 'find', 'search', 'show', 'open',
];

export const DOMAIN_WORD_LIST = [
  'auth', 'db', 'database', 'api', 'ui', 'schema', 'tests?', 'hooks?', 'skills?', 'vault', 'graph',
  'mcp', 'git', 'ci', 'cli', 'docs?', 'readme', 'agents?', 'prompts?',
  'sessions?', 'prs?', 'branch(es)?', 'commits?', 'worktrees?', 'plugins?', 'rituals?', 'cortex',
  'memory', 'index', 'evals?', 'changelog', 'repos?', 'releases?',
];

const ACTION_VERBS = new RegExp(`\\b(${ACTION_VERB_LIST.join('|')})(s|es|d|ed|ing)?\\b`, 'i');
const DOMAIN_WORDS = new RegExp(`\\b(${DOMAIN_WORD_LIST.join('|')})\\b`, 'i');

/** Broad "you named something concrete" signal: path, filename, `backtick`, #123, URL. */
const COMPONENT_REF =
  /(`[^`]+`)|(\b[\w.-]+\/[\w./-]+)|(\b\w[\w-]+\.[A-Za-z][A-Za-z0-9]{0,4}\b)|(#\d+)|(https?:\/\/)/i;

/** A `/ritual` named mid-sentence. At the start of a prompt it already bypasses. */
const SLASH_RITUAL = /(^|\s)\/[a-z][\w-]*[a-z]\b/i;

/**
 * Hyphenated ritual names (`review-change`, `weekly-review`), read from the skills/ directory two
 * levels up. Single-word names — ship, daily, capture — are ordinary English and would ground any
 * sentence, so only the hyphenated ones count when written bare. No skills/ directory, no names.
 */
function hyphenatedRituals() {
  try {
    return readdirSync(new URL('../../skills/', import.meta.url), { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.includes('-'))
      .map((d) => d.name);
  } catch { return []; }
}
const RITUALS = hyphenatedRituals();
const RITUAL_NAME = RITUALS.length ? new RegExp(`\\b(${RITUALS.join('|')})\\b`, 'i') : null;

function namesComponent(p) {
  return COMPONENT_REF.test(p) || SLASH_RITUAL.test(p) || Boolean(RITUAL_NAME?.test(p));
}

/** Narrow "you named the exact file" signal — precise enough to skip the optimizer entirely. */
const FILE_LOCATOR = /(\b[\w.-]+\/[\w./-]+\.\w+\b)|(\b[\w.-]+\.\w+:\d+\b)/;

/**
 * Pronoun-anchored status check ("is it done", "did it work"). Asking the user to clarify one of
 * these improves nothing — it reports on work already in flight. Deliberately narrow: it requires a
 * pronoun subject, so "why is auth broken" and "is the auth flow broken" still reach scoring.
 */
const STATUS_QUESTION =
  /^(is|are|was|were|did|does|do|has|have)\s+(it|this|that|we|they|everything|all)\b/i;

const BYPASS_WORDS = /\b(just|quickly|only|typo|rename)\b/i;
const STEER_WORDS =
  /^(y|yes|no|ok|okay|sure|continue|go ahead|proceed|stop|undo|next|thanks|ty)\b/i;
// The same steers typed on a Bulgarian layout. `\b` is ASCII-only in JavaScript, so the end of the
// word is spelled out. "ок" fired at 5 of 5 as the answer to "merge it and I'll start".
const STEER_WORDS_BG =
  /^(ок|окей|да|не|добре|давай|продължи|продължавай|стоп|готово|благодаря|мерси)(?=$|[\s,.!?])/iu;

/**
 * A go-ahead with a tail — "go ahead do all of them", "ok merge it", "yes do both". It points at a
 * proposal already on the table, so asking what it means improves nothing. Capped at 8 words:
 * past that the tail is a new request and earns a score. A bare "continue" + task is deliberately
 * absent — "continue building the thing" is a task, not a go-ahead.
 *
 * yes / ok / sure followed by ANY action verb is a go-ahead: "yes write the spec" answers the
 * proposal it follows. The verb list is the scorer's own, so one list decides both questions.
 * `let's` may sit before the verb ("ok lets go by the recommendations").
 *
 * `yes` needs no verb at all: nobody opens a new task with it, so "yes, dream then the hook" and
 * "yes the second one" are answers. `ok` and `sure` keep the verb, because "okay so the graph is
 * broken" is a report of a problem and must still score.
 */
const GO_AHEAD_VERB = new RegExp(
  `^(yes|ok(ay)?|sure)[,\\s]+(please[,\\s]+)?(let'?s\\s+)?(${ACTION_VERB_LIST.join('|')}|do|go|proceed)(s|es|d|ed|ing)?\\b`,
  'i',
);
const YES_REPLY = /^yes\b/i;

/**
 * A word of approval in front of a go-ahead — "super do it", "great, go ahead". Alone it is a
 * reply; in front of anything else ("great work on the graph") the prompt still scores.
 */
const PRAISE = /^(super|great|perfect|nice|cool|awesome|excellent)\b[,.!\s]*/i;
const STEER_PHRASE =
  /^(go ahead|carry on|sounds good|agreed?|lgtm|yes[,\s]+please|do (it|all|them|that|this|both|everything|the rest))\b/i;

/**
 * A report that work landed — "merged", "16 merged", "#541 is merged", "all done". It tells the
 * agent to carry on with what it was waiting for. Capped at 4 words, so "merged the wrong thing
 * into the flow" still scores.
 */
const LANDED_REPORT =
  /^(all\s+|both\s+|it\s+|(pr\s*)?#?\d+([,\s]+(and\s+)?#?\d+)*\s+)?((it'?s|is|are|was|were|got)\s+)?(merged|landed|closed|approved|deployed|done)\b/i;

/**
 * "what is next", "ok so what is left". It asks the agent to choose, so there is nothing in it to
 * sharpen. The question has to end there: "what is next to the cache" is about the code.
 */
const WHAT_NEXT =
  /^((ok(ay)?|so|and|now|then)[,\s]+)*what('?s|\s+is|\s+are)?\s+(next|left|remaining|remains|now)(\s+(to do|then|here))?[?.!\s]*$/i;

/**
 * The mid-flow replies above, typed in Bulgarian. Each comes from a real misfire. A task in Cyrillic
 * ("оправи го") is none of these and still scores. `\b` does not see Cyrillic, so word ends are
 * spelled out.
 */
const BG_END = '(?=$|[\\s,.!?])';
const BG_GO_AHEAD = new RegExp(`^(ок|окей|добре|супер|да)[,\\s]+(продължи|продължавай|давай|оправи|направи|слей|пусни|почвай|всичко)${BG_END}`, 'iu');
const BG_STATUS = new RegExp(`(^|\\s)ли${BG_END}`, 'iu');
const BG_WHAT_NEXT = new RegExp(`^((ок|окей|добре|и|сега)[,\\s]+)*какво\\s+(следва|остава|още)${BG_END}`, 'iu');
const BG_BYPASS = new RegExp(`(^|\\s)(само|просто|бързо)${BG_END}`, 'iu');

export function wordCount(s) {
  return String(s ?? '').trim().split(/\s+/).filter(Boolean).length;
}

export function shouldBypass(prompt, env = process.env) {
  const p = String(prompt ?? '').trim();
  if (!p) return true;
  if (env.CORTEX_NO_OPTIMIZE === '1') return true;
  if (p.startsWith('/')) return true;                     // an explicit ritual is already named
  if (p.length > 2000) return true;                        // whitespace-poor paste (base64/minified) — word count won't catch it
  if (wordCount(p) > 60) return true;                       // already detailed
  if ((STEER_WORDS.test(p) || STEER_WORDS_BG.test(p)) && wordCount(p) <= 2) return true; // "yes", "continue", "ок" — SHORT mid-flow steering only
  if ((STEER_PHRASE.test(p) || GO_AHEAD_VERB.test(p)) && wordCount(p) <= 8) return true; // "go ahead do all of them", "yes write the spec" — a go-ahead, not a new ask
  if (PRAISE.test(p)) {                                     // "super do it" — approval, then a go-ahead
    const rest = p.replace(PRAISE, '');
    if (!rest || (STEER_PHRASE.test(rest) && wordCount(rest) <= 8)) return true;
  }
  if (YES_REPLY.test(p) && wordCount(p) <= 8) return true;  // "yes, dream then the hook" — an answer, whatever follows
  if (STATUS_QUESTION.test(p) && wordCount(p) <= 8) return true; // "is it done" — a status check, not a work request
  if (LANDED_REPORT.test(p) && wordCount(p) <= 4) return true; // "16 merged" — a report the agent was waiting for
  if (WHAT_NEXT.test(p)) return true;                       // "ok so what is next" — asks the agent to choose
  if (BYPASS_WORDS.test(p)) return true;                    // user signalled "small, don't ceremony this"
  if (FILE_LOCATOR.test(p)) return true;                    // exact target named
  if (BG_GO_AHEAD.test(p) && wordCount(p) <= 8) return true; // "ок продължи", "да всичко да се оправи"
  if (BG_STATUS.test(p) && wordCount(p) <= 8) return true;  // "всичко готово ли е"
  if (BG_WHAT_NEXT.test(p) && wordCount(p) <= 6) return true; // "ок какво следва"
  if (BG_BYPASS.test(p)) return true;                       // "не само едно", the same signal as `only`
  return false;
}

export function scoreVagueness(prompt) {
  const p = String(prompt ?? '');
  let score = 0;
  if (wordCount(p) < 10) score += 2;
  if (!ACTION_VERBS.test(p)) score += 1;
  if (!namesComponent(p)) score += 1;
  if (!DOMAIN_WORDS.test(p)) score += 1;
  return score;
}

export function buildDirective(score) {
  return [
    `Prompt vagueness score ${score}/5.`,
    'Before acting, run /clarify-request (skills/clarify-request/SKILL.md):',
    "ask at most 2 questions grounded in this repo's real file and folder names,",
    'synthesize one precise prompt as [ACTION] [COMPONENT] [in DOMAIN] [with CONSTRAINTS] -> [RITUAL],',
    'show it and wait for a one-word confirmation,',
    'save it as the ritual says (.cortex/index/prompts/, only where git ignores it), then hand off to the named ritual.',
  ].join(' ');
}

/**
 * Whether Claude has already answered in this session. After that a short prompt is a reply, and what
 * it refers to is in the conversation, where this hook cannot see it. Phrase lists never caught up
 * with that: replayed over two months of real prompts, nearly half of the Bulgarian ones fired and
 * almost all of them were replies.
 *
 * Reads in chunks and stops at the first answer. Context written ahead of it can pass 600 KB, so a
 * fixed-size read of the head would miss it. A quoted copy of the marker inside a message has its
 * quotes escaped and does not match. No readable transcript counts as no answer, so the prompt scores.
 */
export function hasAnswered(transcriptPath) {
  if (!transcriptPath) return false;
  const marker = '"type":"assistant"';
  let fd;
  try {
    fd = openSync(transcriptPath, 'r');
    const chunk = Buffer.alloc(256 * 1024);
    let tail = '';
    for (let n = readSync(fd, chunk); n > 0; n = readSync(fd, chunk)) {
      const text = tail + chunk.toString('latin1', 0, n);
      if (text.includes(marker)) return true;
      tail = text.slice(-marker.length);
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function evaluate(prompt, env = process.env, transcriptPath = undefined) {
  if (shouldBypass(prompt, env)) return null;
  const score = scoreVagueness(prompt);
  if (score < THRESHOLD) return null;
  if (hasAnswered(transcriptPath)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: buildDirective(score),
    },
  };
}

function main() {
  try {
    let payload = {};
    try { payload = JSON.parse(readFileSync(0, 'utf-8')); } catch { /* no/invalid stdin */ }
    const result = evaluate(payload?.prompt, process.env, payload?.transcript_path);
    if (result) process.stdout.write(JSON.stringify(result));
  } catch { /* never disrupt the session */ }
  process.exit(0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
