// The single gate on everything written into .cortex/memory/.
//
// Cortex's memory is COMMITTED so that several developers and their agents share one context.
// That inverts the old vault rule: instead of "personal content stays gitignored", the rule here
// is "nothing personal or secret may enter memory at all", because memory ships with the code.
// One write path, one gate — the same shape as the traversal guard in paths.js.

export class RefusedWriteError extends Error {
  constructor(findings) {
    const kinds = [...new Set(findings.map((f) => f.kind))].join(", ");
    super(`refusing to write memory: contains ${kinds}`);
    this.name = "RefusedWriteError";
    this.code = "refused_write";
    this.findings = findings;
  }
}

// --- judging a value -------------------------------------------------------------------------------
//
// A provider's token is recognised by its own shape. Everything else is recognised by the NAME it is
// assigned to, and there the value decides: `password = getPassword()` and `token: string` are code,
// `your-key-here` is a placeholder, and `DB_PASSWORD=...` in an env file is the leak. So a rule that
// reads an assignment captures the value and asks one of the functions below about the value ALONE.
// Judging the whole match is what let a `${HOST}` in a connection string excuse the real password
// beside it.

/**
 * A matched value that is a PLACEHOLDER or a REFERENCE is not a credential — it is a name standing
 * in for one. Skipping these is not a loosening of the gate: there is no secret in `${DB_PASSWORD}`
 * to protect.
 *
 * Every example below came from a real, well-maintained repository, and each one was reported as a
 * CRITICAL finding. Because severity is control flow (ADR 0006), that made a false alarm the first
 * question Cortex asked a new user:
 *
 *   a Maven antrun attribute whose value is a $version$ placeholder
 *   a commented-out Rack example whose value is the word CHANGEME padded to length
 *   a constant whose NAME ends in _TOKEN_IDENTIFIER, holding the name of a token rather than one
 *   a Python format template of the shape scheme://{}:{}@{}
 *
 * Written as prose rather than as literal examples on purpose: the literals set this scanner off
 * against its own source file, which is how the exemption marker gets reached for by reflex. A file
 * that must not hold credentials should not need an exemption to describe them.
 *
 * A tool that cries wolf on four of six respected repositories teaches people to skip the section,
 * and then it fails on the one that matters.
 *
 * Each of these is anchored at both ends: the value IS a placeholder. One that only begins like a
 * placeholder is judged by what follows, in `isPlaceholder`.
 */
const REFERENCE = [
  /^\$[\w.-]+\$$/, // $next-version$ — Maven antrun, IDE templates
  /^<[^>]*>$/, // <your-key-here>
  /^%[sdv]$/, // printf
  /^\$[A-Z][A-Z0-9_]*$/, // "$GH_TOKEN" — a shell variable, quoted
  /^%[A-Z][A-Z0-9_]*%$/, // %GH_TOKEN% — the same in a batch file
  /^(?:process\.env\b|import\.meta\.env\b|os\.environ|System\.getenv|ENV\[)/, // a read of the real value
  /(?:\.{3,}|\u2026)$/, // "sk-ant-..." — cut short for the reader
  /['"]\s*\+|\+\s*['"]/, // "://" + user + ":" + pass + "@" — code building a value
];

// ${VAR}, {{var}}, {} — template holes. What is left once they are gone decides.
const TEMPLATE = /\$\{\{[^}]*\}\}|\$\{[^}]*\}|\{\{[^}]*\}\}|\{\}/g;

const PLACEHOLDER_WORD =
  /^(?:change[-_ ]?me|x{3,}|y{3,}|placeholder|example|dummy|redacted|todo|none|null|undefined|testing|test|fake|sample|replace[-_ ]?(?:me|with|this)|insert[-_ ]|enter[-_ ]|your[-_ ]|my[-_]secret$|my[-_]api[-_](?:key|token)$|\*+|\.{3,})/i;

// `KEY=my_api_key` unquoted is a hint to the reader. Quoted, `"my-jwt-secret"` is what code really signs with.
// An API key is issued and never chosen, so `"my_api_key"` is a hint in quotes too.
const MY_WORD = /^my[-_](?:[a-z]+[-_])?(?:secret|key|token|password)$/i;

// `abc123` and `1234567890` are what people type to stand for a random value.
const FILLER = /xyz123(?:abc)?|abc123(?:xyz|def(?:456)?)?|123abc|abcdef(?:gh)?|0?123456(?:789?0?)?/gi;

