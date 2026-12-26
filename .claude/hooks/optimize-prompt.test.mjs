import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  wordCount, shouldBypass, scoreVagueness, buildDirective, evaluate, hasAnswered, THRESHOLD,
  ACTION_VERB_LIST, DOMAIN_WORD_LIST,
} from './optimize-prompt.mjs';

const HOOK_PATH = join(dirname(fileURLToPath(import.meta.url)), 'optimize-prompt.mjs');

function runHook(stdinInput) {
  return spawnSync(process.execPath, [HOOK_PATH], { input: stdinInput, encoding: 'utf-8' });
}

test('wordCount ignores surrounding and repeated whitespace', () => {
  assert.equal(wordCount('  add   the booking stuff '), 4);
  assert.equal(wordCount(''), 0);
});

test('scoreVagueness scores a vague prompt at or above threshold', () => {
  assert.equal(scoreVagueness('add the booking stuff'), 4); // short +2, no component +1, no domain +1
  assert.equal(scoreVagueness('fix it'), 4);
  assert.equal(scoreVagueness('make it faster'), 5);        // + no action verb
});

test('scoreVagueness scores a grounded prompt below threshold', () => {
  const precise = 'refactor the recall handler in mcp/server.js so the database query is cached';
  assert.ok(scoreVagueness(precise) < THRESHOLD);
});

test('scoreVagueness credits a bare filename with a non-whitelisted extension', () => {
  assert.equal(scoreVagueness('fix the bug in app.py'), 3); // was 4 before this fix
  assert.equal(
    scoreVagueness('refactor the auth handler in server.py so tokens are cached'),
    0,
  );
});

test('scoreVagueness narrowing guards hold: e.g. is not a component reference', () => {
  // e.g. must NOT count as a component reference (stem "e" is only 1 char, guard holds);
  // score matches the plain 'make it faster' case (5): short +2, no action verb +1,
  // no component ref +1, no domain word +1.
  assert.equal(scoreVagueness('make it faster e.g. right now'), 5);
});

test('shouldBypass skips slash commands, steers and explicit opt-outs', () => {
  assert.equal(shouldBypass('/quick-note buy milk', {}), true);
  assert.equal(shouldBypass('yes', {}), true);
  assert.equal(shouldBypass('go ahead', {}), true);
  assert.equal(shouldBypass('just rename this', {}), true);
  assert.equal(shouldBypass('fix the null check in tools/cortex.sh:42', {}), true);
  assert.equal(shouldBypass(`${'word '.repeat(61)}`, {}), true);
  assert.equal(shouldBypass('', {}), true);
  assert.equal(shouldBypass('add the booking stuff', { CORTEX_NO_OPTIMIZE: '1' }), true);
});

test('shouldBypass lets a genuinely vague prompt through to scoring', () => {
  assert.equal(shouldBypass('add the booking stuff', {}), false);
});

test('shouldBypass: short steers (<=2 words) still bypass', () => {
  for (const p of ['yes', 'ok', 'no', 'sure', 'continue', 'thanks', 'next', 'undo', 'proceed', 'stop', 'go ahead']) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
});

