# Plan — open issues from `.scratch/issues.json`

Four issues. #3 (footers below plots) is deferred at the user's request.

| # | Issue | Work package |
|---|---|---|
| 1 | Compare with Revision: show first line of commit message and an abbreviated commit | A |
| 4 | Comparing two files with the same name fails ("names must be unique") | A |
| 5 | Don't preview the generated layout, render directly; confirm only above 1000; open in Excel directly (setting) | B |
| 2 | Export a file's or folder's full git history into a workbook, a column per commit | C |
| 3 | ~~Footer file below the plot~~ | deferred |

## Order and parallelism

- **Phase 1:** A and B run in parallel, each in its own git worktree. They share
  no source files. Both add to `CHANGELOG.md` and `docs/decisions.md`, and those
  conflicts get resolved by hand when merging.
- **Phase 2:** C, after A is merged. C uses A's commit-label helper and the
  comparison plumbing.

Every package finishes with `npm run verify` green. Each one adds its tests,
an `## Unreleased` entry in `packages/extension/CHANGELOG.md` (no such heading
exists yet; `tools/release.mjs` looks for one), and a line in
`docs/decisions.md` for any decision it makes.

---

## A — Better column names in comparisons (#1, #4)

### #4: two files with the same name

**Cause.** `generateComparison` and `generateFolderComparison`
(`packages/core/src/build/generateLayout.ts`) name the columns with
`path.basename(first)` and `path.basename(second)`. When `run-1/fit.pdf` is
compared with `run-2/fit.pdf`, two columns share a name, and `parseLayout`
rejects the layout ("Column names must be unique"). The same thing happens
with two folders that have the same name.

**Fix.** When comparing two paths (not a revision), name the columns with the
existing `distinctLabels([first, second])`. Lay Out Side by Side already uses
it. It grows a name leftwards a folder at a time until the two differ, so
`run-1/fit.pdf` and `run-2/fit.pdf` become exactly that. The issue asks for
"everything from the common root". `distinctLabels` gives the shortest
distinguishing suffix instead, which usually comes to the same thing. It keeps
compare consistent with side-by-side and reuses tested code. Note this
deviation in the decisions line.

- Both `diff(\`A\`, \`B\`)` cells and `Only in …` captions take the new labels.
- Comparing a path with itself still works: `distinctLabels` adds `(2)`.
- Tests in `packages/core/test/generate.test.ts`: two same-named files in
  different folders give distinct columns, and the layout survives a
  `formatLayout` → `parseLayout` round trip with no diagnostics. Same for two
  same-named folders.

### #1: abbreviated commit and subject in Compare with Revision

Today `compareWithRevisionCommand` (`packages/extension/src/commands/compare.ts`)
passes the full 40-character hash. It ends up in `::commit <hash>` on every
cell and in the column header `fit.pdf at <hash>`.

- **Abbreviate to 12 characters** for `::commit` and the label. That is short
  enough to read and long enough to stay unique in practice, and `git show`
  accepts it. Put this in one helper, e.g. `abbreviateCommit(hash)` in
  `core/src/build/generateLayout.ts` or a small `core/src/build/revisionLabel.ts`.
- **Subject in the header:** a new optional `commitSubject` option on
  `generateComparison` and `generateFolderComparison`. The right-hand column
  becomes `fit.pdf at 1a2b3c4d5e6f — Fix axis labels`.
- **Sanitise the subject.** A column name sits inside backticks in
  `diff(\`…\`)` and inside a TSV cell. Strip backticks, tabs and newlines. Also
  strip `::`, since a column name may be parsed later as a caption with a style.
  Truncate to about 50 characters with an ellipsis. Write this as one helper,
  `commitLabel(hash, subject)`; C reuses it.
- Keep the full hash in a layout comment, e.g.
  `# Compared against 1a2b…(full) — Fix axis labels (2026-11-02)`, so the
  layout is traceable.
- The layout file name already uses `shortHash` from git. Switch it to the same
  12-character form for consistency.
