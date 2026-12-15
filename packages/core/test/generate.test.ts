import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  abbreviateCommit,
  commitLabel,
  distinctLabels,
  findPlotFiles,
  generateComparison,
  generateFolderComparison,
  generateFromFolder,
  generateHistory,
  generateSideBySide,
  type GeneratedLayout,
} from '../src/build/generateLayout.ts';
import { formatLayout, parseLayout } from '../src/layout/layoutFile.ts';
import { cacheStats, clearCache, formatBytes, pruneCache } from '../src/pipeline/cache.ts';
import { classifyCell } from '../src/spec/classify.ts';
import { parseDiffSpec } from '../src/spec/diffSpec.ts';
import { tempDir } from './tmpdir.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const docs = path.join(here, 'fixtures', 'docs');

function tree(): string {
  const root = tempDir('generate');

  mkdirSync(path.join(root, 'figs', 'supplementary'), { recursive: true });
  mkdirSync(path.join(root, 'node_modules', 'junk'), { recursive: true });
  mkdirSync(path.join(root, '.git'), { recursive: true });

  copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(root, 'figs', 'single.pdf'));
  copyFileSync(path.join(docs, '04-IrisMulti.pdf'), path.join(root, 'figs', 'multi.pdf'));
  copyFileSync(path.join(docs, '21-Word.docx'), path.join(root, 'figs', 'supplementary', 'notes.docx'));
  writeFileSync(path.join(root, 'figs', 'readme.txt'), 'not a plot');
  writeFileSync(path.join(root, 'node_modules', 'junk', 'ignored.pdf'), '%PDF-1.4');
  writeFileSync(path.join(root, '.git', 'also-ignored.pdf'), '%PDF-1.4');

  return root;
}

/** A full 40-character hash, as git hands it over. */
const HASH = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b';

/**
 * Written, read back, and every diff cell naming a column that exists. A
 * generated layout that fails any of these is one the user cannot render
 * without first working out what went wrong with it.
 */
function assertRoundTrips(generated: GeneratedLayout): void {
  const { layout, diagnostics } = parseLayout(formatLayout(generated.layout));

  assert.deepEqual(diagnostics, [], 'a repeated or empty column name would show up here');
  assert.deepEqual(layout.columns, generated.layout.columns);
  assert.deepEqual(layout.rows, generated.layout.rows);

  for (const cell of layout.rows.flat().filter((candidate) => candidate.startsWith('diff('))) {
    const diff = parseDiffSpec(cell);
    assert.ok(layout.columns.includes(diff.column1), `${cell} names a column that is not there`);
    assert.ok(layout.columns.includes(diff.column2), `${cell} names a column that is not there`);
  }
}

describe('findPlotFiles', () => {
  it('finds plots recursively and skips what nobody wants in a report', async () => {
    const found = await findPlotFiles(tree());

    assert.deepEqual(found, ['figs/multi.pdf', 'figs/single.pdf', 'figs/supplementary/notes.docx']);
  });

  it('honours an exclusion pattern', async () => {
    const found = await findPlotFiles(tree(), /supplementary/);
    assert.deepEqual(found, ['figs/multi.pdf', 'figs/single.pdf']);
  });
});

