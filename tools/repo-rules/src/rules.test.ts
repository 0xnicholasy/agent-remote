import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkRepository } from "./cli";
import {
  adrIndexStatuses,
  adrStatus,
  findAcceptedAdrEdit,
  findAdrIndexDrift,
  findEmoji,
  findSharedDefaultsInWatchTests,
  findTypeSuppressions,
  findVectorDrift,
  findWatchToolbarPlacement,
  findWorkspaceGaps,
} from "./rules";

// Violating inputs are assembled at runtime so this file never contains what the rules ban.
const ROCKET = String.fromCodePoint(0x1f680);
const FLAG = String.fromCodePoint(0x1f1fa, 0x1f1f8);
const WARNING_SIGN = String.fromCodePoint(0x26a0);
const WARNING_EMOJI = `${WARNING_SIGN}${String.fromCodePoint(0xfe0f)}`;
const HEAVY_CHECK = String.fromCodePoint(0x2714);
const HEART = String.fromCodePoint(0x2764);
const SKIN_TONE = String.fromCodePoint(0x1f3fb);
const directive = (name: string) => `// @ts-${name}`;
const suppression = (rule: string) => `// ${"biome"}-ignore ${rule}: reason`;

const adr = (status: string, body: string) => `# ADR 008: Pairing\n\n## Status\n\n${status}\n\nDecided 2026-09-20.\n\n## Context\n\n${body}\n`;

function gitRepo(files: Record<string, string>): { root: string; run: (...args: string[]) => string } {
  const root = mkdtempSync(join(tmpdir(), "repo-rules-"));
  const run = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root, encoding: "utf8" }).trim();
  run("init", "-q");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  run("add", ".");
  run("commit", "-q", "-m", "chore: initial");
  return { root, run };
}

describe("no-emoji", () => {
  test("flags emoji-presentation pictographs, flags, skin tones and the emoji selector", () => {
    const found = findEmoji({ path: "docs/a.md", text: `fine\nship it ${ROCKET}\n${FLAG}\n${WARNING_EMOJI} ${SKIN_TONE}` });
    expect(found.map((v) => v.line)).toEqual([2, 3, 3, 4, 4, 4]);
  });

  test("flags dingbat pictographs that clients draw as emoji even without the selector", () => {
    const found = findEmoji({ path: "docs/a.md", text: `${WARNING_SIGN} careful\ndone ${HEAVY_CHECK}\n${HEART}` });
    expect(found.map((v) => v.line)).toEqual([1, 2, 3]);
  });

  test("allows text symbols: copyright, trademark, information, arrows, dashes, shapes, box drawing", () => {
    const text = String.fromCodePoint(0xa9, 0x20, 0x2122, 0x20, 0x2139, 0x20, 0x2192, 0x20, 0x2194, 0x20, 0x2014, 0x20, 0x25b6, 0x20, 0x2500, 0x2502, 0x20, 0x2713);
    expect(findEmoji({ path: "LICENSE", text })).toEqual([]);
  });
});

describe("no-type-suppression", () => {
  test("flags every compiler directive in TypeScript", () => {
    const text = ["ignore", "expect-error", "nocheck"].map(directive).join("\n");
    expect(findTypeSuppressions({ path: "bridge/src/x.ts", text })).toHaveLength(3);
  });

  test("flags Biome suppressions that switch off the any or ts-ignore rules", () => {
    const text = ["lint/suspicious/noExplicitAny", "lint/suspicious/noTsIgnore", "lint/suspicious", "lint"].map(suppression).join("\n");
    expect(findTypeSuppressions({ path: "bridge/src/x.ts", text })).toHaveLength(4);
  });

  test("allows other reasoned suppressions and prose that mentions a directive", () => {
    expect(findTypeSuppressions({ path: "bridge/src/x.ts", text: suppression("lint/correctness/useYield") })).toEqual([]);
    expect(findTypeSuppressions({ path: "bridge/src/x.ts", text: suppression("lint/suspicious/noDoubleEquals") })).toEqual([]);
    expect(findTypeSuppressions({ path: "CONTRIBUTING.md", text: directive("ignore") })).toEqual([]);
  });
});

