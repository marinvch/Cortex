// stdout.js — let a command print everything before it exits. Imported for its effect, by every command.
//
// `process.exit()` drops what is still waiting to be written. On macOS a pipe takes output as fast as the
// reader empties it, so `cortex-view.mjs --json | ...` followed by an exit ended after the first 8 KB: half a
// JSON document and exit code 0. Node makes stdout and stderr blocking on Windows for this reason
// (`net.Socket`, for file descriptors 1 and 2). This asks for the same everywhere else.
//
// `_handle` is Node's own and undocumented, so its absence is not an error: a file or a terminal has none,
// and the worst case is what happened before. `mcp/server.js` does not import this. It stays up, and a client
// that stops reading must not stop it.

// A reader may stop early: `cortex-findings.mjs . | head -3`. The write then fails with EPIPE, and without a
// listener that is a crash with a stack trace. The reader has what it wanted, so the command goes on and ends
// with its own exit code. Any other error is still thrown.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (e) => {
    if (e.code !== "EPIPE") throw e;
  });
}

if (process.platform !== "win32") {
  for (const stream of [process.stdout, process.stderr]) stream._handle?.setBlocking?.(true);
}