describe('generateFromFolder', () => {
  it('makes one row per page, with a description and a plot spec', async () => {
    const root = tree();
    const generated = await generateFromFolder({ folder: root, layoutDir: root, resolution: 120 });

    assert.deepEqual(generated.layout.columns, ['Description', 'Plot']);
    // single.pdf has one page, multi.pdf has three, notes.docx reports three.
    assert.equal(generated.layout.rows.length, 7);

    const [description, spec] = generated.layout.rows[0]!;
    assert.match(description!, /^figs \/ multi\.pdf, page 1::vcenter$/);
    assert.equal(spec, 'figs/multi.pdf::page 1::resolution 120');
  });

  it('caps the pages taken from any one file', async () => {
    const root = tree();
    const generated = await generateFromFolder({ folder: root, layoutDir: root, nPagesMax: 1 });

    assert.equal(generated.layout.rows.length, 3, 'one row per file');
    assert.ok(generated.files.some((file) => file.pages > file.included), 'the cap is recorded, not hidden');
  });

  it('names the files the cap cut short, and what they really hold', async () => {
    const root = tree();
    const generated = await generateFromFolder({ folder: root, layoutDir: root, nPagesMax: 1 });

    const cut = generated.truncated.map((file) => `${file.relativePath}: ${file.included} of ${file.pages}`);

    // multi.pdf has three pages and notes.docx reports three; single.pdf has
    // one and was not cut short, so it must not be listed.
    assert.deepEqual(cut.sort(), ['figs/multi.pdf: 1 of 3', 'figs/supplementary/notes.docx: 1 of 3']);
  });

  it('reports nothing cut short when the cap is above every count', async () => {
    const root = tree();
    const generated = await generateFromFolder({ folder: root, layoutDir: root, nPagesMax: 10 });

    assert.deepEqual(generated.truncated, []);
  });

  it('keeps the order of an explicit selection', async () => {
    const root = tree();
    const generated = await generateFromFolder({
      folder: root,
      layoutDir: root,
      include: ['figs/single.pdf', 'figs/multi.pdf'],
      nPagesMax: 1,
    });

    assert.deepEqual(
      generated.layout.rows.map((row) => row[1]),
      ['figs/single.pdf::page 1::resolution 150', 'figs/multi.pdf::page 1::resolution 150'],
    );
  });

  it('adds a revision column and a diff when asked to compare', async () => {
    const root = tree();
    const generated = await generateFromFolder({
      folder: root,
      layoutDir: root,
      compareToCommit: 'HEAD~1',
      nPagesMax: 1,
    });

    assert.deepEqual(generated.layout.columns, ['Description', 'Now', 'At HEAD~1', 'Difference']);
    assert.match(generated.layout.rows[0]![2]!, /::commit HEAD~1$/);
    assert.equal(generated.layout.rows[0]![3], 'diff(Now, At HEAD~1)');
  });

  it('writes paths relative to wherever the layout will live', async () => {
    const root = tree();
    const generated = await generateFromFolder({
      folder: path.join(root, 'figs'),
      layoutDir: path.join(root, '.plotexcel', 'layouts'),
      nPagesMax: 1,
    });

    assert.match(generated.layout.rows[0]![1]!, /^\.\.\/\.\.\/figs\//);
  });

  it('reports which page counts had to be guessed', async () => {
    const root = tree();
    const generated = await generateFromFolder({ folder: root, layoutDir: root });

    // A Word document that reports three pages is trusted; the point is that
    // the field exists and is populated from the count, not left empty.
    for (const file of generated.uncertain) assert.ok(file.reason, `${file.relativePath} should say why`);
  });

  it('uses the page count a caller can work out, not only the one in the file', async () => {
    // The bug this replaced: an HTML plot has no page count of its own, so it
    // came back as one page and the layout asked for page 1 and nothing else.
    // Counting needs a converter, which core cannot reach — hence the
    // injection. Faked here, because a browser has no place in a unit test.
    const root = tree();
    const generated = await generateFromFolder({
      folder: root,
      layoutDir: root,
      nPagesMax: 10,
      pageCounter: async (absolutePath) =>
        absolutePath.endsWith('single.pdf')
          ? { pages: 5, confidence: 'exact' }
          : { pages: 1, confidence: 'exact' },
    });

    const rows = generated.layout.rows.filter((row) => row[1]?.includes('single.pdf') === true);
    assert.equal(rows.length, 5, 'the injected count decides how many rows a file gets');
    assert.match(rows[4]![1]!, /::page 5::/);
  });

  it('falls back to the structural count when the injected counter fails', async () => {
    const root = tree();
    const generated = await generateFromFolder({
      folder: root,
      layoutDir: root,
      nPagesMax: 10,
      pageCounter: async () => {
        throw new Error('no converter today');
      },
    });

    // multi.pdf carries three pages in its own page tree, so a counter that
    // cannot answer must not cost the rows that were never in doubt.
    const rows = generated.layout.rows.filter((row) => row[1]?.includes('multi.pdf') === true);
    assert.equal(rows.length, 3);
  });

  it('round-trips through the layout format', async () => {
    const root = tree();
    const generated = await generateFromFolder({ folder: root, layoutDir: root });
    const { layout, diagnostics } = parseLayout(formatLayout(generated.layout));

    assert.deepEqual(diagnostics, []);
    assert.deepEqual(layout.columns, generated.layout.columns);
    assert.deepEqual(layout.rows, generated.layout.rows);
  });
});

describe('generateComparison', () => {
  it('lays two files out page by page with a diff column', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'multi.pdf'),
      second: path.join(root, 'figs', 'single.pdf'),
      layoutDir: root,
    });

    assert.equal(generated.layout.rows.length, 3, 'the longer file decides the height');
    assert.equal(generated.layout.rows[0]![3], 'diff(`multi.pdf`, `single.pdf`)');
    // The second file has one page, so rows 2 and 3 have nothing to compare.
    assert.match(generated.layout.rows[1]![3]!, /Only one side/);
    assert.match(generated.layout.comments.join(' '), /Page counts differ: 3 and 1/);
  });

  it('shifts one side down so corresponding pages line up', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'multi.pdf'),
      second: path.join(root, 'figs', 'multi.pdf'),
      skipSecond: [1],
      layoutDir: root,
    });

    assert.equal(generated.layout.rows[0]![2], '', 'the second column starts one row later');
    assert.match(generated.layout.rows[1]![2]!, /::page 1::/);
  });

  it('compares a file against a revision of itself', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'single.pdf'),
      commit: 'HEAD~2',
      layoutDir: root,
    });

    assert.deepEqual(generated.layout.columns, [
      'Page',
      'single.pdf — Current Version',
      'single.pdf at HEAD~2',
      'Difference',
    ]);
    assert.match(generated.layout.rows[0]![2]!, /::commit HEAD~2$/);
  });

  it('names the working tree side the current version, so it is not mistaken for the revision', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'multi.pdf'),
      commit: HASH,
      commitSubject: 'Fix axis labels',
      layoutDir: root,
    });

    assert.equal(generated.layout.columns[1], 'multi.pdf — Current Version');
    assert.equal(generated.layout.columns[2], 'multi.pdf at 1a2b3c4d5e6f — Fix axis labels');
    assert.equal(
      generated.layout.rows[0]![3],
      'diff(`multi.pdf — Current Version`, `multi.pdf at 1a2b3c4d5e6f — Fix axis labels`)',
    );
    assertRoundTrips(generated);
  });

  it('tells apart two files that share a name, and the layout still parses', async () => {
    const root = tree();
    mkdirSync(path.join(root, 'run-1'), { recursive: true });
    mkdirSync(path.join(root, 'run-2'), { recursive: true });
    copyFileSync(path.join(docs, '04-IrisMulti.pdf'), path.join(root, 'run-1', 'fit.pdf'));
    copyFileSync(path.join(docs, '04-IrisMulti.pdf'), path.join(root, 'run-2', 'fit.pdf'));

    const generated = await generateComparison({
      first: path.join(root, 'run-1', 'fit.pdf'),
      second: path.join(root, 'run-2', 'fit.pdf'),
      layoutDir: root,
    });

    assert.deepEqual(generated.layout.columns, ['Page', 'run-1/fit.pdf', 'run-2/fit.pdf', 'Difference']);
    assert.equal(generated.layout.rows[0]![3], 'diff(`run-1/fit.pdf`, `run-2/fit.pdf`)');
    assertRoundTrips(generated);
  });

  it('still compares a file with itself, under two names', async () => {
    const root = tree();
    const multi = path.join(root, 'figs', 'multi.pdf');
    const generated = await generateComparison({ first: multi, second: multi, layoutDir: root });

    assert.deepEqual(generated.layout.columns, ['Page', 'multi.pdf', 'multi.pdf (2)', 'Difference']);
    assertRoundTrips(generated);
  });

  it('shortens a full hash to twelve characters and puts the subject in the column name', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'single.pdf'),
      commit: HASH,
      commitSubject: 'Fix axis labels',
      commitDate: '2026-11-02',
      layoutDir: root,
    });

    assert.equal(generated.layout.columns[2], 'single.pdf at 1a2b3c4d5e6f — Fix axis labels');
    assert.match(generated.layout.rows[0]![2]!, /::commit 1a2b3c4d5e6f$/);
    assert.ok(
      generated.layout.comments.includes(`# Compared against ${HASH} — Fix axis labels (2026-11-02).`),
      'the full hash stays in the layout, so the comparison can be traced',
    );
    assertRoundTrips(generated);
  });

  it('keeps a backtick in the subject from breaking the diff cell', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'single.pdf'),
      commit: HASH,
      commitSubject: 'Use `ggsave()` for the "fit" plot',
      layoutDir: root,
    });

    assert.equal(generated.layout.columns[2], 'single.pdf at 1a2b3c4d5e6f — Use ggsave() for the "fit" plot');
    assertRoundTrips(generated);
  });

  it('takes every page of both sides, so nothing is ever cut short', async () => {
    const root = tree();
    const generated = await generateComparison({
      first: path.join(root, 'figs', 'multi.pdf'),
      second: path.join(root, 'figs', 'multi.pdf'),
      layoutDir: root,
    });

    // Two files chosen by hand, not a folder walked blindly: the page cap has
    // nothing to protect against here, and a comparison missing its last page
    // is worse than a long one.
    assert.deepEqual(generated.truncated, []);
    assert.equal(generated.layout.rows.length, 3);
  });

  it('refuses to compare one file against nothing', async () => {
    await assert.rejects(
      generateComparison({ first: path.join(docs, '01-Iris.pdf'), layoutDir: docs }),
      /needs a revision/,
    );
  });
});