describe("Watch source rules", () => {
  const toolbar = 'ToolbarItem(placement: .topBarTrailing) { Button("x") {} }';

  test(".topBarTrailing is banned in Watch sources only", () => {
    expect(findWatchToolbarPlacement({ path: "apps/watchos/Sources/V.swift", text: toolbar })).toHaveLength(1);
    expect(findWatchToolbarPlacement({ path: "apps/ios/Sources/V.swift", text: toolbar })).toEqual([]);
  });

  test("Watch tests may not touch the shared defaults; sources may", () => {
    const text = "let d = UserDefaults.standard";
    expect(findSharedDefaultsInWatchTests({ path: "apps/watchos/Tests/T.swift", text })).toHaveLength(1);
    expect(findSharedDefaultsInWatchTests({ path: "apps/watchos/UITests/T.swift", text })).toHaveLength(1);
    expect(findSharedDefaultsInWatchTests({ path: "apps/watchos/Sources/S.swift", text })).toEqual([]);
  });
});

describe("signing-vector-shared", () => {
  const swift = {
    path: "RequestSigningTests.swift",
    text: [
      'private let vectorKeyId = "key_4217872d"',
      "private let vectorCode = 487",
      'private let vectorScalarHex = String(repeating: "11", count: 32)',
      "struct S {",
      '    private static let vectorBody = Data(#"{"a":1}"#.utf8)',
      "}",
      '#expect(RequestSigning.bodySHA256(nil) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")',
    ].join("\n"),
  };
  const typescript = [
    'expect(keyId).toBe("key_4217872d");',
    "expect(code).toBe(487);",
    'const key = privateKeyFromRawScalar("11".repeat(32));',
    'const bodySha256 = "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862";',
  ].join("\n");

  test("passes when both sides state the same values, bodies by their SHA-256", () => {
    expect(findVectorDrift(swift, { path: "vector.test.ts", text: typescript })).toEqual([]);
  });

  test("fails when one side changes alone, including indented static constants", () => {
    const changed = typescript.replace("key_4217872d", "key_00000000").replace("015abd7f", "015abd70");
    expect(findVectorDrift(swift, { path: "vector.test.ts", text: changed }).map((v) => v.line)).toEqual([1, 5]);
  });

  test("a value mentioned only in a comment does not count", () => {
    const commented = typescript.replace("expect(code).toBe(487);", "// the code is 487");
    expect(findVectorDrift(swift, { path: "vector.test.ts", text: commented }).map((v) => v.line)).toEqual([2]);
  });

  test("a digest expected by a test that uses the vector must be stated too", () => {
    const test = `@Test func signs() {\n    let body = vectorBody\n    let expected = """\n    v1\n    ${"ab".repeat(32)}\n    """\n}`;
    const withDigest = { ...swift, text: `${swift.text}\n${test}` };
    expect(findVectorDrift(withDigest, { path: "vector.test.ts", text: typescript }).map((v) => v.line)).toEqual([12]);
  });

  test("a test that does not use the vector may use any fixture digest", () => {
    const test = `@Test func hashesFixture() {\n    #expect(hash(fixture) == "${"cd".repeat(32)}")\n}`;
    const withFixture = { ...swift, text: `${swift.text}\n${test}` };
    expect(findVectorDrift(withFixture, { path: "vector.test.ts", text: typescript })).toEqual([]);
  });

  test("a trailing comment on a vector constant is ignored, a // inside the literal is not", () => {
    const commented = { ...swift, text: swift.text.replace('"key_4217872d"', '"key_4217872d" // the documented key id') };
    expect(findVectorDrift(commented, { path: "vector.test.ts", text: typescript })).toEqual([]);
    const url = { path: "s.swift", text: 'private let vectorUrl = "https://bridge.local/v1"' };
    expect(findVectorDrift(url, { path: "t.ts", text: 'expect(url).toBe("https://bridge.local/v1");' })).toEqual([]);
  });

  test("a vector constant the rule cannot read fails instead of being skipped", () => {
    const opaque = { path: "s.swift", text: "private let vectorKey = makeKey()" };
    expect(findVectorDrift(opaque, { path: "t.ts", text: "" })[0]?.message).toContain("cannot read");
  });

  test("fails when the Swift vector disappears", () => {
    expect(findVectorDrift({ path: "s.swift", text: "" }, { path: "t.ts", text: "" })).toHaveLength(1);
  });
});

