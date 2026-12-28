// cross-map.test.mjs — the cross-repository map (#719): edges, what moves it, and asking it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildIndex } from "../lib/build.mjs";
import { askMap, crossMap, diffMaps, diffText, entriesOf, mapProblem, mapText } from "../lib/cross-map.mjs";
import { resolveRoutes } from "../lib/routes.mjs";
import { tempDir } from "./tmp.mjs";

const WEB = {
  "src/pages/Orders.tsx": 'import { OrderList } from "../components/OrderList";\nexport default function Orders() { return <OrderList />; }\n',
  "src/components/OrderList.tsx": 'import { getOrder } from "../api/orders";\nexport function OrderList() { return getOrder(1); }\n',
  "src/api/orders.ts": "export const getOrder = (id) => fetch(`/orders/${id}`);\n",
  "src/api/orders.test.ts": 'import { getOrder } from "./orders";\ngetOrder(1);\n',
};
const API = { "src/orders.js": 'const express = require("express");\nconst router = express.Router();\nrouter.get("/orders/:id", showOrder);\nmodule.exports = router;\n' };

function repo(name, files) {
  const root = join(tempDir("cross-map-"), name);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return { name, index: buildIndex(root) };
}
const mapOf = (...repos) => crossMap(repos, resolveRoutes(repos.map((r) => ({ name: r.name, routes: r.index.routes }))));

test("two repositories give one edge: screen, call, service and handler", () => {
  const map = mapOf(repo("web", WEB), repo("api", API));
  assert.equal(map.edges.length, 1);
  const [e] = map.edges;
  assert.deepEqual(e.entries, ["src/pages/Orders.tsx"], "the screen, not the component between or the test");
  assert.deepEqual(e.call, { repo: "web", file: "src/api/orders.ts", method: "GET", path: "/orders/{}" });
  assert.equal(e.handler.repo, "api");
  assert.equal(e.handler.file, "src/orders.js");
  assert.equal(e.handler.path, "/orders/{}");
  assert.equal(mapProblem(JSON.parse(mapText(map))), null);
});

test("an edit that moves lines changes no byte of the map, whatever the order of the repositories", () => {
  const before = mapText(mapOf(repo("web", WEB), repo("api", API)));
  const moved = { "src/orders.js": `// a comment\n\n${API["src/orders.js"]}` };
  assert.equal(mapText(mapOf(repo("api", moved), repo("web", WEB))), before);
});

test("a renamed endpoint is one changed call, with the old and the new edge", () => {
  const web = repo("web", WEB);
  const before = mapOf(web, repo("api", API));
  const after = mapOf(web, repo("api", { "src/orders.js": API["src/orders.js"].replace("/orders/:id", "/purchases/:id") }));
  const diff = diffMaps(before, after);
  assert.deepEqual([diff.added, diff.removed], [[], []]);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].before[0].handler.path, "/orders/{}");
  assert.equal(diff.changed[0].after[0].handler, null);
  assert.match(diffText(diff), /was: GET \/orders\/\{\} .*api\/src\/orders\.js[\s\S]*now: .*no handler Cortex can see/);
  assert.equal(diffText(diffMaps(before, before)), "");
});

test("the entry point is the top importer without a screen folder, and a circle still answers", () => {
  const index = (edges) => ({ files: [], edges: edges.map(([from, to]) => ({ from, to })) });
  assert.deepEqual(entriesOf(index([["main.ts", "a.ts"], ["a.ts", "api.ts"]]), "api.ts"), ["main.ts"]);
  assert.deepEqual(entriesOf(index([["a.ts", "api.ts"], ["api.ts", "a.ts"]]), "api.ts"), ["api.ts"]);
  assert.deepEqual(entriesOf(index([["app/orders/page.tsx", "api.ts"], ["main.ts", "app/orders/page.tsx"]]), "api.ts"), ["app/orders/page.tsx"]);
});

test("asking matches a path with any parameter name, a method, a file, a screen and a repository", () => {
  const map = mapOf(repo("web", WEB), repo("api", API));
  for (const q of ["/orders/:id", "GET /orders/42", "get /orders/{orderId}", "Orders.tsx", "src/api/orders.ts", "api"]) assert.equal(askMap(map, q).length, 1, q);
  for (const q of ["DELETE /orders/1", "/orders", "/invoices/1", "nothing-like-it", ""]) assert.equal(askMap(map, q).length, 0, q);
});

test("a file that is not a map is named, never read as an empty one", () => {
  for (const doc of [null, [], {}, { format: 2, repositories: [], edges: [] }, { format: 1, repositories: [], edges: [{}] }]) assert.ok(mapProblem(doc));
});
