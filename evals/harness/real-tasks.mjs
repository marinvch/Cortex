// The tasks of the measurement on real repositories (#770). Each is a change the project itself merged, in December
// 2026. `sha` is that change, the session starts from its parent, and `tests` are the test files it brought, which the
// session never sees. The prompt says what is wrong and what is wanted, as a report would, and not how it was solved.
// Where a hidden test checks an exact text or status, the prompt states it, because nobody could guess it.

export const REPOS = {
  hono: {
    url: "https://github.com/honojs/hono", install: ["pnpm@10", "install", "--ignore-scripts", "--frozen-lockfile"],
    test: ["node_modules/vite-plus/bin/vp", "test", "--run"], testHint: "npx vp test --run <file>",
  },
  h3: {
    url: "https://github.com/h3js/h3", install: ["pnpm@12.6.0", "install", "--ignore-scripts", "--frozen-lockfile"],
    test: ["node_modules/vitest/vitest.mjs", "run"], testHint: "npx vitest run <file>",
  },
};

export const TASKS = [
  { id: "hono-abort", repo: "hono", sha: "d245cab6", tests: ["src/utils/stream.test.ts"],
    prompt: "In the streaming API, a listener passed to `onAbort()` after the stream has already been aborted is never called, so its cleanup is lost. It should be called right away, once. A later `abort()` must not call it again, and neither must adding it from inside another abort listener. An error it throws, or a promise it rejects, must not escape. A listener added after a normal `close()` is still not called." },
  { id: "hono-slashes", repo: "hono", sha: "e7c3bdce", tests: ["src/middleware/trailing-slash/index.test.ts"],
    prompt: "`trimTrailingSlash` removes one slash for each redirect, so `/foo///` takes three redirects to reach `/foo`. It should get there in one, for GET and HEAD, with and without `alwaysRedirect`. Slashes in the middle of the path stay, the query string stays, and a path of only slashes becomes `/`. It must stay fast for a path with a hundred thousand slashes in it." },
  { id: "hono-nonce", repo: "hono", sha: "aeb5e626", tests: ["src/jsx/components.test.tsx", "src/jsx/streaming.test.tsx"],
    prompt: "The `scriptNonce` given to `StreamingContext` is written into the inline scripts of `Suspense` and `ErrorBoundary` as it is. A value with a quote or an angle bracket breaks out of the attribute. It must be escaped in every script these components write." },
  { id: "hono-proxy", repo: "hono", sha: "ba95de97", tests: ["src/helper/proxy/index.test.ts"],
    prompt: "The `proxy()` helper still sends `Expect` and `Connection` to the origin when they arrive through `headers` in the options, or `Expect` on the raw request. Neither may be in the final request. Other headers are kept." },
  { id: "hono-focus", repo: "hono", sha: "2b07503c", tests: ["src/jsx/dom/index.test.tsx"],
    prompt: "In `hono/jsx/dom`, when a component renders a list and has a sibling after it, adding an item to the list moves the DOM nodes that were already there, so a focused button loses focus. Nodes that keep their place must not be inserted again. Reordering the list must still give the right order, before the sibling." },
  { id: "hono-static", repo: "hono", sha: "e15d4f63", tests: ["src/middleware/serve-static/index.test.ts"],
    prompt: "`serveStatic` checks the request path for `..` segments and backslashes, but not the path that `rewriteRequestPath` returns. A rewritten path with a `..` segment or a backslash must not be served: call `onNotFound` with the path that was requested, read no file, and go on to the 404. A name that only starts with dots, such as `..hello.txt`, or a path that starts with `./`, is still served." },
  { id: "h3-iterator", repo: "h3", sha: "bb28104", tests: ["test/unit/iterable.test.ts"],
    prompt: "When the `serializer` given to `iterable()` throws, the stream fails with that error but the iterator is left open, so a generator's `finally` block never runs. Close the iterator, and keep the serializer's own error as the one the reader sees." },
  { id: "h3-vary", repo: "h3", sha: "fe8b150", tests: ["test/session.test.ts"],
    prompt: "A response that depends on a session read from a cookie can be cached and served to another user, because it has no `Vary: cookie`. Add `cookie` to `Vary` when a session kept in a cookie is read, after any value already there. It must also be on the response when the handler throws an HTTP error after reading the session." },
  { id: "h3-chunks", repo: "h3", sha: "d479964", tests: ["test/cookies.test.ts", "test/session.test.ts"],
    prompt: "Calling `setChunkedCookie` twice in one request leaves chunks of the first value in the response when the second value needs fewer, or none. The chunks that are no longer used must be expired, also when they were only set earlier in this same response, when the request sent chunks of its own, and with a custom `encode`. Each cookie name appears once in the response." },
  { id: "h3-multipart", repo: "h3", sha: "7f9052e", tests: ["test/body.test.ts", "test/validate.test.ts"],
    prompt: "`readBody` sends a `multipart/form-data` body to the JSON parser and answers 400. Without the explicit form data option it should answer 415, status text `Unsupported Media Type`, message `Multipart bodies are not supported`, and leave the body unread so that the handler can still call `event.req.formData()`. Compare whole media types, ignoring case, parameters and spaces around them: `multipart/form-data+json` and `application/x-www-form-urlencoded+json` are JSON." },
  { id: "h3-lazy", repo: "h3", sha: "e3eed7e", tests: ["test/handler.test.ts"],
    prompt: "When the first load of a `defineLazyEventHandler` handler fails, every later request gets the same failure until the process restarts. A failed load must not be kept. Requests that arrive together still share one load. When that shared load fails, the request that started it fails, and the ones that joined it share one retry; if the retry fails too, they fail with its error. The next request loads again." },
  { id: "h3-host", repo: "h3", sha: "9c442ca", tests: ["test/unit/request.test.ts", "test/utils.test.ts"],
    prompt: "`getRequestHost` returns an empty string for HTTP/2 requests, which carry no `host` header. It should fall back to the host of the request URL, port included. The header still comes first, `x-forwarded-host` still counts only when enabled, and a URL that cannot be parsed still gives an empty string. It must work on a runtime without `URL.parse`." },
];
