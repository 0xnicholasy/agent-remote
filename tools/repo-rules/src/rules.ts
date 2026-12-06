/**
 * Repository rules that used to live only as prose in CONTRIBUTING.md and tasks/lessons.md.
 * Every function here is pure (text in, violations out) so the tests can feed it violating
 * input; `cli.ts` wires the functions to the tracked files and git history.
 */

export interface Violation {
  rule: string;
  file: string;
  line: number;
  message: string;
}

export interface SourceFile {
  path: string;
  text: string;
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

// Pictographs, flag halves and the emoji presentation selector. Plain arrows, box drawing and
// typographic symbols are not in these classes, so they stay allowed.
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]|\u{FE0F}/gu;

/** No emoji in code, docs, schemas or commit messages: some clients render them badly. */
export function findEmoji(file: SourceFile): Violation[] {
  return [...file.text.matchAll(EMOJI)].map((match) => ({
    rule: "no-emoji",
    file: file.path,
    line: lineOf(file.text, match.index),
    message: `emoji U+${match[0].codePointAt(0)?.toString(16).toUpperCase()}; use words instead`,
  }));
}

const TYPESCRIPT_FILE = /\.(c|m)?tsx?$/;
// Assembled from parts so this file does not contain the directives it bans.
const TYPE_DIRECTIVE = new RegExp(`@ts-${"(ignore|expect-error|nocheck)"}\\b`, "g");

/** A type error is fixed, never silenced with a compiler directive. */
export function findTypeSuppressions(file: SourceFile): Violation[] {
  if (!TYPESCRIPT_FILE.test(file.path)) return [];
  return [...file.text.matchAll(TYPE_DIRECTIVE)].map((match) => ({
    rule: "no-type-suppression",
    file: file.path,
    line: lineOf(file.text, match.index),
    message: `${match[0]} silences the compiler; fix the type instead`,
  }));
}

function pattern(file: SourceFile, rule: string, regex: RegExp, message: string): Violation[] {
  return [...file.text.matchAll(regex)].map((match) => ({
    rule,
    file: file.path,
    line: lineOf(file.text, match.index),
    message,
  }));
}

/**
 * watchOS 26.5 aborts at launch with a UINavigationBar assertion when a `.topBarTrailing`
 * ToolbarItem sits in a NavigationStack inside `TabView(.verticalPage)`, the app's root layout.
 */
export function findWatchToolbarPlacement(file: SourceFile): Violation[] {
  if (!file.path.startsWith("apps/watchos/Sources/") || !file.path.endsWith(".swift")) return [];
  return pattern(
    file,
    "watch-no-top-bar-trailing",
    /\.topBarTrailing\b/g,
    ".topBarTrailing crashes the Watch app at launch inside TabView(.verticalPage); put the control inline in the view",
  );
}

/**
 * Watch tests share one process, and SessionStore poll loops keep writing their cursor after a
 * test ends, so a test that touches the standard defaults leaks state into the next test.
 */
export function findSharedDefaultsInWatchTests(file: SourceFile): Violation[] {
  const inTests = file.path.startsWith("apps/watchos/Tests/") || file.path.startsWith("apps/watchos/UITests/");
  if (!inTests || !file.path.endsWith(".swift")) return [];
  return pattern(
    file,
    "watch-tests-inject-defaults",
    /UserDefaults\.standard\b/g,
    "Watch tests share UserDefaults.standard across tests; inject UserDefaults(suiteName:) per test",
  );
}

/**
 * The pairing vector is asserted as literals on both sides. Every `vector*` constant in the Swift
 * suite must appear verbatim in the TypeScript vector test, so editing one side alone fails here
 * even on a runner that cannot build the Swift package.
 */
export function findVectorDrift(swift: SourceFile, typescript: SourceFile): Violation[] {
  const constants = [...swift.text.matchAll(/^(?:private )?let (vector\w+) = (?:"([^"]+)"|(\d+))\s*$/gm)];
  const violations: Violation[] = [];
  if (constants.length === 0) {
    violations.push({
      rule: "signing-vector-shared",
      file: swift.path,
      line: 1,
      message: "no vector* constants found; the cross-language pairing vector is gone",
    });
  }
  for (const match of constants) {
    const literal = match[2] ?? match[3] ?? "";
    if (!typescript.text.includes(literal)) {
      violations.push({
        rule: "signing-vector-shared",
        file: swift.path,
        line: lineOf(swift.text, match.index),
        message: `${match[1]} = ${literal} is not asserted in ${typescript.path}; change both sides together`,
      });
    }
  }
  return violations;
}

/** The status line of an ADR: the first non-empty line under `## Status`, without a final period. */
export function adrStatus(markdown: string): string | undefined {
  const lines = markdown.split("\n");
  const heading = lines.findIndex((line) => line.trim() === "## Status");
  if (heading === -1) return undefined;
  const status = lines.slice(heading + 1).find((line) => line.trim() !== "");
  return status?.trim().replace(/\.$/, "");
}

/** ADR number to status, read from the table in docs/adr/README.md. Unwritten rows are skipped. */
export function adrIndexStatuses(readme: string): Map<string, string> {
  const statuses = new Map<string, string>();
  for (const match of readme.matchAll(/^\|\s*\[(\d{3})\]\([^)]+\)\s*\|[^|]*\|\s*([^|]+?)\s*\|\s*$/gm)) {
    statuses.set(match[1] ?? "", match[2] ?? "");
  }
  return statuses;
}

