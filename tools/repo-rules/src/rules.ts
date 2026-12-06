/**
 * Repository rules that used to live only as prose in CONTRIBUTING.md and tasks/lessons.md.
 * Every function here is pure (text in, violations out) so the tests can feed it violating
 * input; `cli.ts` wires the functions to the tracked files and git history.
 */
import { createHash } from "node:crypto";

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

function pattern(file: SourceFile, rule: string, regex: RegExp, message: (match: RegExpMatchArray) => string): Violation[] {
  return [...file.text.matchAll(regex)].map((match) => ({
    rule,
    file: file.path,
    line: lineOf(file.text, match.index ?? 0),
    message: message(match),
  }));
}

// Characters that render as emoji: default-emoji-presentation pictographs (this includes flag
// halves), skin-tone modifiers, the U+FE0F selector that turns a text symbol into an emoji, and
// the pictographs of the Miscellaneous Symbols and Dingbats blocks (warning sign, heavy check
// mark, heart), which many clients draw as emoji even without the selector. Letterlike symbols
// (copyright, trademark, information), arrows, geometric shapes and box drawing stay allowed.
const EMOJI = /\p{Emoji_Presentation}|\p{Emoji_Modifier}|\u{FE0F}|(?=[\u{2600}-\u{27BF}])\p{Extended_Pictographic}/gu;

/** No emoji in code, docs, schemas or commit messages: some clients render them badly. */
export function findEmoji(file: SourceFile): Violation[] {
  return pattern(
    file,
    "no-emoji",
    EMOJI,
    (match) => `emoji U+${match[0].codePointAt(0)?.toString(16).toUpperCase()}; use words instead`,
  );
}

const TYPESCRIPT_FILE = /\.(c|m)?tsx?$/;
// Assembled from parts so this file does not contain the directives it bans.
const TYPE_DIRECTIVE = new RegExp(`@ts-${"(ignore|expect-error|nocheck)"}\\b`, "g");
// A Biome suppression that would switch off the rules backing "no any, no silenced type error":
// the two rules by name, or a whole group that contains them.
const TYPE_RULE_SUPPRESSION = new RegExp(
  `${"biome"}-ignore(?:-all|-start)?\\s+lint(?:/suspicious(?:/(?:noExplicitAny|noTsIgnore))?)?(?=[\\s:(])`,
  "g",
);

/** A type error is fixed, never silenced with a compiler directive or a lint suppression. */
export function findTypeSuppressions(file: SourceFile): Violation[] {
  if (!TYPESCRIPT_FILE.test(file.path)) return [];
  return [
    ...pattern(file, "no-type-suppression", TYPE_DIRECTIVE, (match) => `${match[0]} silences the compiler; fix the type instead`),
    ...pattern(
      file,
      "no-type-suppression",
      TYPE_RULE_SUPPRESSION,
      (match) => `${match[0]} switches off the any/ts-ignore lint; fix the type instead`,
    ),
  ];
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
    () => ".topBarTrailing crashes the Watch app at launch inside TabView(.verticalPage); put the control inline in the view",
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
    () => "Watch tests share UserDefaults.standard across tests; inject UserDefaults(suiteName:) per test",
  );
}

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const EMPTY_DIGEST = sha256Hex("");

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether the TypeScript test states `value` as a literal outside a comment. */
function assertsLiteral(typescript: string, value: string, quoted: boolean): boolean {
  const needle = quoted ? new RegExp(`["'\`]${escapeRegExp(value)}["'\`]`) : new RegExp(`(?<![\\w.])${escapeRegExp(value)}(?![\\w.])`);
  return typescript.split("\n").some((line) => {
    const code = line.trimStart();
    if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return false;
    return needle.test(line);
  });
}