describe('generateFolderComparison', () => {
  it('pairs files by their path inside each folder', async () => {
    const left = tree();
    const right = tree();
    const generated = await generateFolderComparison({ left, right, layoutDir: left, nPagesMax: 1 });

    assert.equal(generated.layout.rows.length, 3);
    for (const row of generated.layout.rows) {
      assert.match(row[3]!, /^diff\(/);
      assert.ok(row[1]!.length > 0 && row[2]!.length > 0);
    }
  });

  it('still shows a file that exists on only one side', async () => {
    const left = tree();
    const right = tree();
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(left, 'figs', 'only-here.pdf'));

    const generated = await generateFolderComparison({ left, right, layoutDir: left, nPagesMax: 1 });
    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('only-here'));

    assert.ok(row, 'the extra file must still get a row');
    assert.equal(row![2], '');
    assert.match(row![3]!, /^Only in /);
  });

  it('tells apart two folders that share a name, and the layout still parses', async () => {
    const root = tempDir('same-name');
    const left = path.join(root, 'run-1', 'plots');
    const right = path.join(root, 'run-2', 'plots');
    mkdirSync(left, { recursive: true });
    mkdirSync(right, { recursive: true });
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(left, 'fit.pdf'));
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(right, 'fit.pdf'));
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(left, 'only-here.pdf'));

    const generated = await generateFolderComparison({ left, right, layoutDir: root, nPagesMax: 1 });

    assert.deepEqual(generated.layout.columns, ['Description', 'run-1/plots', 'run-2/plots', 'Difference']);
    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('only-here'));
    assert.equal(row![3], 'Only in run-1/plots::center', 'the caption names the side the way the header does');
    assertRoundTrips(generated);
  });
});

