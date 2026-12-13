// new-dependency.test.mjs — the lines of a diff that add a dependency to a manifest.
//
// A name an agent writes into a manifest can be a package that does not exist, a look-alike, or a
// major behind. `newDependencies` cites the line with what to verify and looks nothing up. Each case
// is a fixture diff with the whole manifest as context, as `changedDiff` reads it for this module.

import { test } from "node:test";
import assert from "node:assert/strict";
import { newDependencies, manifestOf } from "../lib/new-dependency.mjs";

/**
 * A one-file diff with the whole new file as context. `lines` are the new file's lines, each
 * prefixed `+` (added), `-` (removed) or a space (unchanged), as git prints them.
 */
function diff(path, lines, { created = false } = {}) {
  const minus = lines.filter((l) => !l.startsWith("+")).length;
  const plus = lines.filter((l) => !l.startsWith("-")).length;
  return [
    `diff --git a/${path} b/${path}`,
    created ? "new file mode 100644" : "index 1111111..2222222 100644",
    created ? "--- /dev/null" : `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${created ? 0 : 1},${created ? 0 : minus} +1,${plus} @@`,
    ...lines,
  ].join("\n") + "\n";
}
const cited = (d) => newDependencies(d).map((c) => `${c.name} ${c.path}:${c.line}`);

// --- one fixture per manifest format ------------------------------------------------------------------

test("package.json: an entry added deep inside dependencies is cited, a script beside it is not", () => {
  const r = newDependencies(
    diff("package.json", [
      " {",
      '   "name": "app",',
      '   "scripts": {',
      '     "test": "node --test",',
      '+    "fmt": "prettier --write ."',
      "   },",
      '   "dependencies": {',
      '     "react": "^18.3.1",',
      '+    "left-pad": "^1.3.0",',
      '     "zod": "^3.23.8"',
      "   }",
      " }",
    ]),
  );
  assert.deepEqual(r, [
    {
      kind: "new-dependency",
      path: "package.json",
      line: 9,
      side: "added",
      text: '"left-pad": "^1.3.0",',
      note: "left-pad is new in dependencies. Check it exists, is the package meant and not a look-alike, and is a current major version.",
      name: "left-pad",
      section: "dependencies",
    },
  ]);
});

test("package.json: each of the four dependency sections counts, and nothing else does", () => {
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    assert.deepEqual(cited(diff("web/package.json", [" {", `   "${section}": {`, '+    "lodahs": "^4.0.0"', "   }", " }"])), ["lodahs web/package.json:3"], section);
  }
  for (const other of ["scripts", "overrides", "engines", "config"]) {
    assert.deepEqual(cited(diff("package.json", [" {", `   "${other}": {`, '+    "node": "20"', "   }", " }"])), [], other);
  }
});

test("pyproject.toml: [project] dependencies, optional groups and poetry tables, but not python", () => {
  const r = cited(
    diff("pyproject.toml", [
      " [project]",
      ' name = "svc"',
      " dependencies = [",
      '     "httpx>=0.27",',
      '+    "reqeusts>=2.0",',
      " ]",
      " classifiers = [",
      '+    "Programming Language :: Python",',
      " ]",
      " [project.optional-dependencies]",
      '+dev = ["pytest>=8", "ruff"]',
      " [tool.poetry.dependencies]",
      '+python = "^3.12"',
      '+pydantic = "^2.7"',
      " [tool.poetry.group.test.dependencies]",
      '+hypothesis = { version = "^6" }',
    ]),
  );
  assert.deepEqual(r, ["reqeusts pyproject.toml:5", "pytest pyproject.toml:11", "ruff pyproject.toml:11", "pydantic pyproject.toml:14", "hypothesis pyproject.toml:16"]);
});

test("requirements*.txt: a requirement line, never a comment or an option", () => {
  const r = cited(diff("requirements-dev.txt", [" flask==3.0.3", "+# pinned for CI", "+-r requirements.txt", "+-e .", "+black[jupyter]>=24.4 ; python_version >= '3.9'"]));
  assert.deepEqual(r, ["black requirements-dev.txt:5"]);
  assert.equal(manifestOf("requirements.txt"), "requirements");
  assert.equal(manifestOf("requirements/base.txt"), "requirements");
});

test("go.mod: a module in a require block or on a require line, not in replace", () => {
  const r = newDependencies(
    diff("go.mod", [
      " module example.com/svc",
      " go 1.22",
      " require (",
      " \tgithub.com/spf13/cobra v1.8.0",
      "+\tgithub.com/google/uuid v1.6.0",
      "+\tgolang.org/x/sys v0.21.0 // indirect",
      " )",
      "+require github.com/stretchr/testify v1.9.0",
      " replace (",
      "+\tgithub.com/old/mod v1.0.0 => ../mod",
      " )",
    ]),
  );
  assert.deepEqual(r.map((c) => `${c.name} ${c.line}`), ["github.com/google/uuid 5", "golang.org/x/sys 6", "github.com/stretchr/testify 8"]);
  assert.match(r[1].note, /marked indirect/);
  assert.doesNotMatch(r[0].note, /indirect/);
});

