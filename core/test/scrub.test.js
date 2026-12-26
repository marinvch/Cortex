import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scan, isClean, redact, assertWritable, RefusedWriteError } from "../scrub.js";

// cortex:allow-secrets — this file is the scanner's own corpus. Every "secret" below is a fake
// assembled for a test, and without this marker Cortex reports its own test suite as a critical
// finding on every run.
//
// Cortex memory is COMMITTED, so this gate is the only thing standing between a developer's note
// and a secret in the repository's history. Each rule gets a test.
//
// Every PROVIDER-SHAPED fixture below is ASSEMBLED AT RUNTIME rather than written as a literal.
// These strings are fake, but they carry the real prefix — which is the point — and a literal one
// trips GitHub push protection and every other scanner pointed at this repo. Joining the pieces
// keeps the test honest without shipping something that reads as a live credential.
//
// The generic fixtures — a config-shaped assignment, a connection string — stay literal on
// purpose: no provider pattern matches them, so there is nothing for push protection to catch,
// and splitting them would hide the very shape under test. Those are the hits Cortex reports
// against this file, and they are why the marker above is needed at all.
const fake = (...parts) => parts.join("");

const AWS_KEY = fake("AKIA", "IOSFODNN7", "EXAMPLE");
const GH_TOKEN = fake("ghp_", "aBcDeFgHiJkLmNoPqRsTuVwXyZ", "0123456");
const SLACK_TOKEN = fake("xox", "b-", "123456789012-", "abcdefghijklmnop");
const GOOGLE_KEY = fake("AIza", "a".repeat(35));
const STRIPE_KEY = fake("sk_", "live_", "abcdefghijklmnop1234");
const OPENAI_KEY = fake("sk-", "proj-", "abcdefghijklmnopqrstuvwx");
const ANTHROPIC_KEY = fake("sk-", "ant-", "abcdefghijklmnopqrstuvwx");
const JWT = fake(
  "eyJhbGciOiJIUzI1NiJ9.",
  "eyJzdWIiOiIxMjM0NTY3ODkwIn0.",
  "dBjftJeZ4CVPmB92K27uhbUJU1p1r",
);

test("clean prose passes", () => {
  assert.equal(isClean("Decided to split the billing module. See docs/adr/0003.md."), true);
  assert.deepEqual(scan(""), []);
  assert.deepEqual(scan(null), []);
});

test("catches provider keys", () => {
  const cases = [
    ["AWS", AWS_KEY],
    ["GitHub", GH_TOKEN],
    ["Slack", SLACK_TOKEN],
    ["Google", GOOGLE_KEY],
    ["Stripe", STRIPE_KEY],
    ["OpenAI", OPENAI_KEY],
    ["Anthropic", ANTHROPIC_KEY],
  ];
  for (const [name, secret] of cases) {
    assert.equal(isClean(`token is ${secret}`), false, `${name} key should be caught`);
  }
});

test("catches private keys, JWTs and credential URLs", () => {
  assert.equal(isClean(`${fake("-----BEGIN ", "RSA ", "PRIVATE KEY-----")}\nMIIE...\n`), false);
  assert.equal(isClean(JWT), false);
  assert.equal(isClean(fake("postgres://admin:", "hunter2", "@db.internal:5432/app")), false);
});

test("catches assigned secrets in config-shaped lines", () => {
  assert.equal(isClean('api_key = "abcd1234efgh5678"'), false);
  assert.equal(isClean("password: 'correcthorsebattery'"), false);
  assert.equal(isClean('AUTH_TOKEN="s3cr3t-value-here"'), false);
});

test("reports the kind and line, never the secret itself", () => {
  const found = scan(`line one\nline two\naws = ${AWS_KEY}\n`);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, "AWS access key id");
  assert.equal(found[0].line, 3);
  assert.ok(!found[0].match.includes("IOSFODNN7EXAMP"), "the match must be redacted");
  assert.match(found[0].match, /\*{8}/);
});