describe("ADR rules", () => {
  test("reads the status line and the index table", () => {
    expect(adrStatus(adr("Accepted for v0.", "x"))).toBe("Accepted for v0");
    expect(adrStatus(adr("Accepted for v0.", "x").replace(/\n/g, "\r\n"))).toBe("Accepted for v0");
    const index = adrIndexStatuses("| ADR | Title | Status |\n| --- | --- | --- |\n| [008](008-p.md) | Pairing | Accepted for v0. |\n| 005 | Runtime | Planned |\n");
    expect([...index]).toEqual([["008", ["Accepted for v0"]]]);
  });

  test("index and records must agree, once each, both ways", () => {
    const record = { path: "docs/adr/008-p.md", text: adr("Accepted for v0.", "x") };
    const row = (status: string) => `| [008](008-p.md) | Pairing | ${status} |\n`;
    const readme = (text: string) => ({ path: "docs/adr/README.md", text });
    expect(findAdrIndexDrift(readme(row("Accepted for v0")), [record])).toEqual([]);
    expect(findAdrIndexDrift(readme(row("Proposed")), [record])).toHaveLength(1);
    expect(findAdrIndexDrift(readme(row("Accepted for v0") + row("Accepted for v0")), [record])).toHaveLength(1);
    expect(findAdrIndexDrift(readme(`${row("Accepted for v0")}| [011](011-x.md) | Next | Proposed |\n`), [record])).toHaveLength(1);
  });

  test("an accepted record may only change its status line to superseded or deprecated", () => {
    const base = adr("Accepted for v0.", "Bearer tokens were rejected.");
    const path = "docs/adr/008-p.md";
    expect(findAcceptedAdrEdit(path, base, adr("Superseded by ADR 011.", "Bearer tokens were rejected."))).toEqual([]);
    expect(findAcceptedAdrEdit(path, base, adr("Accepted for v0.", "Bearer tokens were chosen."))).toHaveLength(1);
    expect(findAcceptedAdrEdit(path, base, adr("Rejected.", "Bearer tokens were rejected."))).toHaveLength(1);
    expect(findAcceptedAdrEdit(path, base, undefined)).toHaveLength(1);
  });

  test("new decision text cannot hide inside the Status section", () => {
    const base = adr("Accepted for v0.", "Bearer tokens were rejected.");
    const head = base.replace("Decided 2026-09-20.", "Decided 2026-09-20.\n\nWe now also accept bearer tokens.");
    expect(findAcceptedAdrEdit("docs/adr/008-p.md", base, head)).toHaveLength(1);
  });

  test("a Status section at the end of the file and CRLF line endings still compare", () => {
    const base = "# ADR 008\n\n## Context\n\nx\n\n## Status\n\nAccepted for v0.\n";
    expect(findAcceptedAdrEdit("docs/adr/008-p.md", base, base.replace("Accepted for v0.", "Superseded by ADR 011."))).toEqual([]);
    expect(findAcceptedAdrEdit("docs/adr/008-p.md", base, base.replace(/\n/g, "\r\n"))).toEqual([]);
  });

  test("a superseded or deprecated record stays frozen", () => {
    const path = "docs/adr/008-p.md";
    const superseded = adr("Superseded by ADR 011.", "Bearer tokens were rejected.");
    expect(findAcceptedAdrEdit(path, superseded, adr("Superseded by ADR 011.", "Bearer tokens were chosen."))).toHaveLength(1);
    expect(findAcceptedAdrEdit(path, superseded, adr("Accepted for v0.", "Bearer tokens were rejected."))).toHaveLength(1);
    const deprecated = adr("Deprecated.", "Bearer tokens were rejected.");
    expect(findAcceptedAdrEdit(path, deprecated, adr("Deprecated.", "Bearer tokens were chosen."))).toHaveLength(1);
  });

  test("a proposed record may still be refined", () => {
    expect(findAcceptedAdrEdit("docs/adr/001-p.md", adr("Proposed.", "Draft."), adr("Proposed.", "Refined draft."))).toEqual([]);
  });
});

