# Plan — open issues, 15 December 2026

Two issues, both by argx-dlill. #3 was deferred in the 0.5.0 run; a comment
added today ("no diffing for footers needed though") brings it back.

| # | Issue | Work package | Size |
|---|---|---|---|
| 7 | Compare with Revision: the current version's column says "Current Version" | A | small |
| 3 | A plot's `_footer.txt` goes in a wrapped text cell below it | B | medium–large |

**Status:** answers in; implementing A, then B.

## Order and parallelism

- **A first, then B.** Both change `packages/core/src/build/generateLayout.ts`
  and `packages/core/test/generate.test.ts`, and B's footer rows in revision
  comparisons have to sit under A's new column name. A is small. Merge it and
  push it, then start B from the pushed `main`.
- Every package finishes with `npm run verify` green (baseline: all green, no
  failures). Each one adds its tests, an `## Unreleased` entry in
  `packages/extension/CHANGELOG.md` (no such heading exists yet;
  `tools/release.mjs` looks for one), and a line in `docs/decisions.md` for
  every decision it makes.

---

## A — "Current Version" in Compare with Revision (#7)

The issue: the revision's column is `fit.pdf at 1a2b3c4d5e6f — Fix axis
labels`, but the current version's column is just `fit.pdf`. Make it
`fit.pdf — Current Version`.

**Where.** In `generateComparison` (`generateLayout.ts:214`) and
`generateFolderComparison` (`generateLayout.ts:595`), change the left-hand label
when `comparingRevisions` is set. Comparing two paths keeps `distinctLabels`
unchanged: neither side there is "current".

- **The dash:** an em dash (`—`), the same one `commitLabel` puts between the
  hash and the subject in the column next to it *(question 1)*.
- **Folder comparisons too.** Compare with Revision on a folder goes through
  `generateFolderComparison` and gets `plots — Current Version`.
- **Watch `onlyInRight`** (`generateLayout.ts:601`). It is built from
  `leftLabel` and would become `Only in plots — Current Version at 1a2b…`. Build
  it from `path.basename(left)` so it stays `Only in plots at 1a2b3c4d5e6f`.
  `Only in ${columns[1]}` (the other side) correctly becomes
  `Only in plots — Current Version::center`.
- **The `diff(…)` cells** name the column in backticks, so the new name needs
  nothing else. Test that it round-trips.
- **Unchanged:** Export Git History's `Working tree` column *(question 2)*, and
  the CLI's `generate --commit` with its `Now` / `At <rev>` columns, which is a
  different generator (`generateFromFolder`).

**Tests** (`packages/core/test/generate.test.ts`). Update the expectations at
lines ~255, 561, 625 and 643. Add:
- the current version's column of a file and of a folder compared with a
  revision is named `<name> — Current Version`;
- an `Only in` caption for a file that exists only in the revision names the
  folder and the hash, not "Current Version";
- the layout goes through `formatLayout` → `parseLayout` with no diagnostics,
  and its diff cells resolve to both columns.

**Docs.** README, wherever it shows the Compare with Revision column names.
CHANGELOG under `## Unreleased`. A line in `docs/decisions.md`.

**Files:** `core/src/build/generateLayout.ts`, `core/test/generate.test.ts`,
possibly `extension/test/history.test.ts` / compare tests if they assert labels,
README, CHANGELOG, decisions.

---

## B — Footers below plots (#3)

The issue: `path/to/file.pdf` often has `path/to/file_footer.txt` next to it.
Put its content in a wrapped text cell below the plot. A later comment says
no diffing is needed for footers.

### Design: a cell that shows a text file, and generators that add one

Two parts, so that the layout file stays the whole truth about the workbook:

1. **A new kind of cell: a text file.** A cell whose first `::` segment ends in
   `.txt` (same strict rule as `plotExtensionOf`: no whitespace in the
   extension) is classified as `textFile`, after diff and plot and before text.
   At render time its content goes into a wrapped text cell. `classify` still
   never touches the filesystem. A missing file is not a throw. It becomes a
   text cell that says so (`Footer not found: figs/fit_footer.txt`), plus a
   `LayoutIssue` with a `hint`. The cell is general: any `.txt` can be shown
   this way, not only footers.
   - Decorators: `commit` (read through `tools.revisions.read`, the same port
     plots use) and the style names. Any other key is a diagnostic, as on a plot.
   - Content: decode as UTF-8, drop a BOM, turn CRLF/CR into LF and tabs into
     spaces, and **remove every other control character**. XML 1.0 forbids them
     and they would corrupt the workbook. Excel's cell limit is 32,767
     characters, so cut there and add an issue.
   - **Behaviour change:** a caption whose text ends in `.txt` (`see notes.txt`)
     used to be a plain caption. Now it is a text-file cell. This is the same
     rule that already makes `see results.pdf` a plot. Record it in
     `docs/decisions.md`.