test("redact keeps only the ends, and never lengthens the string", () => {
  assert.equal(redact("short"), "*****");
  const long = redact("abcdefghijklmnopqrst");
  assert.match(long, /^abcd\*{8}qrst$/);
});

test("assertWritable throws a coded, non-leaking error", () => {
  assert.equal(assertWritable("a perfectly ordinary note"), true);
  try {
    assertWritable(`key ${AWS_KEY} here`);
    assert.fail("should have thrown");
  } catch (e) {
    assert.ok(e instanceof RefusedWriteError);
    assert.equal(e.code, "refused_write");
    assert.match(e.message, /AWS access key id/);
    assert.ok(!e.message.includes(AWS_KEY), "the error must not echo the secret");
  }
});

test("a line of ordinary code is not mistaken for a secret", () => {
  assert.equal(isClean("const tokenCount = countTokens(text);"), true);
  assert.equal(isClean("// the password field is validated below"), true);
  assert.equal(isClean("secret: process.env.SECRET"), true);
});

test("a placeholder standing in for a credential is not a credential", () => {
  // Every shape below came from a real, well-maintained repository and was reported CRITICAL.
  // Severity is control flow (ADR 0006), so a false alarm became the first question Cortex asked
  // a new user. There is no secret in a ${VAR} reference to protect.
  const notSecrets = [
    "password = ${DB_PASSWORD}",
    "api_key: {{ vault_api_key }}",
    "token=$next-version$",
    "secret: CHANGEMEaaaaaaaaaaaaaaaa",
    "password = <your-password-here>",
    "apiKey = process.env.SOME_LONG_KEY_NAME",
    "http://{}:{}@{}:9000",
  ];
  for (const line of notSecrets) {
    assert.deepEqual(scan(line), [], `reported a placeholder as a secret: ${line}`);
  }
});

test("the placeholder rule does not blind the scanner to real values", () => {
  // The whole risk of the rule above, so it is pinned rather than trusted.
  const stripe = ["sk_", "live_", "4eC39HqLyjWDarjtT1zdp7dc"].join("");
  assert.equal(scan(`key = "${stripe}"`).length, 1, "a real Stripe key still trips");
  assert.equal(scan("password = \"hunter2-real-value-here\"").length, 1, "an assigned secret still trips");
  assert.equal(
    scan("postgres://admin:s3cr3t-real@db.example.com/app").length,
    1,
    "a real connection string still trips",
  );
});

test("a value that only names environment variables is not a credential", () => {
  // The tracker modules export the names their credentials are read from. Read from the files, so
  // the test fails if one of them starts matching again.
  for (const file of ["github", "jira", "servicenow"]) {
    const src = readFileSync(new URL(`../../mcp/lib/trackers/${file}.js`, import.meta.url), "utf8");
    const line = src.split("\n").find((l) => l.startsWith("export const CREDENTIALS"));
    assert.ok(line, `${file}.js still exports CREDENTIALS`);
    assert.deepEqual(scan(line), [], `reported a list of names as a secret: ${line}`);
  }
  for (const line of [
    'const CREDENTIALS = "GITHUB_TOKEN (or GH_TOKEN)"',
    'const CREDENTIALS = "JIRA_EMAIL and JIRA_API_TOKEN"',
    'const CREDENTIALS = "SERVICENOW_TOKEN, or SERVICENOW_USER and SERVICENOW_PASSWORD"',
    'tokenVar = "OAUTH2_CLIENT_SECRET"',
    'secret = "FIRST_KEY, then SECOND_KEY"',
  ]) {
    assert.deepEqual(scan(line), [], `reported a list of names as a secret: ${line}`);
  }
});