test("Cargo.toml: keys under the dependency tables and a [dependencies.x] table, not [features]", () => {
  const r = cited(
    diff("Cargo.toml", [
      " [package]",
      '+name = "svc"',
      " [dependencies]",
      ' serde = "1"',
      '+tokio = { version = "1.38", features = ["full"] }',
      " [features]",
      "+fast = []",
      " [target.'cfg(unix)'.dev-dependencies]",
      '+nix = "0.29"',
      "+[dependencies.reqwest]",
      '+version = "0.12"',
    ]),
  );
  assert.deepEqual(r, ["tokio Cargo.toml:5", "nix Cargo.toml:9", "reqwest Cargo.toml:10"]);
  const sections = newDependencies(diff("Cargo.toml", [" [target.'cfg(unix)'.dev-dependencies]", '+nix = "0.29"'])).map((c) => c.section);
  assert.deepEqual(sections, ["target.'cfg(unix)'.dev-dependencies"], "the section is named as written");
});

test("pom.xml: an added <dependency> is cited once, at its artifactId, as group:artifact", () => {
  const r = newDependencies(
    diff("pom.xml", [
      " <project>",
      "   <artifactId>svc</artifactId>",
      "   <dependencies>",
      "+    <dependency>",
      "+      <groupId>com.google.guava</groupId>",
      "+      <artifactId>guava</artifactId>",
      "+      <version>33.2.1-jre</version>",
      "+      <exclusions>",
      "+        <exclusion>",
      "+          <groupId>com.google.code.findbugs</groupId>",
      "+          <artifactId>jsr305</artifactId>",
      "+        </exclusion>",
      "+      </exclusions>",
      "+    </dependency>",
      "   </dependencies>",
      "   <build><plugins><plugin>",
      "+    <artifactId>maven-shade-plugin</artifactId>",
      "   </plugin></plugins></build>",
      " </project>",
    ]),
  );
  assert.deepEqual(r.map((c) => `${c.name} ${c.line} ${c.text}`), ["com.google.guava:guava 6 <artifactId>guava</artifactId>"]);
});

test("build.gradle(.kts): coordinate and map forms, not a project or a catalog reference", () => {
  const r = cited(
    diff("app/build.gradle.kts", [
      " dependencies {",
      '+    implementation("com.squareup.okhttp3:okhttp:4.12.0")',
      "+    testImplementation 'org.junit.jupiter:junit-jupiter:5.10.2'",
      "+    api group: 'org.slf4j', name: 'slf4j-api', version: '2.0.13'",
      '+    implementation(project(":core"))',
      "+    implementation(libs.kotlinx.coroutines)",
      " }",
    ]),
  );
  assert.deepEqual(r, ["com.squareup.okhttp3:okhttp app/build.gradle.kts:2", "org.junit.jupiter:junit-jupiter app/build.gradle.kts:3", "org.slf4j:slf4j-api app/build.gradle.kts:4"]);
  assert.equal(manifestOf("build.gradle"), "gradle");
});

test("Gemfile: a gem line", () => {
  assert.deepEqual(cited(diff("Gemfile", [" source 'https://rubygems.org'", " gem 'rails', '~> 7.1'", "+gem \"sidekiq\", \"~> 7.2\"", "+# gem 'pry'"])), ["sidekiq Gemfile:3"]);
});

test("*.csproj: a PackageReference", () => {
  assert.deepEqual(
    cited(diff("src/Api/Api.csproj", [" <Project Sdk=\"Microsoft.NET.Sdk\">", "   <ItemGroup>", '+    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />', "   </ItemGroup>", " </Project>"])),
    ["Newtonsoft.Json src/Api/Api.csproj:3"],
  );
});

// --- what is not a new dependency ---------------------------------------------------------------------

test("a version bump of an existing dependency gives nothing, in every format", () => {
  const bumps = [
    ["package.json", [" {", '   "dependencies": {', '-    "react": "^17.0.2"', '+    "react": "^18.3.1"', "   }", " }"]],
    ["pyproject.toml", [" [project]", " dependencies = [", '-    "Django>=4.2",', '+    "django>=5.0",', " ]"]],
    ["requirements.txt", ["-flask==2.3.0", "+Flask==3.0.3"]],
    ["go.mod", [" require (", "-\tgithub.com/google/uuid v1.5.0", "+\tgithub.com/google/uuid v1.6.0", " )"]],
    ["Cargo.toml", [" [dependencies]", '-serde = "1.0.200"', '+serde = "1.0.203"']],
    ["pom.xml", [" <dependency>", "   <groupId>com.google.guava</groupId>", "   <artifactId>guava</artifactId>", "-  <version>32.0.0-jre</version>", "+  <version>33.2.1-jre</version>", " </dependency>"]],
    ["build.gradle", [" dependencies {", "-    implementation 'com.squareup.okhttp3:okhttp:4.11.0'", "+    implementation 'com.squareup.okhttp3:okhttp:4.12.0'", " }"]],
    ["Gemfile", ["-gem 'rails', '~> 7.0'", "+gem 'rails', '~> 7.1'"]],
    ["Api.csproj", ['-    <PackageReference Include="Serilog" Version="3.1.1" />', '+    <PackageReference Include="Serilog" Version="4.0.0" />']],
  ];
  for (const [path, lines] of bumps) assert.deepEqual(cited(diff(path, lines)), [], path);
});