- Tests: in core, the column label carries the abbreviation and the sanitised,
  truncated subject. A subject with a backtick still produces a layout that
  parses and whose diff cell resolves. Add an extension test if the harness can
  drive the quick pick (look at `packages/extension/test/harness.ts`).

**Files:** `core/src/build/generateLayout.ts`, `core/test/generate.test.ts`,
`extension/src/commands/compare.ts`, CHANGELOG, decisions.

---

## B — Generate goes straight to the workbook (#5)

### Render directly after generating

In `packages/extension/src/commands/generate.ts`, `generateLayoutCommand` and
`layoutSideBySideCommand` write the layout, open it with `showTextDocument`, and
ask "Edit the table, then render." with a **Render it** button.

- New setting **`plotexcel.renderAfterGenerate`** (boolean, default `true`).
  - `true`: write the layout, do **not** open it, and run `plotexcel.render`
    on it straight away.
  - `false`: the current behaviour, which opens the layout and offers
    **Render it**.
- Keep `warnAboutEstimates`, which does not block. Keep `takeAllPagesIfAsked`,
  but it now runs *before* the render, so the render uses the final layout. It
  only prompts when the page cap actually cut something.
- The layout file is still written to `.plotexcel/` and listed in the
  plotExcel view, so it can still be edited and rendered again later.
  Mention this in the CHANGELOG.
