#!/usr/bin/env python3
"""Мъничък фалшив Immich за тестовете.

Сервира съдържанието на подаден JSON файл на `GET /api/duplicates` и записва всяка
заявка, която променя нещо (`DELETE /api/assets`, `PUT /api/assets`), в лог файл.
Логът е това, което тестът проверява: dry run трябва да го остави ПРАЗЕН.

    immich-stub.py <duplicates.json> <requests.log>

Печата избрания порт на stdout и остава да върви, докато не го убият.
"""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

DUPES = sys.argv[1]
REQLOG = sys.argv[2]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass  # тишина — иначе стъбът замърсява изхода на теста

    def _record(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode() if n else ""
        with open(REQLOG, "a") as fh:
            fh.write("%s %s %s\n" % (self.command, self.path, body))

    def _json(self, payload):
        raw = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.startswith("/api/duplicates"):
            with open(DUPES) as fh:
                self._json(json.load(fh))
        else:
            self.send_error(404)

    def do_DELETE(self):
        self._record()
        self._json({"ok": True})

    def do_PUT(self):
        self._record()
        self._json({"ok": True})


srv = HTTPServer(("127.0.0.1", 0), Handler)
print(srv.server_address[1], flush=True)
threading.Thread(target=srv.serve_forever, daemon=True).start()
threading.Event().wait()