describe("workspace-typechecked", () => {
  const strict = { strict: true, fileNames: ["bridge/src/a.ts"] };

  test("a strict, typechecked workspace covering its files passes", () => {
    expect(findWorkspaceGaps([{ path: "bridge", hasTypecheck: true, tsconfig: strict }], ["bridge/src/a.ts"])).toEqual([]);
  });

  test("a missing typecheck script, loose or unreadable config, or uncovered file fails", () => {
    const found = findWorkspaceGaps(
      [
        { path: "bridge", hasTypecheck: false, tsconfig: { ...strict, strict: false } },
        { path: "tools", hasTypecheck: true, tsconfig: { error: "missing tsconfig.json" } },
      ],
      ["bridge/src/a.ts", "bridge/scripts/b.ts"],
    );
    expect(found.map((v) => v.message)).toEqual([
      "no typecheck script, so bun run typecheck skips this workspace",
      "compilerOptions.strict must be true",
      "missing tsconfig.json",
      "not in any workspace tsconfig's file list, so tsc never checks it",
    ]);
  });
});

describe("checkRepository", () => {
  test("the current tree is clean", () => {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    expect(checkRepository(root, undefined)).toEqual([]);
  });

  test("resolves workspace globs and tsconfigs the way tsc does (JSONC, include globs, exclude)", () => {
    const { root } = gitRepo({
      "package.json": JSON.stringify({ workspaces: ["pkgs/*"] }),
      "pkgs/a/package.json": JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }),
      "pkgs/a/tsconfig.json": '{\n  // comments and trailing commas are valid here\n  "compilerOptions": { "strict": true, },\n  "include": ["src/**/*.ts"],\n  "exclude": ["src/hidden"],\n}\n',
      "pkgs/a/src/x.ts": "export const x = 1;\n",
      "pkgs/a/src/hidden/y.ts": "export const y = 1;\n",
    });
    const gaps = checkRepository(root, undefined).filter((v) => v.rule === "workspace-typechecked");
    expect(gaps.map((v) => v.file)).toEqual(["pkgs/a/src/hidden/y.ts"]);
  });

  test("a new ADR counts before it is added, so superseding passes locally", () => {
    const row = (number: string, slug: string, status: string) => `| [${number}](${number}-${slug}.md) | T | ${status} |\n`;
    const { root } = gitRepo({
      "docs/adr/README.md": row("008", "p", "Accepted for v0"),
      "docs/adr/008-p.md": adr("Accepted for v0.", "Bearer tokens were rejected."),
    });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    writeFileSync(join(root, "docs/adr/008-p.md"), adr("Superseded by ADR 011.", "Bearer tokens were rejected."));
    writeFileSync(join(root, "docs/adr/011-q.md"), adr("Accepted for v0.", "Bearer tokens are rejected again."));
    writeFileSync(join(root, "docs/adr/README.md"), row("008", "p", "Superseded by ADR 011") + row("011", "q", "Accepted for v0"));
    expect(checkRepository(root, base).filter((v) => v.rule.startsWith("adr-"))).toEqual([]);
  });

  test("with a base it checks commit messages and accepted ADRs since that base", () => {
    const { root, run } = gitRepo({ "docs/adr/008-p.md": adr("Accepted for v0.", "Bearer tokens were rejected.") });
    const base = run("rev-parse", "HEAD");
    writeFileSync(join(root, "docs/adr/008-p.md"), adr("Accepted for v0.", "Bearer tokens were chosen."));
    run("commit", "-q", "-am", `docs: rewrite ADR 008 ${ROCKET}`);

    const rules = checkRepository(root, base)
      .map((v) => v.rule)
      .filter((rule) => rule === "no-emoji" || rule === "adr-accepted-immutable");
    expect(rules.sort()).toEqual(["adr-accepted-immutable", "no-emoji"]);
  });
});