export function adrNumber(path: string): string | undefined {
  return /^docs\/adr\/(\d{3})-[^/]+\.md$/.exec(path)?.[1];
}

/** The ADR index table states the same status as each record's own Status section. */
export function findAdrIndexDrift(readme: SourceFile, adrs: SourceFile[]): Violation[] {
  const index = adrIndexStatuses(readme.text);
  const violations: Violation[] = [];
  for (const adr of adrs) {
    const number = adrNumber(adr.path);
    if (number === undefined) continue;
    const own = adrStatus(adr.text);
    const listed = index.get(number);
    if (own === undefined) {
      violations.push({ rule: "adr-index", file: adr.path, line: 1, message: "no ## Status section" });
    } else if (listed === undefined) {
      violations.push({ rule: "adr-index", file: readme.path, line: 1, message: `ADR ${number} is missing from the index table` });
    } else if (listed !== own) {
      violations.push({
        rule: "adr-index",
        file: readme.path,
        line: 1,
        message: `ADR ${number} is "${listed}" in the index but "${own}" in ${adr.path}`,
      });
    }
  }
  return violations;
}

function withoutStatusSection(markdown: string): string {
  return markdown.replace(/^## Status\n[\s\S]*?(?=^## )/m, "").trim();
}

/**
 * An accepted decision is never rewritten in place: a change gets a new ADR, and the old record's
 * Status section is the only part that may change (to point at its successor).
 */
export function findAcceptedAdrEdit(path: string, base: string, head: string | undefined): Violation[] {
  const status = adrStatus(base);
  if (status === undefined || !/^Accepted/i.test(status)) return [];
  const message =
    head === undefined
      ? "an accepted ADR was deleted; supersede it with a new ADR instead"
      : "an accepted ADR changed outside its Status section; write a new ADR that supersedes it";
  if (head !== undefined && withoutStatusSection(head) === withoutStatusSection(base)) return [];
  return [{ rule: "adr-accepted-immutable", file: path, line: 1, message }];
}

export interface Workspace {
  path: string;
  packageJson: string;
  tsconfig: string | undefined;
}

/**
 * Every workspace is strict and typechecked: `bun run typecheck` filters on a `typecheck` script,
 * so a workspace without one, or a .ts file outside every tsconfig include, is silently skipped.
 */
export function findWorkspaceGaps(workspaces: Workspace[], trackedTypeScript: string[]): Violation[] {
  const violations: Violation[] = [];
  const roots: string[] = [];
  for (const workspace of workspaces) {
    const manifest: { scripts?: Record<string, string> } = JSON.parse(workspace.packageJson);
    if (manifest.scripts?.typecheck === undefined) {
      violations.push({
        rule: "workspace-typechecked",
        file: `${workspace.path}/package.json`,
        line: 1,
        message: "no typecheck script, so bun run typecheck skips this workspace",
      });
    }
    if (workspace.tsconfig === undefined) {
      violations.push({ rule: "workspace-typechecked", file: `${workspace.path}/tsconfig.json`, line: 1, message: "missing tsconfig.json" });
      continue;
    }
    const config: { compilerOptions?: { strict?: boolean }; include?: string[] } = JSON.parse(workspace.tsconfig);
    if (config.compilerOptions?.strict !== true) {
      violations.push({ rule: "workspace-typechecked", file: `${workspace.path}/tsconfig.json`, line: 1, message: "compilerOptions.strict must be true" });
    }
    for (const include of config.include ?? []) roots.push(`${workspace.path}/${include.replace(/\/$/, "")}`);
  }
  for (const file of trackedTypeScript) {
    const covered = roots.some((root) => file === root || file.startsWith(`${root}/`));
    if (!covered) {
      violations.push({
        rule: "workspace-typechecked",
        file,
        line: 1,
        message: "not inside any workspace tsconfig include, so tsc never checks it",
      });
    }
  }
  return violations;
}