test("the name-list rule does not blind the scanner to real values", () => {
  const values = [
    STRIPE_KEY,
    GH_TOKEN,
    AWS_KEY,
    "q8ZfT2mWx9LkP4rVb7NcJ3yH", // long mixed-case random
    "Q8ZFT2MWX9LKP4RVB7NC", // all caps with digits, no underscore
    "Q8ZF_T2MW_X9LK", // all caps with underscores, but every part has a digit
    "GITHUB_TOKEN Q8ZFT2MWX9LKP4RVB7NC", // a name beside a value
    "GITHUB_TOKEN or hunter2-real-value", // a name and a lower-case value
    "GITHUB_TOKEN OR GH_TOKEN", // a joining word must be lower case
    "or and then", // joining words with no name
  ];
  for (const v of values) {
    assert.ok(scan(`token = "${v}"`).length >= 1, `missed an assigned secret: ${redact(v)}`);
  }
});

// F1 of the 3.3.0 audit: 16 of these 19 shapes used to pass. Assembled at runtime, as above.
const BODY = fake("A1b2C3d4E5f6", "G7h8I9j0K1l2", "M3n4O5p6");
const PASS = fake("Sup3r", "S3cret", "Value99");
const missedBefore = {
  "GitHub fine-grained token": fake("github", "_pat_", "11ABCDEFG0", BODY, "_", BODY, BODY),
  "GitLab token": fake("gl", "pat-", BODY.slice(0, 20)),
  "npm token": fake("np", "m_", BODY, "abcd"),
  "Stripe webhook secret": fake("wh", "sec_", BODY),
  "SendGrid key": fake("S", "G.", BODY.slice(0, 22), ".", BODY, "abcdefghijk"),
  "Slack app token": fake("xa", "pp-1-", "A0123456789-", "1234567890123-", BODY),
  "Slack webhook": fake("https://hooks.", "slack.com/services/", "T01234567/B01234567/", BODY.slice(0, 24)),
  "Google OAuth secret": fake("GOC", "SPX-", BODY.slice(0, 28)),
  "Hugging Face token": fake("h", "f_", BODY, "ab"),
  "Telegram bot token": fake("123456789", ":AA", BODY, "x"),
  "encrypted private key": fake("-----BEGIN ", "ENCRYPTED ", "PRIVATE KEY-----"),
  "PGP private key": fake("-----BEGIN ", "PGP ", "PRIVATE KEY BLOCK-----"),
  "unquoted env": `DB_PASSWORD=${PASS}`,
  "exported env": `export API_TOKEN=${PASS}`,
  "env, a passphrase with no digit": "AUTH_SECRET=correcthorsebattery",
  "env in a CRLF file": `A=1\r\nDB_PASSWORD=${PASS}\r\nB=2\r\n`,
  "short env name": `DB_PASS=${PASS}`,
  "unquoted YAML": `db:\n  password: ${PASS}\n`,
  "YAML with a comment": `password: ${PASS} # rotate me`,
  "YAML, dashes": "password: hunter2-real-value",
  "a digits-only password": "password: 8361920475",
  "properties": `spring.datasource.password=${PASS}`,
  "npmrc": `//registry.example.com/:_authToken=${BODY}`,
  "unquoted AWS secret": `aws_secret_access_key = ${fake("wJalrXUtnFEMI/K7MDENG", "/bPxRfiCYzzzzKEYabcd")}`,
  "quoted JSON key": `{"password": "${PASS}"}`,
  "quoted JSON key, no digit": '{"password": "correcthorsebattery"}',
  "JSON inside a string": `"{\\"password\\": \\"${PASS}\\"}"`,
  "subscript": `os.environ["API_TOKEN"] = "${PASS}"`,
  "typed constant": `const token: string = "${PASS}";`,
  "Go": `password := "${PASS}"`,
  "Ruby hash": `"password" => "${PASS}"`,
  "in a sentence": `Set DB_PASSWORD=${PASS} before you start it.`,
  "in a command": `docker run -e DB_PASSWORD=${PASS} app`,
  "in a query": `GET /v1?access_token=${BODY}&page=2`,
  "Maven settings": `<password>${PASS}</password>`,
  "begins with test": `password = "${fake("testPr0d", "S3cret!77")}"`,
  "begins with none": `password = "${fake("None5hall", "Pass!77")}"`,
  "a template beside a real value": `password = "${PASS}${"$"}{SUFFIX}"`,
  "URL with a template host": fake("postgres://admin:", PASS, "@", "$", "{DB_HOST}/app"),
  "URL with no user": fake("redis://:", PASS, "@cache.internal:6379"),
  "URL whose password holds a colon": fake("amqp://svc:", "a1b2:c3d4", "@mq.internal/"),
  "basic auth": fake("Authorization: Basic ", Buffer.from(`admin:${PASS}`).toString("base64")),
};

