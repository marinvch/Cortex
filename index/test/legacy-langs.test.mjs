// A COBOL or Delphi repo used to be "other 19": no finding said Cortex reads no imports there, and
// the one JavaScript file in it was called unreferenced. A language Cortex cannot follow has a name,
// is listed blind, and a file type it does not know at all is named too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex } from "../lib/build.mjs";
import { buildCoverage } from "../lib/coverage.mjs";
import { analyse } from "../lib/findings.mjs";
import { blindLanguages, extractImports, UNRESOLVED_LANGUAGES } from "../lib/imports.mjs";
import { CODE_LANGUAGES, categoryOf, detectLanguage, isTestPath, languageOf, unknownTypes, unknownTypesLine } from "../lib/langs.mjs";
import { textFrom } from "../lib/repo-text.mjs";
import { tempDir } from "./tmp.mjs";

const INDEX = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = (name, ...args) => spawnSync(process.execPath, [join(INDEX, name), ...args], { encoding: "utf8" });

function repo(files) {
  const root = tempDir("legacy-");
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

const LEGACY = {
  "PAYROLL.CBL": "cobol", "src/PAY.cpy": "cobol", "jobs/NIGHT.JCL": "jcl", "Unit1.pas": "pascal", "App.dpr": "pascal",
  "Form1.frm": "visual-basic", "Mod.bas": "visual-basic", "calc.f": "fortran", "solve.f90": "fortran", "main.adb": "ada",
  "emp.pkb": "plsql", "proc.tsql": "tsql", "zreport.abap": "abap", "ORD.rpgle": "rpg", "lib/A.pm": "perl", "run.pl": "perl",
  "default.asp": "asp", "x.lua": "lua", "a.R": "r", "main.dart": "dart", "core.clj": "clojure", "M.hs": "haskell",
  "s.erl": "erlang", "b.groovy": "groovy", "V.m": "objective-c", "P.fs": "fsharp", "boot.asm": "assembly",
};

test("legacy and unfollowed languages have a name, are code, and are listed blind", () => {
  for (const [path, lang] of Object.entries(LEGACY)) {
    assert.equal(detectLanguage(path), lang, path);
    assert.equal(categoryOf(lang), "code", lang);
    assert.ok(UNRESOLVED_LANGUAGES.has(lang), `${lang} is listed blind`);
  }
  for (const lang of UNRESOLVED_LANGUAGES) {
    assert.ok(CODE_LANGUAGES.has(lang), `${lang} is blind and so must be code, or no report says it`);
    assert.deepEqual(extractImports("import a\n", lang), [], `${lang} has an extractor; it is not blind`);
  }
});

test("a file whose name does not settle its language is settled by what it says", () => {
  const cases = [
    ["a.cls", 'VERSION 1.0 CLASS\r\nBEGIN\r\nEND\r\nAttribute VB_Name = "A"\r\n', "visual-basic"],
    ["a.cls", "\\NeedsTeXFormat{LaTeX2e}\n\\ProvidesClass{a}\n", "tex"],
    ["a.cls", "public with sharing class A {\n}\n", "apex"],
    ["a.cls", "nothing known\n", "other"],
    ["p.sql", "SET NOCOUNT ON\nGO\nCREATE PROCEDURE dbo.p @id int AS SELECT 1\nGO\n", "tsql"],
    ["p.sql", "create or alter proc dbo.p as\ndeclare @x int\n", "tsql"],
    ["p.sql", "CREATE OR REPLACE PACKAGE BODY emp AS\n  PROCEDURE p(n VARCHAR2);\nEND;\n/\n", "plsql"],
    ["p.sql", "CREATE OR REPLACE FUNCTION f() RETURNS trigger AS $$ DECLARE r t%ROWTYPE; BEGIN END $$ LANGUAGE plpgsql;\n", "sql"],
    ["p.sql", "CREATE TABLE t (name NVARCHAR(20));\nGO\n", "sql"],
    ["p.sql", "DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; END //\n", "sql"],
    ["p.sql", "CREATE PROCEDURE p() BEGIN SELECT id FROM package; END\n", "sql"],
    ["p.sql", "create or replace editionable package emp as end;\n", "plsql"],
    ["a.m", "function y = f(x)\n% help\ny = x;\n", "matlab"],
    ["a.m", '#import "A.h"\n@implementation A\n@end\n', "objective-c"],
    ["a.js", "CREATE PROCEDURE", "javascript"],
  ];
  for (const [path, text, lang] of cases) assert.equal(languageOf(path, text), lang, `${path}: ${text.slice(0, 40)}`);
});

test("reading a dialect takes time that grows with the file", () => {
  const start = Date.now();
  for (const text of ["\n".repeat(500_000), " ".repeat(500_000), `go${" ".repeat(500_000)}x`, `create ${"or replace ".repeat(50_000)}`, "create\n".repeat(80_000)])
    for (const path of ["a.sql", "a.cls", "a.m"]) languageOf(path, text);
  assert.ok(Date.now() - start < 4000, `${Date.now() - start} ms`);
});

test("their tests are seen as tests, and cover what they are named after", () => {
  for (const p of ["t/basic.t", "tests/TestInvoice.pas", "InvoiceTests.vb", "TestInvoice.pas"]) assert.ok(isTestPath(p), p);
  for (const p of ["Testimony.pas", "src/Latest.pas", "docs/t.md"]) assert.ok(!isTestPath(p), p);
  const index = buildIndex(repo({
    "Invoice.pas": "unit Invoice;\n", "TestInvoice.pas": "unit TestInvoice;\n",
    "db/pay.sql": "CREATE PROCEDURE dbo.pay @id int AS\nSET NOCOUNT ON\nGO\n",
    "tests/pay_test.sql": "CREATE PROCEDURE t.pay_test AS\nSET NOCOUNT ON\nEXEC dbo.pay 1\nGO\n",
  }));
  const by = Object.fromEntries(index.files.map((f) => [f.path, f]));
  assert.equal(by["db/pay.sql"].lang, "tsql");
  assert.equal(by["db/pay.sql"].category, "code");
  assert.equal(by["tests/pay_test.sql"].isTest, true);
  const coverage = buildCoverage(index, textFrom({}));
  assert.ok(coverage.isCovered("Invoice.pas"));
  assert.ok(coverage.isCovered("db/pay.sql"));
});

test("a COBOL repo's report says it is blind, and calls nothing in it unreferenced", () => {
  const root = repo({ "PAY.cbl": "       COPY EMP.\n", "EMP.cpy": "       01 EMP.\n", "NIGHT.jcl": "//A JOB\n" });
  const index = buildIndex(root);
  assert.deepEqual(blindLanguages(index), ["cobol", "jcl"]);
  const titles = analyse(index, root).map((f) => f.title);
  assert.ok(titles.includes("Import graph does not cover cobol, jcl"), titles.join("\n"));
  assert.ok(!titles.some((t) => /unreferenced/.test(t)));
});

test("many files of a type Cortex does not know are named, with what was not judged", () => {
  const files = { "a.js": "export const a = 1;\n", "b.js": 'import "./a.js";\n', "logo.svg": "<svg/>\n", ".env.example": "A=\n", LICENSE: "MIT\n" };
  for (let i = 0; i < 7; i++) files[`src/m${i}.nsp`] = "DEFINE DATA\n";
  for (let i = 0; i < 3; i++) files[`src/MEMBER${i}`] = "       IDENTIFICATION DIVISION.\n";
  const root = repo(files);
  const index = buildIndex(root);
  assert.deepEqual(unknownTypes(index.files), { files: 10, types: [{ ext: ".nsp", files: 7 }, { ext: "no extension", files: 3 }] });
  assert.equal(unknownTypesLine(index), "10 files are of a type Cortex does not know: .nsp 7, no extension 3");
  const six = { files: ["u", "v", "w", "x", "y", "z"].map((e) => ({ path: `a.${e}${e}${e}`, lang: "other" })) };
  assert.match(unknownTypesLine(six), / and 1 more type$/);
  const f = analyse(index, root).find((x) => /does not know/.test(x.title));
  assert.equal(f.kind, "structure");
  assert.equal(f.offer, null);
  for (const said of [/imports/, /tests/, /unreferenced/, /scanned for credentials/]) assert.match(f.detail, said);
  const run = cli("cortex-index.mjs", root);
  assert.match(run.stdout, /10 files are of a type Cortex does not know: \.nsp 7, no extension 3/);
  const impact = cli("cortex-impact.mjs", "src/m0.nsp", "--root", root);
  assert.match(impact.stdout, /does not know what \.nsp files are/);
  assert.doesNotMatch(impact.stdout, /Nothing in the index imports these/);
});

test("a few unknown files, or data and licences, are no news", () => {
  const files = { "a.js": "1\n", LICENSE: "MIT\n", ".npmrc": "a=b\n", CODEOWNERS: "* @a\n" };
  for (let i = 0; i < 30; i++) files[`img/i${i}.svg`] = "<svg/>\n";
  for (let i = 0; i < 4; i++) files[`x${i}.zzz`] = "a\n";
  const index = buildIndex(repo(files));
  assert.equal(unknownTypes(index.files), null);
  assert.equal(unknownTypesLine(index), null);
});

test("a file named like an object's own members has a language like any other", () => {
  for (const p of ["constructor", "a.constructor", "b.__proto__", "__proto__"]) assert.equal(detectLanguage(p), "other", p);
});