2. **Generators add a footer row.** When a plot `<dir>/<stem>.<ext>` has
   `<dir>/<stem>_footer.txt` next to it, the generator adds a row directly
   below it. That row holds `<dir>/<stem>_footer.txt` in each column that holds
   the plot, with the same `::commit` suffix as the plot cell above it. The
   description column and the Difference column stay empty: no diff for footers,
   as the comment asks.
   - One footer row **after every page row** of the file *(question 3)*.
   - In revision columns (Compare with Revision, Export Git History) the footer
     carries `::commit`, so the old column shows the old footer
     *(question 4)*. If the footer did not exist at that revision, the cell
     reads `No footer at 1a2b3c4d5e6f`. This is not reported as an issue, since
     a footer added last week is not a problem. A text-file cell with no
     `::commit` whose file is missing on disk is still an issue.
   - Generators covered: `generateFromFolder` (Generate Table Layout / Render
     in Rows / Split Pages into Rows), `generateComparison`,
     `generateFolderComparison`, `generateSideBySide` (files and folders), and
     `generateHistory`. In folder layouts the footer row appears only when at
     least one column has the footer. The `_footer.txt` naming is fixed, not a
     setting.
   - Generators run in Node (`generateLayout.ts` already imports `node:fs`), so
     the existence check is a `stat` / a lookup in the listing they already
     have. For a revision column, check on disk only. The render answers for
     the revision.
   - `totalImages` does not count footer cells.

### A footer style and a row tall enough

- **Style.** All ten R styles are 18 pt bold. A footer at that size is a
  headline. Add an eleventh style, **`footer`**: about 10 pt, not bold,
  wrapped, top-left. Append it at the **end** of the list so that numbered
  references keep their meaning (`styles.ts` says so). A text-file cell
  defaults to `footer`, and `::left` etc. override it. A plain caption can use
  `::footer` too. Record in decisions that there are now eleven styles and the
  R package has ten. Update CLAUDE.md where it says "the ten style names".
- **Row height.** A text row is 2 cm (`textRowHeightCm`), which is two or three
  lines at 10 pt. `computeGeometry` (`core/src/units.ts`) gets an optional
  per-row minimum for text-file cells. The minimum is the line count estimated
  from the column's width (which the plots in that column already set) and the
  footer font, times the line height, plus padding. The rows of ordinary
  captions keep R's geometry exactly. This applies to text-file cells only.
- Check how `workbookParts.ts` writes text with newlines. It must keep `\n` in
  the shared or inline string, and `wrapText="1"` must be on the style, or
  Excel shows one long line.

### Editor and other packages

- `extension`: anything that switches on `cell.kind` (hover, diagnostics,
  completion of decorators, code lens, cells) handles `textFile`. Hover shows
  the first lines of the file. Diagnostics flag a missing `.txt` the way they
  flag a missing plot. Quick Look is not offered on a text-file cell.
- `cli`: nothing new. `generate` and `compare` pick footers up through core.
- `browser`: **not in this package.** The browser page builds its workbook
  from a dropped folder through its own path (`packages/browser/src/build.ts`).
  Note it as an open point for a later issue.

**Tests** that name behaviour, for example:
- core/classify: a `.txt` path is a text-file cell; `see notes .txt` and a
  `::style`-only caption are still text; diff and plot still win.
- core/render: the content lands in the cell with line breaks kept and control
  characters gone; a missing file gives a "not found" cell and an issue with a
  hint; `::commit` reads through the revision port; a file absent at a
  revision gives "No footer at …" and no issue; the row is taller for a long
  footer; caption rows keep 2 cm.
- core/generate: one test per generator, each checking that a footer row
  follows each page of a plot that has a footer, carries `::commit` in revision
  columns, and leaves the Difference column empty. A plot without a footer
  gets no extra row. The layout round-trips through `formatLayout` →
  `parseLayout` with no diagnostics.
- core/styles: `footer` is the eleventh style, and styles 1–10 are unchanged.
- extension: the existing harness still passes. Add a hover or diagnostics test
  for a text-file cell if the stub supports it.

**Docs.** README (the layout format and the generate flow), CLAUDE.md (the
decorator list and the style count, plus the test count), `docs/architecture.md`
(classify and its cell kinds), CHANGELOG, decisions (the text-file cell, the
`.txt` reclassification, the footer style, the footer row convention, and the
browser left out).

**Files:** `core/src/types.ts`, `core/src/spec/classify.ts`, a new
`core/src/spec/textFileSpec.ts` (or the equivalent in `plotSpec.ts`),
`core/src/styles.ts`, `core/src/build/renderLayout.ts`, `core/src/units.ts`,
`core/src/xlsx/workbookParts.ts` (if needed),
`core/src/build/generateLayout.ts`, `core/test/*`,
`extension/src/language/*`, README, CLAUDE.md, docs.

---

## Design questions (answered 15 December 2026)

1. **#7: dash.** `fit.pdf — Current Version` (em dash, like the commit column)
   or `fit.pdf - Current Version` (hyphen, as typed)? *Recommended: em dash.*
2. **#7: Export Git History.** Rename its `Working tree` column to
   `Current Version` as well? *Recommended: no; the issue is about Compare with
   Revision, and "Working tree" says "uncommitted", which is exactly when that
   column appears.*
3. **#3: which rows.** A footer row after every page, or only after the last
   page of each file? *Recommended: after every page; a row is a page, and
   rows get moved and deleted.*
4. **#3: footers in revision columns.** The footer at that revision
   (`::commit`) or always the current one? *Recommended: at that revision.*

**Answers.** 1: em dash (the user had no preference). 2: no, `Working tree`
stays. 3: after every page. 4: at that revision (`::commit`). The user also
accepts that a caption ending in `.txt` becomes a text-file cell: footers
always end in `.txt`. The browser page stays out of B, as planned; it gets a
follow-up issue.

## Done means

- `npm run verify` is green after both are merged.
- The CHANGELOG has an `## Unreleased` section with one entry per user-visible
  change.
- `docs/decisions.md` records the decisions above.
- The test count in `CLAUDE.md` is updated.
- A local `.vsix` is built for trying (not released).