describe('generateSideBySide', () => {
  it('gives every file a column of its own and every page a row', async () => {
    const root = tree();
    const generated = await generateSideBySide({
      kind: 'files',
      sources: [path.join(root, 'figs', 'multi.pdf'), path.join(root, 'figs', 'single.pdf')],
      layoutDir: root,
    });

    assert.deepEqual(generated.layout.columns, ['Page', 'multi.pdf', 'single.pdf']);
    assert.equal(generated.layout.rows.length, 3, 'the longest file decides the height');
    assert.match(generated.layout.rows[0]![1]!, /multi\.pdf::page 1::/);
    assert.match(generated.layout.rows[0]![2]!, /single\.pdf::page 1::/);
  });

  it('leaves a shorter file blank rather than shifting its column up', async () => {
    const root = tree();
    const generated = await generateSideBySide({
      kind: 'files',
      sources: [path.join(root, 'figs', 'multi.pdf'), path.join(root, 'figs', 'single.pdf')],
      layoutDir: root,
    });

    assert.match(generated.layout.rows[1]![1]!, /::page 2::/, 'the long file carries on');
    assert.equal(generated.layout.rows[1]![2], '', 'and the short one stops');
  });

  it('carries no difference column, however many are laid out', async () => {
    const root = tree();
    const generated = await generateSideBySide({
      kind: 'files',
      sources: [path.join(root, 'figs', 'single.pdf'), path.join(root, 'figs', 'multi.pdf')],
      layoutDir: root,
    });

    assert.ok(!generated.layout.rows.flat().some((cell) => cell.startsWith('diff(')));
  });

  it('caps the pages taken from any one file, and says which it cut short', async () => {
    const root = tree();
    const generated = await generateSideBySide({
      kind: 'files',
      sources: [path.join(root, 'figs', 'multi.pdf'), path.join(root, 'figs', 'single.pdf')],
      layoutDir: root,
      nPagesMax: 2,
    });

    assert.equal(generated.layout.rows.length, 2);
    assert.deepEqual(
      generated.truncated.map((file) => `${file.relativePath}: ${file.included} of ${file.pages}`),
      ['figs/multi.pdf: 2 of 3'],
    );
  });

  it('tells apart two files that share a name', async () => {
    const root = tree();
    mkdirSync(path.join(root, 'run-1'), { recursive: true });
    mkdirSync(path.join(root, 'run-2'), { recursive: true });
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(root, 'run-1', 'plots.pdf'));
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(root, 'run-2', 'plots.pdf'));

    const generated = await generateSideBySide({
      kind: 'files',
      sources: [path.join(root, 'run-1', 'plots.pdf'), path.join(root, 'run-2', 'plots.pdf')],
      layoutDir: root,
    });

    assert.deepEqual(generated.layout.columns, ['Page', 'run-1/plots.pdf', 'run-2/plots.pdf']);
  });

  it('pairs folders by the path each file has inside them', async () => {
    const left = tree();
    const right = tree();
    const generated = await generateSideBySide({
      kind: 'folders',
      sources: [left, right],
      layoutDir: left,
      nPagesMax: 1,
    });

    assert.equal(generated.layout.columns[0], 'Description');
    assert.equal(generated.layout.rows.length, 3);
    for (const row of generated.layout.rows) {
      assert.ok(row[1]!.length > 0 && row[2]!.length > 0);
    }
  });

  it('still gives a row to a file only one folder has', async () => {
    const left = tree();
    const right = tree();
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(left, 'figs', 'only-here.pdf'));

    const generated = await generateSideBySide({
      kind: 'folders',
      sources: [left, right],
      layoutDir: left,
      nPagesMax: 1,
    });

    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('only-here'));

    assert.ok(row, 'a plot that stopped being produced has to stay visible');
    assert.match(row![1]!, /only-here\.pdf::page 1::/);
    assert.equal(row![2], '');
  });

  it('round-trips through the layout format', async () => {
    const root = tree();
    const generated = await generateSideBySide({
      kind: 'files',
      sources: [path.join(root, 'figs', 'multi.pdf'), path.join(root, 'figs', 'single.pdf')],
      layoutDir: root,
    });

    const { layout, diagnostics } = parseLayout(formatLayout(generated.layout));

    assert.deepEqual(diagnostics, [], 'a repeated or empty column name would show up here');
    assert.deepEqual(layout.columns, generated.layout.columns);
    assert.deepEqual(layout.rows, generated.layout.rows);
  });

  it('refuses to lay out one thing beside nothing', async () => {
    await assert.rejects(
      generateSideBySide({ kind: 'files', sources: [path.join(docs, '01-Iris.pdf')], layoutDir: docs }),
      /at least two/,
    );
  });
});

