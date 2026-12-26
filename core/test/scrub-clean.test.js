// Ordinary code and prose that names credentials and holds none. The scanner's other half: a gate that
// refuses these is a gate people learn to route around, and a CRITICAL finding on them is the first
// thing a new user sees (ADR 0006). This file carries no exemption marker on purpose: it must scan
// clean itself, and the last test says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scan } from "../scrub.js";

const CLEAN = {
  javascript: `
const password = getPassword();
const token = await signToken(user, config.jwtSecret);
let secret = process.env.SECRET_KEY_BASE;
const accessToken = response.data.accessToken;
const token2 = req.headers.authorization?.split(" ")[1];
if (password === confirmPassword1) return;
const hash = sha256Token || base64Secret;
password = oauth2Token;
opts.token = opts.token ?? fallbackToken2;
export function login({ password, token = defaultToken }) {}
const tokenCount = 12345678;
const url = "http://" + user + ":" + pass + "@" + host;
const tokenUrl = tokenUrlFor(tenant);
fetch(url, { headers: { authorization: header, token: sessionToken } });
`,
  typescript: `
interface Login { password: string; token: string | null; apiKey?: string }
type Auth = { accessToken: Uint8Array; secret: ReadonlyArray<string> };
function check(password: string, token: AccessToken2): Promise<boolean> {}
`,
  python: `
password = getpass.getpass()
token: Optional[str] = None
secret = settings.SECRET_KEY
client = Client(api_key=api_key, token=token_v2)
client = Client(api_key="my_api_key")
password = kwargs.pop("password")
`,
  go: "token := r.Header.Get(\"Authorization\")\npassword := cfg.Password\n",
  rust: "let secret: Vec<u8> = key.to_vec();\nlet token = parts.next().unwrap();\n",
  java: "private String password;\nthis.password = password;\nString token = tokenService.createToken(user1);\n",
  php: "$password = $request->input('password');\n'secret' => env('APP_SECRET'),\n",
  yaml: `
password: \${{ secrets.DB_PASSWORD }}
api_key: {{ vault_api_key }}
token: $(cat /run/secrets/token)
secretName: app-tls-2024
secret: ./config/secret1.yaml
passwordMinLength: 12345678
tokenUrl: https://auth.example.com/oauth2/token
token_ttl: 3600seconds
password: !vault |
credentials: *defaults2
token: 2024-01-31T10:00:00Z
`,
  env: `
DB_PASSWORD=
API_TOKEN=your-token-here
SECRET_KEY=change-me-in-production
OPENAI_API_KEY=my_api_key
JWT_SECRET=<generate-one>
GITHUB_TOKEN=$GH_TOKEN
TOKEN_FILE=/run/secrets/token1
PASSWORD_HASH_ROUNDS=12
DB_PASSWORD=\${DB_PASSWORD:?set it}
AUTH_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
`,
  json: `
{"password": "Password", "forgotPassword": "Forgot your password?", "token": "Session token",
 "jsonwebtoken": "^9.0.2-beta1", "js-tokens": "^4.0.0", "secret": "string", "api_key": "YOUR_API_KEY",
 "tokenUrl": "https://auth.example.com/oauth2/token", "password": "Парола за достъп", "password": "パスワードを入力", "password": "密码至少8位字符"}
`,
  prose: `
Never commit a password. The token: ask the platform team for one.
Password: required, at least 12 characters. Secret: see docs/secrets.md.
The API key goes in the header. Token rotation happens every 90 days.
The old token (v1.2.3) expired; the secret is base64-encoded, not encrypted.
Decision: one refresh token per device, stored as a sha256 hash.
Паролата: виж хранилището. 令牌: 由平台团队提供。
Basic authentication and Basic understanding are different things.
Connect to postgres://USER:PASSWORD@HOST/db with the values from the vault.
- **Password:** ask the platform team. **Token**: see \`docs/tokens.md\`.
**Secret:** rotated on 2026-01-31, stored in \`vault/app/v2\`. Set SLACK_APP_TOKEN=xapp-your-app-token first.
Парола: password: паролата-се-пази-в-хранилището. auth: sessionMiddlewareForAdmins, auth: "required"
`,
};

test("ordinary code, config and prose scan clean", () => {
  for (const [name, text] of Object.entries(CLEAN)) {
    const hits = scan(text).map((f) => `${f.kind}: ${text.split("\n")[f.line - 1]}`);
    assert.deepEqual(hits, [], name);
  }
});

test("this file scans clean, so the corpus needs no exemption", () => {
  assert.deepEqual(scan(readFileSync(new URL(import.meta.url), "utf8")), []);
});