/** What the TypeScript side must state for one Swift `vector*` constant, or why it is unreadable. */
function expectedForms(expression: string): { forms: Array<{ value: string; quoted: boolean }> } | { unreadable: true } {
  const literal = /^"([^"\\]*)"$/.exec(expression);
  if (literal) return { forms: [{ value: literal[1] ?? "", quoted: true }] };
  if (/^\d+$/.test(expression)) return { forms: [{ value: expression, quoted: false }] };
  const repeated = /^String\(repeating: "([^"]*)", count: (\d+)\)$/.exec(expression);
  if (repeated) {
    const [, unit = "", count = "0"] = repeated;
    return {
      forms: [
        { value: unit.repeat(Number(count)), quoted: true },
        { value: `"${unit}".repeat(${count})`, quoted: false },
      ],
    };
  }
  // A request body: the TypeScript vector carries it, or the SHA-256 the signing string uses.
  const body = /^Data\((?:#"(.*)"#|"([^"\\]*)")\.utf8\)$/.exec(expression);
  if (body) {
    const raw = body[1] ?? body[2] ?? "";
    return {
      forms: [
        { value: raw, quoted: true },
        { value: sha256Hex(raw), quoted: true },
      ],
    };
  }
  return { unreadable: true };
}

/** The `@Test` blocks of a Swift file, each running from its `@Test` to the next one. */
function swiftTestBlocks(text: string): Array<{ start: number; body: string }> {
  const starts = [...text.matchAll(/^[ \t]*@Test\b/gm)].map((match) => match.index ?? 0);
  return starts.map((start, i) => ({ start, body: text.slice(start, starts[i + 1] ?? text.length) }));
}

/** A declaration's value without a trailing `// comment` (a `//` inside a string literal stays). */
function withoutTrailingComment(expression: string): string {
  return /^(.*?)\s*\/\/[^"]*$/.exec(expression)?.[1] ?? expression;
}

/**
 * The pairing and request-signing vectors are asserted as literals on both sides. Every Swift
 * `vector*` constant, and every 64-character hex digest that a test using those constants
 * expects, must be stated in the TypeScript vector test, so editing one side alone fails here
 * even on a runner that cannot build the Swift package. A constant this rule cannot read is
 * itself a violation. Tests that do not touch the vector may use any fixture digest.
 */
export function findVectorDrift(swift: SourceFile, typescript: SourceFile): Violation[] {
  const violations: Violation[] = [];
  const declarations = [
    ...swift.text.matchAll(/^[ \t]*(?:(?:private|fileprivate|static)\s+)*let\s+(vector\w+)\s*(?::[^=]+)?=\s*(.+?)\s*$/gm),
  ];
  const report = (index: number, message: string) =>
    violations.push({ rule: "signing-vector-shared", file: swift.path, line: lineOf(swift.text, index), message });

  if (declarations.length === 0) report(0, "no vector* constants found; the cross-language vector is gone");
  for (const match of declarations) {
    const [, name = "", declared = ""] = match;
    const expression = withoutTrailingComment(declared);
    const expected = expectedForms(expression);
    if ("unreadable" in expected) {
      report(match.index ?? 0, `${name} = ${expression} is a form this rule cannot read; use a literal or extend tools/repo-rules`);
    } else if (!expected.forms.some((form) => assertsLiteral(typescript.text, form.value, form.quoted))) {
      report(match.index ?? 0, `${name} = ${expression} is not stated in ${typescript.path}; change both sides together`);
    }
  }
  for (const block of swiftTestBlocks(swift.text)) {
    if (!/\bvector[A-Z]\w*/.test(block.body)) continue;
    for (const match of block.body.matchAll(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g)) {
      if (match[0] === EMPTY_DIGEST) continue; // SHA-256 of empty input: a universal constant, not part of the vector
      if (!assertsLiteral(typescript.text, match[0], true)) {
        const index = block.start + (match.index ?? 0);
        report(index, `digest ${match[0].slice(0, 12)}... is not stated in ${typescript.path}; change both sides together`);
      }
    }
  }
  return violations;
}

const STATUS_HEADING = /^## Status[ \t]*$/m;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function normalizeStatus(status: string): string {
  return status.trim().replace(/\.$/, "");
}

/** The status line of an ADR: the first non-empty line under `## Status`, without a final period. */
export function adrStatus(markdown: string): string | undefined {
  const lines = normalizeNewlines(markdown).split("\n");
  const heading = lines.findIndex((line) => STATUS_HEADING.test(line));
  if (heading === -1) return undefined;
  const status = lines.slice(heading + 1).find((line) => line.trim() !== "");
  return status === undefined || status.startsWith("#") ? undefined : normalizeStatus(status);
}

/** ADR number to its status cells in docs/adr/README.md. Unwritten (unlinked) rows are skipped. */
export function adrIndexStatuses(readme: string): Map<string, string[]> {
  const statuses = new Map<string, string[]>();
  for (const match of normalizeNewlines(readme).matchAll(/^\|\s*\[(\d{3})\]\([^)]+\)\s*\|[^|]*\|\s*([^|]+?)\s*\|\s*$/gm)) {
    const number = match[1] ?? "";
    statuses.set(number, [...(statuses.get(number) ?? []), normalizeStatus(match[2] ?? "")]);
  }
  return statuses;
}