test('shouldBypass: the same short steers in Cyrillic bypass; a Cyrillic task does not', () => {
  // "ок" fired 5/5 on 2026-10-04. The Latin list never matched it, and \b does not see Cyrillic.
  for (const p of ['ок', 'Ок', 'да', 'добре', 'давай', 'продължи', 'ок, давай', 'благодаря']) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
  for (const p of ['оправи го', 'окото на графа е счупено', 'да оправим цялата графика сега моля']) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

test('shouldBypass: short status questions bypass — clarifying them improves nothing', () => {
  for (const p of [
    'is it done',
    'did it work',
    'are we done',
    'does it work now',
    'has it finished yet',
    'was that everything',
  ]) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
});

test('shouldBypass: real questions and long sentences still reach scoring', () => {
  for (const p of [
    'why is auth broken',                                   // not a status check — a real ask
    'is the auth flow broken',                              // "is the" is not pronoun-anchored
    'is that the reason the whole graph broke last week',    // over the word guard
  ]) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

test('shouldBypass: steer words embedded in a longer prompt no longer bypass', () => {
  for (const p of [
    'stop the crash',
    'no tests are passing anywhere',
    'continue building the thing',
    'okay so the graph is broken',
  ]) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" NOT to bypass`);
  }
});

test('shouldBypass: a 200KB whitespace-poor paste bypasses quickly via the length guard', () => {
  const big = 'x'.repeat(200 * 1024); // 200 KB, single long "word" — old word-count guard misses this
  const start = process.hrtime.bigint();
  const result = shouldBypass(big, {});
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  assert.equal(result, true);
  assert.ok(elapsedMs < 200, `shouldBypass took ${elapsedMs}ms — length guard should short-circuit before FILE_LOCATOR`);
  assert.equal(evaluate(big, {}), null);
});

test('buildDirective names the skill and reports the score', () => {
  const d = buildDirective(4);
  // The ritual owns where a raw prompt may be kept; the hook must not send it to a path git would commit.
  assert.match(d, /\.cortex\/index\/prompts\/, only where git ignores it/);
  assert.doesNotMatch(d, /docs\/prompts/);
  assert.match(d, /4\/5/);
  assert.match(d, /skills\/clarify-request\/SKILL\.md/);
});

test('evaluate returns the hook payload only for vague, non-bypassed prompts', () => {
  const hit = evaluate('add the booking stuff', {});
  assert.equal(hit.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(hit.hookSpecificOutput.additionalContext, /Prompt vagueness score/);

  assert.equal(evaluate('/quick-note buy milk', {}), null);
  assert.equal(evaluate('refactor the recall handler in mcp/server.js so queries are cached', {}), null);
  assert.equal(evaluate(undefined, {}), null);
});

test('evaluate returns null via the below-threshold scoring path, not just bypass', () => {
  const prompt = 'update the readme.md documentation for skills';
  // Proves this prompt reaches scoring (does not short-circuit via shouldBypass).
  assert.equal(shouldBypass(prompt, {}), false);
  // And that scoring itself lands below THRESHOLD, returning null on that path.
  assert.equal(evaluate(prompt, {}), null);
});

test('THRESHOLD is 4: a bare non-whitelisted filename (score 3) no longer fires', () => {
  assert.equal(THRESHOLD, 4);
  assert.equal(scoreVagueness('fix the bug in app.py'), 3);
  assert.equal(evaluate('fix the bug in app.py', {}), null);
});

test('evaluate still fires at THRESHOLD 4 for the genuinely vague prompts', () => {
  assert.equal(scoreVagueness('add the booking stuff'), 4);
  assert.ok(evaluate('add the booking stuff', {}));
  assert.equal(scoreVagueness('fix it'), 4);
  assert.ok(evaluate('fix it', {}));
  assert.equal(scoreVagueness('make it faster'), 5);
  assert.ok(evaluate('make it faster', {}));
});

test('main via spawnSync: malformed stdin fails open — exit 0, empty stdout', () => {
  const r = runHook('not json');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('main via spawnSync: empty stdin fails open — exit 0, empty stdout', () => {
  const r = runHook('');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('main via spawnSync: a vague prompt payload emits the UserPromptSubmit JSON on stdout', () => {
  const r = runHook(JSON.stringify({ prompt: 'add the booking stuff' }));
  assert.equal(r.status, 0);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
});

// Real prompts from one working session. The first two fired at 5/5 on clear requests; the last
// two never fired and must stay that way. The vague pair below must keep firing, so no change
// here can pass by switching the gate off.
const CLEAR = [
  'restore last session and give me what was done',      // fired 5/5: restore, session unknown
  'go ahead do all of them',                             // fired 5/5: steer only matched ≤2 words
  'can you investigate official antropic weebsite for documentation how claude code should be ' +
    'done and imbade in the core of cortex best practises. Can you interview me what can should be done',
  'i merged the open pr so we can now continue the left overs that was not finished yestoday',
  'yes write the spec',                                  // fired 4/5 after #426: only do/go/merge/… followed yes
];

test('regression: clear requests from a real session do not fire', () => {
  for (const p of CLEAR) assert.equal(evaluate(p, {}), null, `expected no directive for "${p.slice(0, 40)}…"`);
});

test('regression: genuinely vague prompts still fire', () => {
  for (const p of ['make it better', 'fix stuff', 'add the booking stuff', 'make it faster']) {
    assert.ok(evaluate(p, {}), `expected "${p}" to fire`);
  }
});

test('a go-ahead with a short tail bypasses; a long tail or a bare "continue" + task does not', () => {
  for (const p of [
    'go ahead do all of them', 'ok merge it', 'yes do both', 'do it', 'lgtm ship it',
    // A go-ahead word followed by ANY action verb, not a hand-picked few.
    'yes write the spec', 'ok update the readme', 'yes open the pr', 'sure, fix it',
  ]) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
  for (const p of [
    'go ahead and rebuild the whole booking flow around a new state machine please',
    'continue building the thing',
  ]) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

// Four replies from one session, 2026-10-04. Each answered a question the agent had just asked, and
// each fired at 4 or 5 of 5.
const REPLIES = [
  'ok lets go by recomdendations',   // fired 5/5: `lets` sat between ok and the verb
  '16 merged',                       // fired 4/5: a bare number is not a component reference
  'ok so what is next',              // fired 5/5: asks the agent to pick, and has nothing to sharpen
  'yes, dream then the hook',        // fired 4/5: `dream` is a ritual, not a verb on the list
];

test('regression: replies to a question the agent asked do not fire', () => {
  for (const p of REPLIES) assert.equal(evaluate(p, {}), null, `expected no directive for "${p}"`);
});

test('a report that work landed bypasses; the same words opening a task do not', () => {
  for (const p of [
    'merged', 'done', '16 merged', '#541 is merged', 'pr 540 merged', '539 and 540 merged', 'all done',
    '542 its merged', "542 it's merged", 'its merged', 'it is merged',   // "542 its merged" fired 4/5 after #542
  ]) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
  for (const p of ['merged the wrong thing into the flow', 'done is better than perfect so make it faster']) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

test('a "what is next" question bypasses; a "what is" question about the code does not', () => {
  for (const p of ['what is next', "what's next", 'ok so what is next', 'so what is left', 'and what now', 'what remains']) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
  for (const p of ['what is the graph', 'what is next to the thing that broke the whole flow yesterday']) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

test('a word of approval before a go-ahead bypasses; before a task it does not', () => {
  // "super do it" fired 5/5 on 2026-10-04, as the answer to a ten-question design round.
  for (const p of ['super do it', 'super', 'great, go ahead', 'perfect do all of them', 'nice!']) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
  for (const p of ['great work on the graph', 'super slow, make it faster', 'nice to have a faster thing']) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

test('"yes" opens a reply whatever follows it; "ok" and "sure" still need a verb', () => {
  for (const p of ['yes, dream then the hook', 'yes the second one', 'ok lets go by recomdendations', "ok let's do the first"]) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
  for (const p of [
    'okay so the graph is broken',
    'yes and also the whole booking flow needs a new state machine around it',
  ]) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

test('verbs match inflected; a ritual named mid-sentence counts as a component', () => {
  assert.equal(scoreVagueness('merged it'), scoreVagueness('merge it'));
  assert.ok(scoreVagueness('run /merge-work on this') < scoreVagueness('run the thing on this'));
  assert.ok(scoreVagueness('use review-change here') < scoreVagueness('use the review here'));
});

test('skills/clarify-request/SKILL.md lists every word the hook scores on', () => {
  const skill = readFileSync(join(dirname(HOOK_PATH), '..', '..', 'skills', 'clarify-request', 'SKILL.md'), 'utf-8');
  // Compare base words: `tests?`, `branch(es)?` and `optimi[sz]e` are regex, the skill is prose.
  for (const w of [...ACTION_VERB_LIST, ...DOMAIN_WORD_LIST]) {
    const base = w.replace(/\(.*?\)\?|\[.*?\]\w*|\?$/g, '').replace(/s$/, (m) => (w.endsWith('s?') ? '' : m));
    assert.match(skill, new RegExp(`\\b${base}`, 'i'), `SKILL.md is missing "${base}" — the hook and the skill have drifted`);
  }
});

test('main via spawnSync: a precise prompt payload emits nothing', () => {
  const r = runHook(JSON.stringify({
    prompt: 'refactor the recall handler in mcp/server.js so the database query is cached',
  }));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('shouldBypass: the mid-flow replies that misfired in Bulgarian bypass', () => {
  for (const p of [
    'супер всичко готово ли е или има още',
    'ок какво следва',
    'да всичко да се оправи',
    'това е и за няколко репота не само едно',
    'ок оправи го',
  ]) {
    assert.equal(shouldBypass(p, {}), true, `expected "${p}" to bypass`);
  }
});

test('shouldBypass: a Bulgarian report of a problem still scores', () => {
  for (const p of ['ок графата е счупена', 'какво е това нещо', 'окото на графа е счупено']) {
    assert.equal(shouldBypass(p, {}), false, `expected "${p}" to reach scoring`);
  }
});

const USER_LINE = JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' } });
const ANSWER_LINE = JSON.stringify({ parentUuid: 'x', message: { role: 'assistant' }, type: 'assistant' });

function withTranscript(text, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-gate-'));
  try {
    const file = join(dir, 'session.jsonl');
    writeFileSync(file, text);
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('evaluate: once Claude has answered, a short prompt is a reply and does not fire', () => {
  withTranscript(`${USER_LINE}\n${ANSWER_LINE}\n`, (file) => {
    for (const p of ['слей го', 'виж докъде стигна копирането', 'пробвай пак ssh', 'fix it']) {
      assert.ok(evaluate(p, {}), `"${p}" should fire as an opening prompt`);
      assert.equal(evaluate(p, {}, file), null, `"${p}" should not fire as a reply`);
    }
  });
});

test('evaluate: the first prompt still fires, and so does one with no readable transcript', () => {
  withTranscript(`${USER_LINE}\n`, (file) => assert.ok(evaluate('fix it', {}, file)));
  withTranscript('', (file) => assert.ok(evaluate('fix it', {}, file)));
  assert.ok(evaluate('fix it', {}, join(tmpdir(), 'no-such-dir', 'none.jsonl')));
});

test('hasAnswered: a prompt that quotes a transcript is not an answer', () => {
  const quoted = JSON.stringify({ type: 'user', message: { role: 'user', content: ANSWER_LINE } });
  withTranscript(`${quoted}\n`, (file) => assert.equal(hasAnswered(file), false));
});

test('hasAnswered: finds an answer past the first chunk, and one split across two', () => {
  const at = ANSWER_LINE.indexOf('"type":"assistant"');
  for (const before of [700_000, 256 * 1024 - at - 5]) {
    withTranscript(`${'x'.repeat(before - 1)}\n${ANSWER_LINE}\n`, (file) => assert.equal(hasAnswered(file), true));
  }
});

test('main via spawnSync: the transcript named in the payload decides', () => {
  withTranscript(`${USER_LINE}\n${ANSWER_LINE}\n`, (file) => {
    const r = runHook(JSON.stringify({ prompt: 'fix it', transcript_path: file }));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });
});
