// network.js — why a request failed, for a person on a company network.
//
// Claude Code reads HTTPS_PROXY and the system's certificates. Node reads neither unless it is told to,
// so on a machine where Claude Code works, a tracker call goes past the proxy and is dropped, or meets
// the proxy's own certificate and refuses it. "unreachable" says nothing about either.
//
// This names the setting and changes none: switching a proxy or a certificate on for a person is their
// decision. No message repeats a variable's value, because a proxy address often holds a login.

/** What this Node can do, and whether it was started doing it. */
export function nodeNetwork({ env = process.env, flags = process.allowedNodeEnvironmentFlags, execArgv = process.execArgv, version = process.version } = {}) {
  const given = (flag) => [...execArgv, ...String(env.NODE_OPTIONS ?? "").split(/\s+/)].includes(flag);
  return {
    version,
    canProxy: flags.has("--use-env-proxy"),
    proxies: flags.has("--use-env-proxy") && (env.NODE_USE_ENV_PROXY === "1" || given("--use-env-proxy")),
    canSystemCa: flags.has("--use-system-ca"),
  };
}

// NO_PROXY as Claude Code documents it: names with or without a leading dot, comma or space between them,
// `*` for everything.
function bypassed(url, env) {
  const port = url.port || (url.protocol === "http:" ? "80" : "443");
  return String(env.no_proxy || env.NO_PROXY || "").split(/[\s,]+/).filter(Boolean).some((entry) => {
    if (entry === "*") return true;
    const [, name, only] = /^(.*?)(?::(\d+))?$/.exec(entry.toLowerCase());
    if (only && only !== port) return false;
    const suffix = name.replace(/^\*?\./, "");
    return url.hostname === suffix || url.hostname.endsWith(`.${suffix}`);
  });
}

/** The name of the proxy variable that is meant for `url`, or null. Never its value. */
export function proxyVariable(url, env) {
  const set = url.protocol === "http:"
    ? [["http_proxy", env.http_proxy], ["HTTP_PROXY", env.HTTP_PROXY]]
    : [["https_proxy", env.https_proxy], ["HTTPS_PROXY", env.HTTPS_PROXY]];
  const name = set.find(([, value]) => String(value ?? "").trim())?.[0];
  if (!name || bypassed(url, env)) return null;
  // On Windows either spelling answers for the other; say the one the person wrote.
  const written = Object.keys(env);
  return written.includes(name) ? name : written.find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
}

const UNTRUSTED = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "CERT_UNTRUSTED", "INVALID_CA",
]);
const isCertificate = (code) => UNTRUSTED.has(code) || /^(CERT_|ERR_TLS_CERT)/.test(code);

/** The code of what went wrong: `fetch` wraps it in a cause, and two addresses tried give a list. */
function codeOf(e) {
  for (let x = e, i = 0; x && i < 5; x = x.cause ?? x.errors?.[0], i++) if (typeof x.code === "string" && x.code !== "") return x.code;
  return e?.name ?? "error";
}

/**
 * `{ code, why }` for a request that got no answer. `why` is a sentence or two: what happened, then the
 * setting that changes it when there is one.
 *
 * @param {unknown} e
 * @param {string|URL} to
 * @param {{ env?: object, timeoutMs?: number, node?: object }} [opts]
 */
export function explain(e, to, { env = process.env, timeoutMs, node = nodeNetwork({ env }) } = {}) {
  const url = new URL(to);
  const code = codeOf(e);
  if (isCertificate(code)) {
    const said = `the certificate ${url.host} presented was refused (${code}).`;
    if (code === "CERT_HAS_EXPIRED" || code === "CERT_NOT_YET_VALID") return { code, why: `${said} Check this machine's clock, then the server's certificate.` };
    if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return { code, why: `${said} It was issued for another name.` };
    const system = node.canSystemCa ? ", or NODE_OPTIONS=--use-system-ca to trust the ones this machine trusts" : "";
    return { code, why: `${said} A company proxy signs with a certificate Node does not know: set NODE_EXTRA_CA_CERTS to its .pem file${system}.` };
  }
  const timedOut = e?.name === "TimeoutError" || e?.name === "AbortError";
  const what = timedOut ? `timed out${timeoutMs ? ` after ${timeoutMs} ms` : ""}` : `unreachable (${code})`;
  const name = proxyVariable(url, env);
  if (!name) return { code, why: what };
  if (node.proxies) return { code, why: `${what}. It was sent through the proxy in ${name}: check that address, and NO_PROXY if ${url.hostname} must not use it.` };
  if (node.canProxy) return { code, why: `${what}. ${name} is set, but Node does not use it, so this did not go through your proxy. Set NODE_USE_ENV_PROXY=1 where Cortex starts, and try again.` };
  return { code, why: `${what}. ${name} is set, but this Node (${node.version}) cannot use it, so this did not go through your proxy. A current Node 24 can, with NODE_USE_ENV_PROXY=1.` };
}