- Update the module doc comment in `core/src/build/generateLayout.ts` ("which
  is the whole reason a file is generated instead of a workbook being rendered
  directly"). The file is still generated; only the editor detour goes.

### Confirm only above 1000 cells

- `plotexcel.confirmAbovePageCount`: change the default from 120 to **1000**,
  in both `packages/extension/package.json` and `machine.ts`.
- Grep for any other place that quotes 120, such as the docs, the README or the
  `DEFAULT_PAGES_MAX` comment in `generateLayout.ts`.

### Open in Excel, no Open / Reveal buttons

`announce()` in `packages/extension/src/commands/render.ts` opens the workbook
only when `openAfterRender` is set *and* there were no issues, and then still
shows a notification with **Open** and **Reveal in File Explorer**.

New behaviour, still driven by the existing **`plotexcel.openAfterRender`**
(default `true`):

- `true`, no issues: open the workbook. No notification with buttons; at most
  a short status bar message (`vscode.window.setStatusBarMessage`, a few
  seconds) naming the file.
- `true`, with issues: open the workbook anyway, since failed cells are
  placeholder images that say what went wrong, and show a warning with
  **Show details** only.
- `false`: the current notification with **Open**, **Reveal in File Explorer**
  and **Show details**.
- Update the setting's description so it says what each value does.

**Tests:** `packages/extension/test/` checks the manifest against the code, so
the new setting has to be declared. If `setStatusBarMessage` is missing from
`test/vscode.cjs`, add it there explicitly. Add a test that generating with
`renderAfterGenerate` on executes `plotexcel.render` and opens no editor, and
one that a render with `openAfterRender` on calls `openExternal` and shows no
Open/Reveal buttons, if the recording stub can observe them.

**Files:** `extension/src/commands/{generate,render}.ts`,
`extension/src/machine.ts`, `extension/package.json`, `extension/test/*`,
`core/src/build/generateLayout.ts` (comments only), README if it describes the
flow, CHANGELOG, decisions.

---

## C — Export git history to a workbook (#2)

"Like a visual diff for compare, but without a diff column, with a column per
commit from new to old. Powerful if it supports folders as well."

### Core: `generateHistory` in `core/src/build/generateLayout.ts`

```ts
interface GenerateHistoryOptions {
  readonly target: string;                  // file or folder
  readonly kind: 'file' | 'folder';         // told, never discovered (core does not stat)
  readonly revisions: readonly { hash: string; subject: string; date: string }[]; // newest first
  readonly includeWorkingTree: boolean;     // a first column for the file on disk
  readonly revisionFiles?: ReadonlyMap<string, readonly string[]>; // folder: what each commit held, relative to target
  readonly layoutDir: string;
  readonly resolution?: number;
  readonly nPagesMax?: number;
  readonly exclude?: RegExp;
  readonly pageCounter?: PageCounter;
}
```

- **Columns:** `Page` (file) or `Description` (folder), then `Working tree`
  if requested, then one column per revision, newest first. Name each one with
  A's `commitLabel(hash, subject)`. Run the result through a dedupe step,
  because two commits can share a subject and their prefixes are distinct
  anyway.
- **Cells:** `path::page N::resolution R::commit <12-char>`. The working-tree
  column has no `::commit`. **No diff column.**
- **File:** a row per page. Count pages from the working-tree file, capped by
  `nPagesMax`. A revision with fewer pages produces a placeholder for the
  missing page, which is the pipeline's normal behaviour.
- **Folder:** a row per relative path and page, over the union of the working
  tree's plot files (`findPlotFiles`) and every revision's list (filtered by
  `revisionFiles`, as in `revisionFiles()` already). A cell is empty where that
  commit did not hold the file. Count pages from the working tree, or 1 page
  when the file exists only in history, as `generateFolderComparison` does.
- Return a `GeneratedLayout` as the other generators do (`truncated`,
  `uncertain`, `totalImages` via `countImages`).
- Tests in `generate.test.ts`: column order is newest first; there is no diff
  column; the working-tree column is present or absent as asked; in a folder,
  a file missing from one commit leaves that cell empty; and the layout
  round-trips through `parseLayout` cleanly.

### Tools: `packages/tools/src/git.ts`

- `listRevisions` already works for a folder (`git log -- <path>`), so reuse it.
- Add `hasUncommittedChanges(path)`:
  `git status --porcelain -- <path>`, true when there is output. The working-tree
  column is only included when this is true, so a clean file does not get a
  column identical to HEAD.
- Tests in `packages/tools/test/` against a temp repo, if the existing git
  tests already make one; otherwise follow what they do.

### Extension: new command `plotexcel.exportHistory`

- Title **"Export Git History to Workbook"**, category `plotExcel`. Add it to
  the Explorer context menu with the same `when` as
  `plotexcel.compareWithRevision` (plot files and folders), next to it in the
  same group, and to the command palette.
- Implement it in a new `extension/src/commands/history.ts`. Export
  `buildAndRender` from `compare.ts` and reuse it, so the flow is: write the
  layout to `.plotexcel/`, then run `plotexcel.render`. After B, that opens
  Excel directly.
- Flow: `requireTrust`, then `listRevisions(target, historyMaxCommits)`. With no
  revisions, show the same warning Compare with Revision gives. For a folder,
  call `listFiles(target, hash)` for each revision. Then `hasUncommittedChanges`,
  `generateHistory`, `buildAndRender`. Name the layout `<name>-history`.
- New setting **`plotexcel.historyMaxCommits`** (number, default 10, minimum 1):
  "Most commits shown when exporting a file's or folder's history; one column
  each, newest first." Use a setting rather than a quick pick, because every
  extra column multiplies the render.
- Register the command in `extension.ts`. The manifest tests will list what
  else is missing.
- The CLI is out of scope. A `history` subcommand would be a natural follow-up.

**Files:** `core/src/build/generateLayout.ts`, `core/test/generate.test.ts`,
`tools/src/git.ts`, `tools/test/*`, `extension/src/commands/{history,compare}.ts`,
`extension/src/extension.ts`, `extension/package.json`, `extension/test/*`,
README (command list), `docs/architecture.md` (command count and file list),
CHANGELOG, decisions.

---

## Done means

- `npm run verify` is green after all three are merged.
- The CHANGELOG has an `## Unreleased` section with one entry per user-visible
  change.
- `docs/decisions.md` records: compare columns via `distinctLabels`; the
  12-character commit; render-after-generate replacing the editor detour; and
  the history export's working-tree rule.
- The test count in `CLAUDE.md` ("295 tests") is updated.