test("catches the credential shapes the first scanner missed, once each, and shows none of the value", () => {
  for (const [name, text] of Object.entries(missedBefore)) {
    const found = scan(text);
    assert.equal(found.length, 1, `${name}: ${found.length} findings`);
    for (const secret of [PASS, BODY, "hunter2-real-value", "correcthorsebattery", "8361920475"]) {
      assert.ok(!found[0].match.includes(secret), `${name}: the finding echoed the value`);
    }
  }
});

test("one secret matched by two rules is one finding, under the more specific name", () => {
  assert.deepEqual(scan(`GH_TOKEN="${GH_TOKEN}"`).map((f) => f.kind), ["GitHub token"]);
  assert.deepEqual(scan(ANTHROPIC_KEY).map((f) => f.kind), ["Anthropic key"]);
  assert.equal(scan(`a: ${GH_TOKEN}\nb: ${GH_TOKEN}`).length, 2, "two places are two findings");
});

test("a real value after a rejected one is still found", () => {
  assert.equal(scan(`token: string, password=${PASS}`).length, 1);
  assert.equal(scan(`password=\nDB_PASSWORD=${PASS}`).length, 1);
  assert.equal(scan(`TOKEN=$OTHER\nSECRET=<fill-in>\nPASSWORD=${PASS}\n`)[0].line, 3);
});

test("scanning a long line of one shape does not take quadratic time", () => {
  for (const unit of ["a", "token", "password=", "a.b-", "://", "secret: ", "<password>", "x:"]) {
    const text = unit.repeat(Math.ceil(60_000 / unit.length));
    const t0 = performance.now();
    scan(text);
    const ms = performance.now() - t0;
    assert.ok(ms < 5_000, `${JSON.stringify(unit)} took ${Math.round(ms)} ms`);
  }
});

test("catches a password in Markdown, in a cased script other than Latin, and in a Docker config", () => {
  const login = Buffer.from(`admin:${PASS}`).toString("base64");
  const cyrillic = "\u041f\u0430\u0440\u043e\u043b\u0430" + "1234" + "\u0442\u0430\u0439\u043d\u0430";
  for (const text of [
    `- **Password:** ${PASS}`,
    `**password**: \`${PASS}\``,
    `__token__: ${PASS}`,
    `DB_PASSWORD=${cyrillic}`,
    `password: ${cyrillic}`,
    `{"password": "${cyrillic}"}`,
    `{"auths": {"registry.example.com": {"auth": "${login}"}}}`,
    `_auth=${login}`,
  ]) {
    const found = scan(text);
    assert.equal(found.length, 1, text.replace(PASS, "...").replace(login, "..."));
    assert.ok(![PASS, cyrillic, login].some((s) => found[0].match.includes(s)), "the finding echoed the value");
  }
});

test("a quoted value beginning with my- is still an assigned secret, as it was before the rewrite", () => {
  // Real code signs with literals like these; only an unquoted `KEY=my_api_key` is read as a hint.
  for (const v of ["my-jwt-secret-value", "my-webhook-secret"]) assert.equal(scan(`const secret = "${v}"`).length, 1, v);
});