// Names that carry a digit and mean nothing secret, so `base64Token` is not read as random. The short
// ones count only where a word ends, or `S3cret` would lose the part that gives it away.
const TECH_NAME =
  /oauth2|base(?:16|32|58|64)|sha\d+|md5|utf(?:8|16)|x509|pkcs\d+|(?:aes|rsa|hs|rs|es|ps)\d{3,4}|ed25519|k8s|i18n|l10n|e2e|u?int\d+|float\d+|bytes\d+|log4j|http2|ipv[46]|x(?:64|86)|(?:arm|amd|win)(?:32|64)|b2[bc]|web3|(?<![A-Za-z0-9])(?:s3|ec2|v\d+)(?![a-z0-9])/gi;

// A letter with a case, in any script: Cyrillic and Greek passwords are read as Latin ones are. A script
// without case is left out, because a label in one runs on without spaces and may hold a digit.
const hasLetter = (v) => /[\p{Lu}\p{Ll}]/u.test(v);
const hasDigit = (v) => /\d/.test(v);

/** Letters and digits, once the names above and the filler are out of it. */
function mixed(value) {
  const v = value.replace(TECH_NAME, "-").replace(FILLER, "-");
  return hasLetter(v) && hasDigit(v);
}

/** Letters and digits woven together, a letter, a digit and a symbol, or random-looking case. */
function looksRandom(value) {
  const v = value.replace(TECH_NAME, "-").replace(FILLER, "-");
  if (/[\p{Lu}\p{Ll}]\d+[\p{Lu}\p{Ll}]|\d[\p{Lu}\p{Ll}]+\d/u.test(v)) return true;
  if (hasLetter(v) && hasDigit(v) && /[!@#$%^&*+=?~|]/.test(v)) return true;
  return /(?:[a-z]{1,2}[A-Z]{1,2}){4,}/.test(v);
}

/**
 * A value that only names environment variables, such as a constant telling the user which ones to
 * set, is a list of names and not a credential. It was the one false alarm in Cortex's own product
 * code: the tracker modules each export the names their credentials are read from. Every word must
 * be an upper-case identifier with an underscore and one all-letter part, or a joining word, and at
 * least one must be an identifier. That is narrow on purpose: a random upper-case value has no
 * underscore, or no part without a digit, and any lower-case letter outside a joining word, which
 * every mixed-case key has, fails the rule.
 */
const ENV_NAME = /^(?=[A-Z0-9_]*(?:^|_)[A-Z]{2,}(?:_|$))[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const JOINING_WORDS = new Set(["or", "and", "then"]);

function namesVariables(value) {
  const words = value.split(/[\s(),]+/).filter(Boolean);
  return words.some((w) => ENV_NAME.test(w)) && words.every((w) => ENV_NAME.test(w) || JOINING_WORDS.has(w));
}

/**
 * Is this value a placeholder standing in for a credential?
 *
 * Beginning like one is not enough. The rule used to test the start of the value alone, so a real
 * password beginning with `test` or `none` was waved through, and so was any value with a `${VAR}`
 * somewhere in it. What follows the word, or is left around the template, must not look random.
 */
function isPlaceholder(value) {
  if (REFERENCE.some((re) => re.test(value))) return true;
  const rest = value.replace(TEMPLATE, "");
  if (rest !== value) return namesAPlace(rest) || !looksRandom(rest);
  const m = PLACEHOLDER_WORD.exec(value);
  return m !== null && !looksRandom(value.slice(m[0].length));
}

/** An address, a path, a version, a date: a value with digits in it that is plainly something else. */
function namesAPlace(v) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) || /^(?:~|\.{0,2})[\\/]/.test(v) || /^[A-Za-z]:[\\/]/.test(v)) return true;
  if (/^(?:arn|op|vault|ssm|env|file|urn):/i.test(v)) return true;
  if (/^[v^~<>=]*\d+(?:\.\d+)+/.test(v) || /^\d{4}-\d\d(?:-|$)/.test(v)) return true;
  if (/^[\w.-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}$/i.test(v)) return true;
  // A slash is a path, unless the value is long and mixed enough to be base64.
  if (!v.includes("/") || /[!@#$%^&*+=]/.test(v)) return false;
  return !(v.length >= 30 && /[a-z]/.test(v) && /[A-Z]/.test(v) && hasDigit(v) && !/\.\w{1,5}$/.test(v));
}

// `getPassword(`, `tokens[`, `Vec<`, `response.data.token`, `Auth::token`: an expression.
const CALL = /^[\w$.!?:>-]*[\w$][([{<]/;
const MEMBER = /^[A-Za-z_$][\w$]*(?:(?:\?\.|\.|::|->)[A-Za-z_$][\w$]*)+[!?]?$/;
// `$token`, `@param`, `!vault`, `*alias`: a reference in a shell, a template or YAML.
const SIGIL = /^[$%@!*&]+[A-Za-z_][\w.:-]*$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * Is an UNQUOTED value a literal credential? It could as well be an expression, so the bar is higher
 * the more the line looks like code.
 *
 * @param {string} value
 * @param {{ line: "env"|"config"|"inline", password: boolean }} at
 *   `env`     `NAME=value` in capitals with no spaces: the value is literally what is written
 *   `config`  `name: value` alone on its line: YAML, ini, properties, or a line of code
 *   `inline`  anywhere else, prose included
 */
function literalSecret(value, { line, password }) {
  if (value.length < 8 || isPlaceholder(value) || MY_WORD.test(value) || namesVariables(value) || namesAPlace(value)) return false;
  if (CALL.test(value)) return false;
  const random = looksRandom(value);
  if (line !== "env" && MEMBER.test(value)) return false;
  if (SIGIL.test(value) && !random) return false;
  if (/^\d+$/.test(value)) return password && line !== "inline";
  if (random) return true;
  if (line === "inline") return false;
  if (line === "env") return mixed(value) || /^[A-Za-z]{12,}$/.test(value);
  if (IDENTIFIER.test(value)) return password && /\d{3,}$/.test(value);
  return mixed(value);
}

/** Is the quoted value of a quoted key — JSON, a Python dict — a literal credential and not a label? */
function literalString(value) {
  if (/\s/.test(value)) return false; // "Forgot your password?", in any language
  if (/[^\x21-\x7e]/.test(value)) return looksRandom(value); // a one-word label, unless digits run through it
  if (value.length < 8 || isPlaceholder(value) || namesVariables(value) || namesAPlace(value) || MEMBER.test(value)) return false;
  return mixed(value) || /[!@#$%^&*+=?~|]/.test(value) || /^[a-z]{14,}$/.test(value);
}

/** The base64 of `user:password`, which is what an `Authorization: Basic` header carries. */
function basicCredential(value) {
  const text = Buffer.from(value, "base64").toString("latin1");
  const colon = text.indexOf(":");
  return colon >= 0 && /^[\x20-\x7e]+$/.test(text) && !isPlaceholder(text.slice(colon + 1));
}

// --- the rules -------------------------------------------------------------------------------------

// The name a credential is assigned to. It must END the identifier, give or take a suffix that still
// means the value itself: `secret_key_base` is a secret, `token_url` and `passwordFile` are not.
const KEY_NAME =
  "(?:pass(?:word|wd|phrase)|pwd|[_-]pass|secret|token|credentials?|(?:api|access|private|secret|encryption|signing|auth|account|master)[_-]?key)" +
  "(?:[_-]?(?:key|value|base|prod(?:uction)?|dev|staging|live|old|new|\\d+))*";
const PASSWORD_NAME = /pass(?:word|wd|phrase)?|pwd/i;
const ASSIGN = "(?::=|=>|[:=](?![=>]))";
// Memory is Markdown, and `**Password:** …` or `__token__: …` is how a note labels a value.
const EMPHASIS = "[*_]{0,3}";
// An opening quote, escaped or not, the value, and the same quote again.
const QUOTED = (open) => `(?<${open}>\\\\*["'\`])(?<value>(?:(?!\\k<${open}>)(?:\\\\.|[^\\n\\\\])){8,}?)\\k<${open}>`;

// Ordered most-specific first so a match reports the useful name rather than a generic one: a match
// that overlaps an earlier one is the same secret, and is not reported twice.
//
// `value`    a rule with a `value` group is judged on that group by `is`, never on the whole match.
const RULES = [
  { kind: "private key", re: /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----/g },
  { kind: "AWS access key id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { kind: "GitLab token", re: /\bgl(?:pat|oas|dt|rt|cbt|ptt|ft|imt|agent|soat|ffct)-[A-Za-z0-9_.-]{20,}/g },
  { kind: "npm token", re: /\bnpm_[A-Za-z0-9]{36,}\b/g },
  { kind: "PyPI token", re: /\bpypi-[A-Za-z0-9_-]{50,}/g },
  { kind: "Slack token", re: /\b(?:xox[abceoprs](?:\.xox[bp])?|xapp)-[A-Za-z0-9-]{10,}\b/g },
  { kind: "Slack webhook", re: /\bhooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9]{6,}\/[A-Za-z0-9/]{12,}/g },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "Google OAuth secret", re: /\b(?:GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,})/g },
  { kind: "Stripe key", re: /\b(?:[sr]k_(?:live|test)|whsec)_[0-9A-Za-z+/]{16,}/g },
  { kind: "SendGrid key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g },
  { kind: "Hugging Face token", re: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { kind: "DigitalOcean token", re: /\bdo[opr]_v1_[a-f0-9]{40,}\b/g },
  { kind: "Shopify token", re: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32,}\b/g },
  { kind: "Docker token", re: /\bdckr_(?:pat|oat)_[A-Za-z0-9_-]{20,}/g },
  { kind: "Atlassian token", re: /\bATATT3[A-Za-z0-9_=-]{40,}/g },
  { kind: "Vault token", re: /\bhv[sb]\.[A-Za-z0-9_-]{24,}/g },
  { kind: "age key", re: /\bAGE-SECRET-KEY-1[0-9A-Z]{40,}\b/g },
  { kind: "Telegram bot token", re: /\b\d{8,10}:AA[A-Za-z0-9_-]{32,34}(?![A-Za-z0-9_-])/g },
  { kind: "Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "OpenAI key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  // The user may be empty (redis, `://:pass@`). The host may be a template and the password real.
  {
    kind: "connection string with password",
    re: /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]*:(?<value>[^\s/@]+)@[^\s/]+/gi,
    // USER:PASSWORD@HOST in capitals is the shape of an address, not one.
    is: (v) => !isPlaceholder(v) && !/^[A-Z_]*(?:PASS(?:WORD|WD)?|PWD|SECRET|TOKEN)$/.test(v),
  },
  // The key word may be embedded in a longer identifier (AUTH_TOKEN, dbPassword), so the
  // boundary is the assignment rather than a word break — `\btoken` never matches AUTH_TOKEN.
  {
    kind: "assigned secret",
    re: new RegExp(
      `(?<![A-Za-z0-9_])[A-Za-z0-9_]*(?:api[_-]?key|secret|password|passwd|token|credential)[A-Za-z0-9_]*\\s*[:=]\\s*${QUOTED("q")}`,
      "gi",
    ),
    // A backtick is as often a code span in prose as a quote, so it is held to the stricter test.
    is: (v, g) => (g.q.endsWith("`") ? literalString(v) : !isPlaceholder(v) && !namesVariables(v)),
  },
  // "password": "…", headers['x-api-key'] = '…', DB_PASS := "…", const token: string = "…"
  {
    kind: "assigned secret",
    re: new RegExp(
      `(?<![\\w-])[\\w.-]{0,60}?${KEY_NAME}\\\\*["'\`]?\\]?(?:\\s*:\\s*[A-Za-z_][\\w.]{0,40}(?=\\s*=))?${EMPHASIS}\\s*${ASSIGN}${EMPHASIS}\\s*${QUOTED("q")}`,
      "gi",
    ),
    is: literalString,
  },
  // A line of a config file: `DB_PASSWORD=…`, `export X_TOKEN=…`, `password: …`, `db.password = …`.
  {
    kind: "assigned secret",
    re: new RegExp(
      `^[ \\t]*(?:[-*+][ \\t]+)?(?:(?:export|set|setx|ENV|ARG)[ \\t]+)?["']?(?<name>[\\w./:@-]{0,120}?${KEY_NAME})["']?` +
        `(?<sep>[ \\t]*[:=](?![=>])[ \\t]*)(?<value>[^\\s'"\`#]\\S{7,})[ \\t]*(?:[#;].*)?\\r?$`,
      "gim",
    ),
    is: (v, g) => {
      const code = /[;,){]$/.test(v); // a statement or a list item, so the line is code
      const env = !code && g.sep === "=" && /^[A-Z0-9_]+$/.test(g.name);
      return literalSecret(v.replace(/[;,]$/, ""), { line: env ? "env" : code ? "inline" : "config", password: PASSWORD_NAME.test(g.name) });
    },
  },
  // The same assignment anywhere else: a sentence, a command line, a query string.
  {
    kind: "assigned secret",
    re: new RegExp(
      `(?<![\\w-])[\\w.-]{0,60}?${KEY_NAME}["'\`]?${EMPHASIS}[ \\t]*${ASSIGN}${EMPHASIS}[ \\t]*(?<value>[^\\s'"\`,;()\\[\\]{}<>&]{8,400})(?![^\\s'"\`,;)\\]}>&])`,
      "gi",
    ),
    is: (v) => literalSecret(v.replace(/[.:!?]+$/, ""), { line: "inline", password: false }),
  },
  // Maven settings.xml, .NET config.
  {
    kind: "assigned secret",
    re: new RegExp(`<[\\w.-]{0,60}?${KEY_NAME}>\\s*(?<value>[^<\\s]{8,})\\s*</`, "gi"),
    is: literalString,
  },
  { kind: "basic auth credential", re: /\bBasic[ \t]+(?<value>[A-Za-z0-9+/]{12,}={0,2})(?![A-Za-z0-9+/=])/g, is: basicCredential },
  // The same base64 where Docker's config.json and an .npmrc keep it.
  { kind: "basic auth credential", re: /(?<![A-Za-z0-9])auth["']?\s*[:=]\s*["']?(?<value>[A-Za-z0-9+/]{12,}={0,2})(?![A-Za-z0-9+/=_.(-])/g, is: basicCredential },
  { kind: "private SSH key path", re: /\b~?\/?[\w./-]{0,200}\/\.ssh\/id_(?:rsa|ed25519|ecdsa)\b/g },
  { kind: "bearer token", re: /\bBearer\s+(?<value>[A-Za-z0-9._-]{20,})\b/g, is: (v) => !isPlaceholder(v) },
];

// `ghp_XXXXXXXXXXXXXXXX` or `xapp-your-app-token` in a doc names the shape of a token and is not one.
const MASKED = /[_.-][xX*]{8,}$|^[a-z]+-your(?:-[a-z]+)+$/;

/**
 * Scan text for material that must never reach committed memory.
 * Returns [] when clean. Never throws — callers decide what to do with the findings.
 */
export function scan(text) {
  const src = String(text ?? "");
  const findings = [];
  const spans = [];
  for (const { kind, re, is } of RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++; // guard against a zero-width match looping
        continue;
      }
      const value = m.groups?.value;
      if (is ? !is(value, m.groups) : MASKED.test(m[0])) {
        // The rejected match may have run over the name that starts the next one.
        if (is) re.lastIndex = m.index + Math.max(1, m[0].lastIndexOf(value));
        continue;
      }
      const end = m.index + m[0].length;
      if (spans.some(([a, b]) => m.index < b && a < end)) continue;
      spans.push([m.index, end]);
      const line = src.slice(0, m.index).split("\n").length;
      // An assignment shows the name it was found by and nothing of the value: a short password with
      // its ends showing is most of a password.
      const match = value === undefined ? redact(m[0]) : `${m[0].slice(0, Math.min(40, m[0].lastIndexOf(value)))}********`;
      findings.push({ kind, line, match });
    }
  }
  return findings.sort((a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

/** Never echo a secret back in full, not even in an error message. */
export function redact(s) {
  const str = String(s);
  if (str.length <= 12) return "*".repeat(str.length);
  return `${str.slice(0, 4)}${"*".repeat(8)}${str.slice(-4)}`;
}

/** True when the text is safe to commit. */
export function isClean(text) {
  return scan(text).length === 0;
}

/**
 * Gate a memory write. Throws RefusedWriteError when the content carries a secret — the write is
 * refused outright rather than sanitised, because silently rewriting a developer's note is a worse
 * failure than declining it and saying why.
 */
export function assertWritable(text) {
  const findings = scan(text);
  if (findings.length) throw new RefusedWriteError(findings);
  return true;
}

// --- personal data -------------------------------------------------------------------------------
//
// A credential is never right in committed memory. Personal data — somebody's email address, phone
// number, bank account — usually is not either, and committed memory makes it expensive: it is in
// every clone, and erasing it means rewriting history (docs/erasure.md). But a note saying "ask
// ops@ about the cut-over" or naming the team's shared inbox is legitimate, so the default is to
// WARN, not refuse: the write goes through and the result says what kind of personal data it held
// and on which line. `CORTEX_PII=refuse` makes it a refusal; `off` stops the scan.
// docs/adr/0027 argues the default.
//
// With `CORTEX_PII` unset, the mode is the profile's (`policy.pii`, core/profile.js): `warn` on home
// and lab, `refuse` on work, where a colleague's or a customer's details pushed to a company remote
// are the employer's liability too. `CORTEX_PII` still overrides it, either way. The amendment to
// docs/adr/0027 records this.
//
// Every detector is conservative on purpose. A gate that flags version numbers and dates as phone
// numbers is a gate people learn to ignore. The two with a checksum — IBAN (mod 97) and card numbers
// (Luhn) — are checked, so a random number of the right shape almost never passes.

const PII_MODES = Object.freeze(["warn", "refuse", "off"]);
export const PII_DEFAULT = "warn";

// Addresses that name nobody: RFC 2606 / 6761 reserved names, mDNS `.local` (RFC 6762), GitHub's noreply domain, and a git
// SSH remote (`git@host:owner/repo`), which is a protocol user rather than a person.
const RESERVED_EMAIL_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost|local|users\.noreply\.github\.com)$/i;
// `icon@2x.png` is a file name, not an address.
const FILE_TLD = /\.(?:png|jpe?g|gif|svg|webp|ico|js|mjs|cjs|ts|tsx|jsx|css|scss|json|ya?ml|md|txt|html?|lock|map)$/i;

function emailNamesSomeone(match) {
  const [local, domain] = match.split("@");
  if (RESERVED_EMAIL_DOMAIN.test(domain) || FILE_TLD.test(domain)) return false;
  if (/^(?:git|no-?reply)$/i.test(local)) return false;
  return true;
}

const digitsOf = (s) => s.replace(/\D/g, "");

function phoneLength(match) {
  const n = digitsOf(match).length;
  return n >= 8 && n <= 15;
}

/** ISO 13616: move the first four characters to the end, letters to numbers, the result mod 97 is 1. */
export function ibanValid(match) {
  const s = match.replace(/\s+/g, "").toUpperCase();
  if (s.length < 15 || s.length > 34 || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
  const moved = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = ch >= "A" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

/** Luhn, over the digits only. */
export function luhnValid(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

function cardNumber(match) {
  const seps = new Set(match.replace(/\d/g, ""));
  if (seps.size > 1) return false; // mixed separators: a list of numbers, not one card
  const d = digitsOf(match);
  if (d.length < 13 || d.length > 19) return false;
  if (!/^[3-6]/.test(d)) return false; // the card networks' leading digits; an epoch in ms starts with 1
  if (/^(\d)\1+$/.test(d)) return false;
  return luhnValid(d);
}

const PII_RULES = [
  {
    kind: "email address",
    re: /(?<![\w.%+-])[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![\w-])/g,
    keep: emailNamesSomeone,
  },
  // International: a `+` and a country code, after a space or punctuation and never at the start of
  // a line — a diff's added line starts with `+`, and so does a list of version bumps.
  {
    kind: "phone number",
    re: /(?<=[ \t(:;,])\+[1-9]\d{0,2}(?:[ .-]?\(?\d{1,4}\)?){2,5}(?![\d-])/g,
    keep: phoneLength,
  },
  // National with an area code in brackets: (020) 7946 0958, (555) 123-4567.
  { kind: "phone number", re: /(?<![\w)])\(\d{2,5}\)[ .-]?\d{3,4}[ .-]?\d{3,4}(?![\w-])/g, keep: phoneLength },
  // North American with one separator used twice: 555-123-4567, 555.123.4567. Never spaces — a
  // table of numbers has those — and a date is 4-2-2, an IP's last group is three digits at most.
  { kind: "phone number", re: /(?<![\w.-])\d{3}([-.])\d{3}\1\d{4}(?![\w.-])/g, keep: () => true },
  { kind: "IBAN", re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, keep: ibanValid },
  { kind: "payment card number", re: /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w.-])/g, keep: cardNumber },
];

/**
 * Scan text for personal data. `[{ kind, line }]`, sorted by line — never the match itself, not
 * even redacted: an email address with its middle starred is still most of an email address.
 * Never throws.
 */
export function scanPersonal(text) {
  const src = String(text ?? "");
  const out = [];
  const seen = new Set();
  for (const { kind, re, keep } of PII_RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      if (!keep(m[0])) continue;
      const line = src.slice(0, m.index).split("\n").length;
      const key = `${line}\0${kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ kind, line });
    }
  }
  return out.sort((a, b) => a.line - b.line || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
}

export class UnknownPiiModeError extends Error {
  constructor(value) {
    super(`unknown CORTEX_PII: ${JSON.stringify(value)}. Expected one of: ${PII_MODES.join(", ")}`);
    this.name = "UnknownPiiModeError";
    this.code = "unknown_pii_mode";
  }
}

/**
 * The mode and what set it: `{ mode, from }`, `from` being `CORTEX_PII`, `profile` or `default`.
 * `CORTEX_PII` wins; unset or empty, the profile's `policy.pii` applies; with no policy, `warn`. An
 * unknown value throws rather than falling back, for the reason ADR 0015 gives about a profile:
 * `CORTEX_PII=refuse` misspelt must not quietly mean `warn` while the person believes it refuses.
 */
export function piiSetting({ env = {}, policy } = {}) {
  const raw = String(env.CORTEX_PII ?? "").trim().toLowerCase();
  if (raw) {
    if (!PII_MODES.includes(raw)) throw new UnknownPiiModeError(env.CORTEX_PII);
    return { mode: raw, from: "CORTEX_PII" };
  }
  if (policy && policy.pii !== undefined) {
    if (!PII_MODES.includes(policy.pii)) throw new UnknownPiiModeError(policy.pii);
    return { mode: policy.pii, from: "profile" };
  }
  return { mode: PII_DEFAULT, from: "default" };
}

/** The mode alone. See `piiSetting`. */
export function piiMode({ env = {}, policy } = {}) {
  return piiSetting({ env, policy }).mode;
}

/** How a message names what set the mode. */
const setBy = (from, mode, policy) =>
  from === "profile" ? `the ${policy?.label ?? "current"} profile's mode is ${mode}` : `CORTEX_PII is ${mode}`;

/** A published write refused because it holds personal data and `CORTEX_PII=refuse`. */
export class PersonalDataError extends RefusedWriteError {
  constructor(findings, { why = "CORTEX_PII is refuse" } = {}) {
    super(findings);
    this.name = "PersonalDataError";
    this.code = "personal_data";
    const kinds = [...new Set(findings.map((f) => f.kind))].join(", ");
    const lines = [...new Set(findings.map((f) => f.line))].join(", ");
    this.message =
      `refusing to publish: contains personal data (${kinds}, line ${lines}). ${why[0].toUpperCase()}${why.slice(1)}. ` +
      "Nothing was written. Name the role or the team instead of the person.";
  }
}

/**
 * The personal-data gate. `{ mode, findings, warning }`: `warning` is one sentence for the caller to
 * pass on when the mode is `warn` and something was found, otherwise null. Throws
 * `PersonalDataError` when the mode is `refuse` and something was found, and `UnknownPiiModeError`
 * for a bad `CORTEX_PII`. `policy` is the profile's, and sets the mode when `CORTEX_PII` is unset;
 * core/gate.js always passes it.
 */
export function gatePersonal(text, { env = process.env, policy } = {}) {
  const { mode, from } = piiSetting({ env, policy });
  const why = setBy(from, mode, policy);
  if (mode === "off") return { mode, findings: [], warning: null };
  const findings = scanPersonal(text);
  if (!findings.length) return { mode, findings, warning: null };
  if (mode === "refuse") throw new PersonalDataError(findings, { why });
  const kinds = [...new Set(findings.map((f) => f.kind))].join(", ");
  const lines = [...new Set(findings.map((f) => f.line))].join(", ");
  return {
    mode,
    findings,
    warning:
      `personal data: this text holds ${kinds} (line ${lines}), and it was written anyway because ` +
      `${why}. Once committed or pushed it is in every clone, and removing it means ` +
      "rewriting history (Cortex's docs/erasure.md). Tell the user; CORTEX_PII=refuse makes this a refusal.",
  };
}