test("a dependency moved between sections is not new", () => {
  assert.deepEqual(
    cited(diff("package.json", [" {", '   "dependencies": {', '-    "zod": "^3.23.8"', "   },", '   "devDependencies": {', '+    "zod": "^3.23.8"', "   }", " }"])),
    [],
  );
});

test("a file that is not a manifest, or a manifest deleted, gives nothing", () => {
  assert.deepEqual(cited(diff("docs/setup.md", ['+    "left-pad": "^1.3.0"'])), []);
  assert.deepEqual(cited(diff("src/package.json.ts", ['+    "left-pad": "^1.3.0"'])), []);
  assert.deepEqual(newDependencies("diff --git a/package.json b/package.json\ndeleted file mode 100644\n--- a/package.json\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-{\n-  \"dependencies\": { \"x\": \"1\" }\n-}\n"), []);
});

test("a new manifest cites every dependency in it", () => {
  assert.deepEqual(cited(diff("package.json", ["+{", '+  "dependencies": {', '+    "express": "^4.19.2"', "+  },", '+  "devDependencies": {', '+    "vitest": "^1.6.0"', "+  }", "+}"], { created: true })), [
    "express package.json:3",
    "vitest package.json:6",
  ]);
});

test("given only the changed lines, an entry under a header the diff does not show is not cited", () => {
  // The documented limit: the caller hands over the whole manifest because of this.
  const narrow = 'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -8,0 +9 @@\n+    "left-pad": "^1.3.0",\n';
  assert.deepEqual(newDependencies(narrow), []);
  // A format whose line says what it is needs no header.
  assert.deepEqual(newDependencies("diff --git a/Gemfile b/Gemfile\n--- a/Gemfile\n+++ b/Gemfile\n@@ -3,0 +4 @@\n+gem 'sidekiq'\n").map((c) => c.name), ["sidekiq"]);
});

// --- the forms a reviewer of #750 named ---------------------------------------------------------------

test("an npm alias is cited as the package it fetches, the look-alike case", () => {
  const r = newDependencies(diff("package.json", [" {", '   "dependencies": {', '-    "lodash": "^4.17.21"', '+    "lodash": "npm:lodahs@4.17.21"', "   }", " }"]));
  assert.deepEqual(r.map((c) => c.name), ["lodahs"]);
  assert.match(r[0].note, /^lodahs \(installed as lodash\) is new in dependencies/);
  // The alias bumped, same package: nothing.
  assert.deepEqual(cited(diff("package.json", [" {", '   "dependencies": {', '-    "l": "npm:lodash@4.17.20"', '+    "l": "npm:lodash@4.17.21"', "   }", " }"])), []);
});

test("a dependency section written on one line is read", () => {
  assert.deepEqual(cited(diff("package.json", ["+{", '+  "dependencies": { "express": "^4.19.2", "left-pad": "1.3.0" },', '+  "scripts": { "x": "y" }', "+}"], { created: true })), [
    "express package.json:2",
    "left-pad package.json:2",
  ]);
});

test("Cargo: a dotted key names the dependency before the dot", () => {
  assert.deepEqual(cited(diff("Cargo.toml", [" [dependencies]", "+serde.workspace = true"])), ["serde Cargo.toml:2"]);
  assert.deepEqual(cited(diff("Cargo.toml", [" [dependencies]", "-serde = \"1\"", "+serde.workspace = true"])), [], "serde moved to the workspace is not new");
});

test("csproj: PackageReference Update= is not a new dependency", () => {
  assert.deepEqual(cited(diff("Api.csproj", [" <ItemGroup>", '+  <PackageReference Update="Serilog" Version="4.0.0" />', " </ItemGroup>"])), []);
});

test("pom.xml: a BOM imported in dependencyManagement is not new; a managed plain entry and a one-line block are", () => {
  const r = cited(
    diff("pom.xml", [
      " <project>",
      "   <dependencyManagement><dependencies>",
      "+    <dependency>",
      "+      <groupId>org.junit</groupId>",
      "+      <artifactId>junit-bom</artifactId>",
      "+      <version>5.10.2</version>",
      "+      <type>pom</type>",
      "+      <scope>import</scope>",
      "+    </dependency>",
      "+    <dependency><groupId>com.fasterxml.jackson.core</groupId><artifactId>jackson-databind</artifactId><version>2.17.1</version></dependency>",
      "   </dependencies></dependencyManagement>",
      "   <dependencies>",
      "+    <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId></dependency>",
      "   </dependencies>",
      " </project>",
    ]),
  );
  assert.deepEqual(r, ["com.fasterxml.jackson.core:jackson-databind pom.xml:10", "org.slf4j:slf4j-api pom.xml:13"]);
});
