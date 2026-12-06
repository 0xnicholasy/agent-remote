import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
const directive = (name: string) => `// @ts-${name}`;

const adr = (status: string, body: string) => `# ADR 008: Pairing\n\n## Status\n\n${status}\n\nDecided 2026-09-20.\n\n## Context\n\n${body}\n`;

describe("no-emoji", () => {
  test("flags pictographs and flags with their line", () => {
    const found = findEmoji({ path: "docs/a.md", text: `fine\nship it ${ROCKET}\n${FLAG}` });
    expect(found.map((v) => v.line)).toEqual([2, 3, 3]);
  });

  test("allows arrows, dashes and box drawing", () => {
    expect(findEmoji({ path: "docs/a.md", text: "a → b — c ─│" })).toEqual([]);
  });
});

describe("no-type-suppression", () => {
  test("flags every compiler directive in TypeScript", () => {
    const text = ["ignore", "expect-error", "nocheck"].map(directive).join("\n");
    expect(findTypeSuppressions({ path: "bridge/src/x.ts", text })).toHaveLength(3);
  });

  test("ignores prose that mentions a directive", () => {
    expect(findTypeSuppressions({ path: "CONTRIBUTING.md", text: directive("ignore") })).toEqual([]);
  });
});

describe("Watch source rules", () => {
  const toolbar = "ToolbarItem(placement: .topBarTrailing) { Button(\"x\") {} }";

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
    text: 'private let vectorKeyId = "key_4217872d"\nprivate let vectorCode = 487\n',
  };

  test("passes when both sides assert the same literals", () => {
    const typescript = { path: "vector.test.ts", text: 'expect(id).toBe("key_4217872d");\nexpect(code).toBe(487);' };
    expect(findVectorDrift(swift, typescript)).toEqual([]);
  });

  test("fails when one side changes alone", () => {
    const typescript = { path: "vector.test.ts", text: 'expect(id).toBe("key_00000000");\nexpect(code).toBe(487);' };
    expect(findVectorDrift(swift, typescript).map((v) => v.line)).toEqual([1]);
  });

  test("fails when the Swift vector disappears", () => {
    expect(findVectorDrift({ path: "s.swift", text: "" }, { path: "t.ts", text: "" })).toHaveLength(1);
  });
});

describe("ADR rules", () => {
  test("reads the status line and the index table", () => {
    expect(adrStatus(adr("Accepted for v0.", "x"))).toBe("Accepted for v0");
    const index = adrIndexStatuses("| ADR | Title | Status |\n| --- | --- | --- |\n| [008](008-p.md) | Pairing | Accepted for v0 |\n| 005 | Runtime | Planned |\n");
    expect([...index]).toEqual([["008", "Accepted for v0"]]);
  });

  test("index and record must agree", () => {
    const readme = { path: "docs/adr/README.md", text: "| [008](008-p.md) | Pairing | Proposed |\n" };
    const record = { path: "docs/adr/008-p.md", text: adr("Accepted for v0.", "x") };
    expect(findAdrIndexDrift(readme, [record])).toHaveLength(1);
    expect(findAdrIndexDrift({ ...readme, text: "| [008](008-p.md) | Pairing | Accepted for v0 |\n" }, [record])).toEqual([]);
  });

  test("an accepted record may change only its Status section", () => {
    const base = adr("Accepted for v0.", "Bearer tokens were rejected.");
    expect(findAcceptedAdrEdit("docs/adr/008-p.md", base, adr("Superseded by ADR 011.", "Bearer tokens were rejected."))).toEqual([]);
    expect(findAcceptedAdrEdit("docs/adr/008-p.md", base, adr("Accepted for v0.", "Bearer tokens were chosen."))).toHaveLength(1);
    expect(findAcceptedAdrEdit("docs/adr/008-p.md", base, undefined)).toHaveLength(1);
  });

  test("a proposed record may still be refined", () => {
    const base = adr("Proposed.", "Draft.");
    expect(findAcceptedAdrEdit("docs/adr/001-p.md", base, adr("Proposed.", "Refined draft."))).toEqual([]);
  });
});

describe("workspace-typechecked", () => {
  const strict = JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] });
  const typed = JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } });

  test("a strict, typechecked workspace covering its files passes", () => {
    expect(findWorkspaceGaps([{ path: "bridge", packageJson: typed, tsconfig: strict }], ["bridge/src/a.ts"])).toEqual([]);
  });

  test("a missing typecheck script, loose config or uncovered file fails", () => {
    const loose = JSON.stringify({ compilerOptions: { strict: false }, include: ["src"] });
    const found = findWorkspaceGaps(
      [{ path: "bridge", packageJson: "{}", tsconfig: loose }],
      ["bridge/src/a.ts", "bridge/scripts/b.ts"],
    );
    expect(found.map((v) => v.message)).toEqual([
      "no typecheck script, so bun run typecheck skips this workspace",
      "compilerOptions.strict must be true",
      "not inside any workspace tsconfig include, so tsc never checks it",
    ]);
  });
});

describe("checkRepository", () => {
  test("the current tree is clean", () => {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    expect(checkRepository(root, undefined)).toEqual([]);
  });

  test("with a base it checks commit messages and accepted ADRs since that base", () => {
    const root = mkdtempSync(join(tmpdir(), "repo-rules-"));
    const run = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: root,
        encoding: "utf8",
      }).trim();
    run("init", "-q");
    mkdirSync(join(root, "docs/adr"), { recursive: true });
    writeFileSync(join(root, "docs/adr/008-p.md"), adr("Accepted for v0.", "Bearer tokens were rejected."));
    run("add", ".");
    run("commit", "-q", "-m", "docs: accept ADR 008");
    const base = run("rev-parse", "HEAD");

    writeFileSync(join(root, "docs/adr/008-p.md"), adr("Accepted for v0.", "Bearer tokens were chosen."));
    run("commit", "-q", "-am", `docs: rewrite ADR 008 ${ROCKET}`);

    const rules = checkRepository(root, base)
      .map((v) => v.rule)
      .filter((rule) => rule === "no-emoji" || rule === "adr-accepted-immutable");
    expect(rules.sort()).toEqual(["adr-accepted-immutable", "no-emoji"]);
  });
});