describe('distinctLabels', () => {
  it('uses the file name until two of them are the same', () => {
    assert.deepEqual(distinctLabels(['/w/a/one.pdf', '/w/b/two.pdf']), ['one.pdf', 'two.pdf']);
    assert.deepEqual(distinctLabels(['/w/a/same.pdf', '/w/b/same.pdf']), ['a/same.pdf', 'b/same.pdf']);
  });

  it('grows only the name that collides', () => {
    const labels = distinctLabels(['/w/a/same.pdf', '/w/b/same.pdf', '/w/other.pdf']);
    assert.deepEqual(labels, ['a/same.pdf', 'b/same.pdf', 'other.pdf']);
  });

  it('gives the same path twice a suffix rather than its whole path', () => {
    assert.deepEqual(distinctLabels(['/w/a/same.pdf', '/w/a/same.pdf']), ['same.pdf', 'same.pdf (2)']);
  });

  it('avoids the names a layout is already using', () => {
    assert.deepEqual(distinctLabels(['/w/plot.pdf'], ['Description', 'plot.pdf']), ['plot.pdf (2)']);
  });
});

/**
 * A whole folder against its own past. The second side is not on disk, so the
 * file list comes from the caller and every right-hand cell carries `::commit`.
 */
describe('generateFolderComparison, against a revision', () => {
  it('puts the revision on every cell of the right-hand column', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: 'abc1234',
      layoutDir: left,
      nPagesMax: 1,
    });

    assert.equal(generated.layout.rows.length, 3);
    for (const row of generated.layout.rows) {
      assert.doesNotMatch(row[1]!, /::commit/, 'the working tree side is not at a revision');
      assert.match(row[2]!, /::commit abc1234$/);
      assert.match(row[3]!, /^diff\(/);
    }
  });

  it('names the column after the revision, so the diff cell can refer to it', async () => {
    const left = tree();
    const generated = await generateFolderComparison({ left, commit: 'abc1234', layoutDir: left, nPagesMax: 1 });

    assert.equal(generated.layout.columns[2], `${path.basename(left)} at abc1234`);
    assert.match(generated.layout.rows[0]![3]!, /diff\(`[^`]+`, `[^`]+ at abc1234`\)/);
  });

  it('names the working tree side after the folder and the current version', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: HASH,
      commitSubject: 'Fix axis labels',
      layoutDir: left,
      nPagesMax: 1,
    });
    const name = path.basename(left);

    assert.deepEqual(generated.layout.columns, [
      'Description',
      `${name} — Current Version`,
      `${name} at 1a2b3c4d5e6f — Fix axis labels`,
      'Difference',
    ]);
    assert.equal(
      generated.layout.rows[0]![3],
      `diff(\`${name} — Current Version\`, \`${name} at 1a2b3c4d5e6f — Fix axis labels\`)`,
    );
    assertRoundTrips(generated);
  });

  it('says "Only in" the current version for a plot added since the revision', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: HASH,
      commitFiles: ['figs/single.pdf'],
      layoutDir: left,
      nPagesMax: 1,
    });

    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('multi'));
    assert.equal(row![3], `Only in ${path.basename(left)} — Current Version::center`);
    assert.equal(classifyCell(row![3]!).kind, 'text');
    assertRoundTrips(generated);
  });

  it('shows a plot added since the revision as missing on that side', async () => {
    const left = tree();
    copyFileSync(path.join(docs, '01-Iris.pdf'), path.join(left, 'figs', 'brand-new.pdf'));

    // git listed what the folder held then, which does not include the new one.
    const generated = await generateFolderComparison({
      left,
      commit: 'abc1234',
      commitFiles: ['figs/multi.pdf', 'figs/single.pdf', 'figs/supplementary/notes.docx'],
      layoutDir: left,
      nPagesMax: 1,
    });

    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('brand-new'));
    assert.ok(row, 'a plot added since must still get a row');
    assert.equal(row![2], '', 'it did not exist at that revision');
    assert.match(row![3]!, /^Only in /);
  });

  it('shows a plot deleted since the revision as missing from the working tree', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: 'abc1234',
      commitFiles: ['figs/single.pdf', 'figs/deleted-since.pdf'],
      layoutDir: left,
      nPagesMax: 1,
    });

    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('deleted-since'));
    assert.ok(row, 'a plot deleted since must still get a row');
    assert.equal(row![1], '', 'it is not in the working tree');
    assert.match(row![2]!, /::commit abc1234$/);
  });

  it('ignores anything in the revision that is not a plot', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: 'abc1234',
      commitFiles: ['figs/single.pdf', 'figs/readme.txt', 'Makefile'],
      layoutDir: left,
      nPagesMax: 1,
    });

    const described = generated.layout.rows.map((row) => row[0]!);
    assert.ok(!described.some((entry) => entry.includes('readme') || entry.includes('Makefile')));
  });

  it('names the column with a twelve-character hash and the subject', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: HASH,
      commitSubject: 'Fix axis labels',
      commitDate: '2026-11-02',
      layoutDir: left,
      nPagesMax: 1,
    });

    assert.equal(generated.layout.columns[2], `${path.basename(left)} at 1a2b3c4d5e6f — Fix axis labels`);
    assert.match(generated.layout.rows[0]![2]!, /::commit 1a2b3c4d5e6f$/);
    assert.equal(generated.layout.comments[0], `# Folder compared against ${HASH} — Fix axis labels (2026-11-02).`);
    assertRoundTrips(generated);
  });

  it('leaves the subject out of an "Only in" caption, where it could pass for a plot', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: HASH,
      commitSubject: 'Regenerate plots/fit.pdf',
      commitFiles: ['figs/single.pdf', 'figs/deleted-since.pdf'],
      layoutDir: left,
      nPagesMax: 1,
    });

    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('deleted-since'));
    assert.equal(row![3], `Only in ${path.basename(left)} at 1a2b3c4d5e6f::center`);
    assert.equal(classifyCell(row![3]!).kind, 'text');
    assertRoundTrips(generated);
  });

  it('names the folder and the hash, not the current version, for a plot only in the revision', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: HASH,
      commitSubject: 'Fix axis labels',
      commitFiles: ['figs/single.pdf', 'figs/deleted-since.pdf'],
      layoutDir: left,
      nPagesMax: 1,
    });

    const row = generated.layout.rows.find((candidate) => candidate[0]!.includes('deleted-since'));
    assert.equal(row![3], `Only in ${path.basename(left)} at 1a2b3c4d5e6f::center`);
    assert.doesNotMatch(row![3]!, /Current Version/);
  });

  it('keeps a subject that would break the layout out of the column name', async () => {
    const left = tree();
    const generated = await generateFolderComparison({
      left,
      commit: HASH,
      commitSubject: 'Rename `fit`\tto std::fit\nfor "R"',
      layoutDir: left,
      nPagesMax: 1,
    });

    assert.equal(generated.layout.columns[2], `${path.basename(left)} at 1a2b3c4d5e6f — Rename fit to std:fit for "R`);
    assertRoundTrips(generated);
  });

  it('refuses to compare one folder against nothing', async () => {
    await assert.rejects(
      () => generateFolderComparison({ left: tree(), layoutDir: '/tmp', nPagesMax: 1 }),
      /needs a revision/,
    );
  });
});

