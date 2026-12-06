/**
 * Runs every repository rule over the tracked files and the new, unignored ones not yet added.
 * With RULES_BASE set to a commit, it also checks the commits since that base (messages) and the
 * decided ADRs as they were at that base.
 *
 *   bun run rules                       # working tree only
 *   RULES_BASE=origin/main bun run rules
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import ts from "typescript";

import {
  adrNumber,
  findAcceptedAdrEdit,
  findAdrIndexDrift,
  findEmoji,
  findSharedDefaultsInWatchTests,
  findTypeSuppressions,
  findVectorDrift,
  findWatchToolbarPlacement,
  findWorkspaceGaps,
  type SourceFile,
  type Violation,
  type Workspace,
} from "./rules";

const SWIFT_VECTOR = "protocol/swift/Tests/AgentRemoteProtocolTests/RequestSigningTests.swift";
const TYPESCRIPT_VECTOR = "bridge/src/auth/vector.test.ts";
const ADR_INDEX = "docs/adr/README.md";

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function readText(root: string, path: string): string | undefined {
  const absolute = join(root, path);
  if (!existsSync(absolute)) return undefined;
  const bytes = readFileSync(absolute);
  if (bytes.includes(0)) return undefined;
  return bytes.toString("utf8");
}

/** The root package.json workspaces, with glob entries such as `tools/*` expanded. */
function workspacePaths(root: string): string[] {
  const manifest: { workspaces?: string[] } = JSON.parse(readText(root, "package.json") ?? "{}");
  return (manifest.workspaces ?? []).flatMap((entry) => {
    if (!entry.includes("*")) return [entry.replace(/\/$/, "")];
    const glob = new Bun.Glob(`${entry.replace(/\/$/, "")}/package.json`);
    return [...glob.scanSync({ cwd: root, onlyFiles: true })].map((manifestPath) => dirname(manifestPath)).sort();
  });
}

/** Each workspace's typecheck script and its tsconfig as tsc resolves it (JSONC, extends, globs). */
function readWorkspaces(root: string): Workspace[] {
  return workspacePaths(root).map((path) => {
    const manifest: { scripts?: Record<string, string> } = JSON.parse(readText(root, `${path}/package.json`) ?? "{}");
    const configPath = join(root, path, "tsconfig.json");
    const hasTypecheck = manifest.scripts?.typecheck !== undefined;
    if (!existsSync(configPath)) return { path, hasTypecheck, tsconfig: { error: "missing tsconfig.json" } };
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    if (read.error !== undefined) {
      return { path, hasTypecheck, tsconfig: { error: ts.flattenDiagnosticMessageText(read.error.messageText, " ") } };
    }
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(configPath));
    return {
      path,
      hasTypecheck,
      tsconfig: {
        strict: parsed.options.strict === true,
        fileNames: parsed.fileNames.map((file) => relative(root, file)),
      },
    };
  });
}

export function checkRepository(root: string, base: string | undefined): Violation[] {
  // Tracked files plus new ones not yet added (ignored files excluded), so a local run sees what
  // the next commit will contain.
  const paths = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
  const files: SourceFile[] = [];
  for (const path of paths) {
    const text = readText(root, path);
    if (text !== undefined) files.push({ path, text });
  }
  const byPath = new Map(files.map((file) => [file.path, file]));
  const violations: Violation[] = [];

  for (const file of files) {
    violations.push(
      ...findEmoji(file),
      ...findTypeSuppressions(file),
      ...findWatchToolbarPlacement(file),
      ...findSharedDefaultsInWatchTests(file),
    );
  }

  const swiftVector = byPath.get(SWIFT_VECTOR);
  const typescriptVector = byPath.get(TYPESCRIPT_VECTOR);
  if (swiftVector === undefined || typescriptVector === undefined) {
    violations.push({
      rule: "signing-vector-shared",
      file: swiftVector === undefined ? SWIFT_VECTOR : TYPESCRIPT_VECTOR,
      line: 1,
      message: "the cross-language pairing vector test is missing",
    });
  } else {
    violations.push(...findVectorDrift(swiftVector, typescriptVector));
  }

  const adrIndex = byPath.get(ADR_INDEX);
  const adrs = files.filter((file) => adrNumber(file.path) !== undefined);
  if (adrIndex !== undefined) violations.push(...findAdrIndexDrift(adrIndex, adrs));

  const typescriptPaths = paths.filter((path) => /\.(c|m)?tsx?$/.test(path));
  violations.push(...findWorkspaceGaps(readWorkspaces(root), typescriptPaths));

  if (base !== undefined) {
    const log = git(root, ["log", "--format=%H%x00%B%x1e", `${base}..HEAD`]);
    for (const entry of log.split("\x1e")) {
      const [sha, message] = entry.trim().split("\0");
      if (sha === undefined || message === undefined) continue;
      violations.push(...findEmoji({ path: `commit ${sha.slice(0, 12)} message`, text: message }));
    }
    const baseAdrs = git(root, ["ls-tree", "--name-only", base, "docs/adr/"]).split("\n");
    for (const path of baseAdrs.filter((entry) => adrNumber(entry) !== undefined)) {
      const before = git(root, ["show", `${base}:${path}`]);
      violations.push(...findAcceptedAdrEdit(path, before, byPath.get(path)?.text));
    }
  }

  return violations;
}

if (import.meta.main) {
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const base = process.env.RULES_BASE?.trim() || undefined;
  const violations = checkRepository(root, base);
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`);
  }
  if (violations.length > 0) {
    console.error(`\n${violations.length} repository rule violation(s).`);
    process.exit(1);
  }
  console.log(`Repository rules: clean${base === undefined ? "" : ` (commits and decided ADRs since ${base})`}.`);
}