export function adrNumber(path: string): string | undefined {
  return /^docs\/adr\/(\d{3})-[^/]+\.md$/.exec(path)?.[1];
}

/** The ADR index lists every record once, with the same status as the record's own Status section. */
export function findAdrIndexDrift(readme: SourceFile, adrs: SourceFile[]): Violation[] {
  const index = adrIndexStatuses(readme.text);
  const violations: Violation[] = [];
  const add = (file: string, message: string) => violations.push({ rule: "adr-index", file, line: 1, message });
  const numbers = new Set<string>();
  for (const adr of adrs) {
    const number = adrNumber(adr.path);
    if (number === undefined) continue;
    numbers.add(number);
    const own = adrStatus(adr.text);
    const listed = index.get(number) ?? [];
    if (own === undefined) add(adr.path, "no ## Status section with a status line");
    else if (listed.length === 0) add(readme.path, `ADR ${number} is missing from the index table`);
    else if (listed.length > 1) add(readme.path, `ADR ${number} has ${listed.length} rows in the index table`);
    else if (listed[0] !== own) add(readme.path, `ADR ${number} is "${listed[0]}" in the index but "${own}" in ${adr.path}`);
  }
  for (const number of index.keys()) {
    if (!numbers.has(number)) add(readme.path, `the index links ADR ${number}, but there is no docs/adr/${number}-*.md`);
  }
  return violations;
}

/** The record with its status line blanked out, so two versions can be compared around it. */
function withoutStatusLine(markdown: string): string {
  const lines = normalizeNewlines(markdown).split("\n");
  const heading = lines.findIndex((line) => STATUS_HEADING.test(line));
  if (heading !== -1) {
    const offset = lines.slice(heading + 1).findIndex((line) => line.trim() !== "");
    if (offset !== -1) lines[heading + 1 + offset] = "<status>";
  }
  return lines.join("\n").trim();
}

/**
 * A decided record (accepted, superseded or deprecated) is never rewritten in place: a change
 * gets a new ADR. The only edit it takes is its status line changing to say it was superseded
 * or deprecated, and that stays true after it has been superseded or deprecated.
 */
export function findAcceptedAdrEdit(path: string, base: string, head: string | undefined): Violation[] {
  const before = adrStatus(base);
  if (before === undefined || !/^(Accepted|Superseded|Deprecated)\b/i.test(before)) return [];
  const violation = (message: string) => [{ rule: "adr-accepted-immutable", file: path, line: 1, message }];
  if (head === undefined) return violation("a decided ADR was deleted; supersede it with a new ADR instead");
  if (withoutStatusLine(head) !== withoutStatusLine(base)) {
    return violation("a decided ADR changed outside its status line; write a new ADR that supersedes it");
  }
  const after = adrStatus(head);
  if (after !== before && (after === undefined || !/^(Superseded|Deprecated)\b/i.test(after))) {
    return violation(`a decided ADR's status may only change to "Superseded by ..." or "Deprecated", not "${after ?? ""}"`);
  }
  return [];
}

export interface Workspace {
  path: string;
  /** Whether package.json has a `typecheck` script. */
  hasTypecheck: boolean;
  /** The workspace's tsconfig as TypeScript resolves it, or why it could not be read. */
  tsconfig: { strict: boolean; fileNames: string[] } | { error: string };
}

/**
 * Every workspace is strict and typechecked: `bun run typecheck` filters on a `typecheck` script,
 * so a workspace without one, or a .ts file outside every tsconfig's file list, is silently skipped.
 * `fileNames` are repository-relative, as TypeScript expands include, exclude, files and extends.
 */
export function findWorkspaceGaps(workspaces: Workspace[], trackedTypeScript: string[]): Violation[] {
  const violations: Violation[] = [];
  const add = (file: string, message: string) => violations.push({ rule: "workspace-typechecked", file, line: 1, message });
  const covered = new Set<string>();
  for (const workspace of workspaces) {
    if (!workspace.hasTypecheck) add(`${workspace.path}/package.json`, "no typecheck script, so bun run typecheck skips this workspace");
    if ("error" in workspace.tsconfig) {
      add(`${workspace.path}/tsconfig.json`, workspace.tsconfig.error);
      continue;
    }
    if (!workspace.tsconfig.strict) add(`${workspace.path}/tsconfig.json`, "compilerOptions.strict must be true");
    for (const file of workspace.tsconfig.fileNames) covered.add(file);
  }
  for (const file of trackedTypeScript) {
    if (!covered.has(file)) add(file, "not in any workspace tsconfig's file list, so tsc never checks it");
  }
  return violations;
}