/**
 * A history is the folder-against-a-revision table with more revisions in it
 * and no difference column. The file lists come from the caller, as there.
 */
describe('generateHistory', () => {
  const NEWER = { hash: 'aaaaaaaaaaaa' + 'b'.repeat(28), subject: 'Recolour points', date: '2026-11-20' };
  const OLDER = { hash: 'cccccccccccc' + 'd'.repeat(28), subject: 'Add plot', date: '2026-10-01' };

  it('puts one column per commit, newest first, and no difference column', async () => {
    const root = tree();
    const generated = await generateHistory({
      target: path.join(root, 'figs', 'multi.pdf'),
      kind: 'file',
      revisions: [NEWER, OLDER],
      includeWorkingTree: false,
      layoutDir: root,
    });

    assert.deepEqual(generated.layout.columns, ['Page', 'aaaaaaaaaaaa — Recolour points', 'cccccccccccc — Add plot']);
    assert.deepEqual(generated.layout.rows[0], [
      '1::vcenter',
      'figs/multi.pdf::page 1::resolution 150::commit aaaaaaaaaaaa',
      'figs/multi.pdf::page 1::resolution 150::commit cccccccccccc',
    ]);
    assert.ok(!generated.layout.rows.flat().some((cell) => cell.startsWith('diff(')));
    assertRoundTrips(generated);
  });

  it('adds the working tree as the first column, without a commit, only when asked', async () => {
    const root = tree();
    const options = {
      target: path.join(root, 'figs', 'single.pdf'),
      kind: 'file' as const,
      revisions: [NEWER],
      layoutDir: root,
    };

    const withIt = await generateHistory({ ...options, includeWorkingTree: true });
    assert.deepEqual(withIt.layout.columns, ['Page', 'Working tree', 'aaaaaaaaaaaa — Recolour points']);
    assert.equal(withIt.layout.rows[0]![1], 'figs/single.pdf::page 1::resolution 150');
    assertRoundTrips(withIt);

    const without = await generateHistory({ ...options, includeWorkingTree: false });
    assert.deepEqual(without.layout.columns, ['Page', 'aaaaaaaaaaaa — Recolour points']);
  });

  it('takes a row per page of the working-tree file, up to the cap, and says what the cap left out', async () => {
    const root = tree();
    const generated = await generateHistory({
      target: path.join(root, 'figs', 'multi.pdf'),
      kind: 'file',
      revisions: [NEWER, OLDER],
      includeWorkingTree: true,
      layoutDir: root,
      nPagesMax: 2,
    });

    assert.equal(generated.layout.rows.length, 2);
    assert.equal(generated.totalImages, 6);
    assert.deepEqual(
      generated.truncated.map((file) => `${file.included} of ${file.pages}`),
      ['2 of 3'],
    );
  });

  it('keeps the full hash and date of every commit in a comment', async () => {
    const root = tree();
    const generated = await generateHistory({
      target: path.join(root, 'figs', 'single.pdf'),
      kind: 'file',
      revisions: [NEWER, OLDER],
      includeWorkingTree: false,
      layoutDir: root,
    });

    assert.ok(generated.layout.comments.includes(`# Commit ${NEWER.hash} — Recolour points (2026-11-20).`));
    assert.ok(generated.layout.comments.includes(`# Commit ${OLDER.hash} — Add plot (2026-10-01).`));
  });

  it('in a folder, leaves the cell empty where a commit did not hold the file', async () => {
    const root = tree();
    const folder = path.join(root, 'figs');
    const generated = await generateHistory({
      target: folder,
      kind: 'folder',
      revisions: [NEWER, OLDER],
      includeWorkingTree: true,
      revisionFiles: new Map([
        [NEWER.hash, ['multi.pdf', 'single.pdf', 'supplementary/notes.docx', 'readme.txt']],
        [OLDER.hash, ['single.pdf', 'deleted-since.pdf']],
      ]),
      layoutDir: root,
      nPagesMax: 1,
    });

    assert.deepEqual(generated.layout.columns, [
      'Description',
      'Working tree',
      'aaaaaaaaaaaa — Recolour points',
      'cccccccccccc — Add plot',
    ]);

    const row = (name: string) => generated.layout.rows.find((candidate) => candidate[0]!.startsWith(name))!;

    assert.deepEqual(row('multi.pdf').slice(2), ['figs/multi.pdf::page 1::resolution 150::commit aaaaaaaaaaaa', '']);
    // Deleted since: only the old commit has it, and it gets one row.
    assert.deepEqual(row('deleted-since.pdf').slice(1), [
      '',
      '',
      'figs/deleted-since.pdf::page 1::resolution 150::commit cccccccccccc',
    ]);
    assert.ok(!generated.layout.rows.some((candidate) => candidate[0]!.includes('readme')), 'not a plot');
    assertRoundTrips(generated);
  });

  it('in a folder without the working tree, gives no row to a plot no commit held', async () => {
    const root = tree();
    const folder = path.join(root, 'figs');
    // On disk but never committed, such as a git-ignored plot.
    const generated = await generateHistory({
      target: folder,
      kind: 'folder',
      revisions: [NEWER],
      includeWorkingTree: false,
      revisionFiles: new Map([[NEWER.hash, ['single.pdf']]]),
      layoutDir: root,
      nPagesMax: 1,
    });

    assert.deepEqual(generated.layout.columns, ['Description', 'aaaaaaaaaaaa — Recolour points']);
    assert.deepEqual(generated.layout.rows, [
      ['single.pdf, page 1::vcenter', 'figs/single.pdf::page 1::resolution 150::commit aaaaaaaaaaaa'],
    ]);
  });

  it('shows a commit listed twice once, and keeps apart two that only look alike', async () => {
    const root = tree();
    const lookalike = { hash: 'aaaaaaaaaaaa' + 'e'.repeat(28), subject: NEWER.subject, date: '2026-11-19' };
    const generated = await generateHistory({
      target: path.join(root, 'figs', 'single.pdf'),
      kind: 'file',
      revisions: [NEWER, NEWER, lookalike],
      includeWorkingTree: false,
      layoutDir: root,
    });

    assert.deepEqual(generated.layout.columns, [
      'Page',
      'aaaaaaaaaaaa — Recolour points',
      'aaaaaaaaaaaa — Recolour points (2)',
    ]);
    assertRoundTrips(generated);
  });

  it('refuses to export a history with no commits in it', async () => {
    await assert.rejects(
      () => generateHistory({ target: tree(), kind: 'folder', revisions: [], includeWorkingTree: true, layoutDir: '/tmp' }),
      /at least one revision/,
    );
  });
});

describe('commitLabel', () => {
  it('shortens a full hash and leaves a revision someone typed alone', () => {
    assert.equal(abbreviateCommit(HASH), '1a2b3c4d5e6f');
    assert.equal(abbreviateCommit('abc1234'), 'abc1234');
    assert.equal(abbreviateCommit('HEAD~2'), 'HEAD~2');
    assert.equal(abbreviateCommit('feature/a-branch-longer-than-twelve'), 'feature/a-branch-longer-than-twelve');
  });

  it('is the hash alone when there is no subject to show', () => {
    assert.equal(commitLabel(HASH), '1a2b3c4d5e6f');
    assert.equal(commitLabel(HASH, ' \t '), '1a2b3c4d5e6f');
  });

  it('cuts a long subject to fifty characters, ending in an ellipsis', () => {
    const subject = 'Rework the axis labels on every diagnostic plot so they match the report template';
    const shown = commitLabel(HASH, subject).slice('1a2b3c4d5e6f — '.length);

    assert.ok(Array.from(shown).length <= 50, `"${shown}" is too long`);
    assert.ok(shown.endsWith('…'));
    assert.ok(subject.startsWith(shown.slice(0, -1)), 'the start of the subject survives');
  });

  it('drops a trailing quote, which a diff cell would strip from the name', () => {
    assert.equal(commitLabel(HASH, "Revert 'fit'"), "1a2b3c4d5e6f — Revert 'fit");
  });
});

describe('cache housekeeping', () => {
  it('measures and empties the cache', async () => {
    const root = tempDir('cache');
    mkdirSync(path.join(root, 'a'), { recursive: true });
    writeFileSync(path.join(root, 'a', 'one.png'), Buffer.alloc(1000));
    writeFileSync(path.join(root, 'two.png'), Buffer.alloc(2000));

    const before = await cacheStats(root);
    assert.equal(before.files, 2);
    assert.equal(before.bytes, 3000);

    const cleared = await clearCache(root);
    assert.deepEqual(cleared, { files: 2, bytes: 3000 });
    assert.equal((await cacheStats(root)).files, 0);
  });

  it('leaves the neighbours of an explicit root alone', async () => {
    // Clearing the real root also sweeps up the `plotexcel-…` directories older
    // versions left beside it. Given a root to clear, it must not: here that
    // would be one test deleting another's fixtures, and in the extension it
    // would be a caller's own directory.
    const root = tempDir('cache');
    const neighbour = tempDir('cache-neighbour');

    writeFileSync(path.join(root, 'one.png'), Buffer.alloc(1000));
    writeFileSync(path.join(neighbour, 'two.png'), Buffer.alloc(1000));

    const cleared = await clearCache(root);

    assert.deepEqual(cleared, { files: 1, bytes: 1000 }, 'only what was under the root it was given');
    assert.equal((await cacheStats(neighbour)).files, 1, 'the neighbour survives');
  });

  it('prunes oldest first, down to the limit', async () => {
    const root = tempDir('cache');
    const { utimesSync } = await import('node:fs');

    for (const [name, age] of [['old.png', 10_000], ['newer.png', 5000], ['newest.png', 0]] as const) {
      const file = path.join(root, name);
      writeFileSync(file, Buffer.alloc(1000));
      const when = new Date(Date.now() - age);
      utimesSync(file, when, when);
    }

    const { removed, freed } = await pruneCache(1500, root);
    assert.equal(removed, 2);
    assert.equal(freed, 2000);

    const left = await cacheStats(root);
    assert.equal(left.files, 1);
  });

  it('prints sizes a person can read', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
    assert.equal(formatBytes(1536 * 1024 * 1024), '1.5 GB');
  });
});
