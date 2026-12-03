import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';

import { parseLayout } from '../../core/src/layout/layoutFile.ts';
import { tempDir } from '../../core/test/tmpdir.ts';
import { installStub, loadVscode, repositoryRoot, type Recorder, type StubState } from './harness.ts';

/**
 * Export Git History to Workbook, against a real repository.
 *
 * git is real here and the editor is the stub: the command runs `git log`,
 * `ls-tree` and `status` on a scratch repository, and what it hands to
 * `plotexcel.render` is read back from the stub's file system. Each test
 * checks the columns, because they are the whole point — one per commit,
 * newest first, and a working-tree column only when there is something
 * uncommitted to show in it.
 */

installStub();

const fixtures = path.join(repositoryRoot, 'packages/core/test/fixtures/png');
const slashed = (value: string) => value.replace(/\\/g, '/');

describe('exporting git history', () => {
  let recorder: Recorder;
  let state: StubState;
  let vscode: typeof import('vscode');
  let history: typeof import('../src/commands/history.ts');
  let selection: import('../src/selection.ts').SelectionState;
  let repository: string;
  let figures: string;
  let hashes: string[];

  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repository, ...args], { stdio: 'pipe' }).toString('utf8').trim();

  before(async () => {
    ({ recorder, state } = await loadVscode());
    vscode = await import('vscode');
    history = await import('../src/commands/history.ts');
    const { SelectionState } = await import('../src/selection.ts');
    selection = new SelectionState();
  });

  beforeEach(() => {
    recorder.reset();

    repository = tempDir('extension-history');
    figures = path.join(repository, 'figs');
    mkdirSync(figures);

    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');

    copyFileSync(path.join(fixtures, 'gray.png'), path.join(figures, 'fit.png'));
    git('add', '.');
    git('commit', '-q', '-m', 'Add fit');

    copyFileSync(path.join(fixtures, 'rgba.png'), path.join(figures, 'fit.png'));
    copyFileSync(path.join(fixtures, 'gray.png'), path.join(figures, 'residuals.png'));
    git('add', '.');
    git('commit', '-q', '-m', 'Recolour fit, add residuals');

    hashes = git('log', '--format=%H').split('\n');

    state.workspaceFolders = [{ uri: vscode.Uri.file(repository), name: 'workspace', index: 0 }];
    state.directories = [slashed(figures)];
    state.files = {};
    state.settings = {};
  });

  /** The layout handed to the render, as columns and rows. */
  function rendered(): { columns: readonly string[]; rows: readonly (readonly string[])[] } {
    const render = recorder.executed.find((entry) => entry.name === 'plotexcel.render');
    const layout = render?.args[0] as { path: string } | undefined;
    assert.ok(layout !== undefined, 'plotexcel.render was never run');

    const text = state.files?.[layout.path];
    assert.ok(text !== undefined, 'the render was handed a layout that was never written');

    const { layout: parsed, diagnostics } = parseLayout(text.toString());
    assert.deepEqual(diagnostics, []);
    return parsed;
  }

  const short = (index: number) => hashes[index]!.slice(0, 12);

  it('writes a column per commit, newest first, and renders it', async () => {
    await history.exportHistoryCommand(selection, vscode.Uri.file(path.join(figures, 'fit.png')));

    const layout = rendered();
    assert.deepEqual(layout.columns, ['Page', `${short(0)} — Recolour fit, add residuals`, `${short(1)} — Add fit`]);
    assert.match(layout.rows[0]![1]!, new RegExp(`fit\\.png::page 1::resolution 150::commit ${short(0)}$`));
    const render = recorder.executed.find((entry) => entry.name === 'plotexcel.render');
    assert.match((render?.args[0] as { path: string }).path, /\.plotexcel\/layouts\/fit-history\.plotexcel\.tsv$/);
  });

  it('adds a working-tree column when the file has uncommitted changes', async () => {
    copyFileSync(path.join(fixtures, 'gray.png'), path.join(figures, 'fit.png'));

    await history.exportHistoryCommand(selection, vscode.Uri.file(path.join(figures, 'fit.png')));

    assert.equal(rendered().columns[1], 'Working tree');
  });

  it('pairs the files of a folder by path, with a gap where a commit did not hold one', async () => {
    await history.exportHistoryCommand(selection, vscode.Uri.file(figures));

    const layout = rendered();
    assert.equal(layout.columns[0], 'Description');
    assert.equal(layout.columns.length, 3, 'a clean folder gets no working-tree column');

    const residuals = layout.rows.find((row) => row[0]!.startsWith('residuals.png'));
    assert.ok(residuals !== undefined);
    assert.match(residuals[1]!, new RegExp(`::commit ${short(0)}$`));
    assert.equal(residuals[2], '', 'residuals.png did not exist in the first commit');
  });

  it('shows no more commits than historyMaxCommits allows', async () => {
    state.settings = { 'plotexcel.historyMaxCommits': 1 };

    await history.exportHistoryCommand(selection, vscode.Uri.file(path.join(figures, 'fit.png')));

    assert.deepEqual(rendered().columns, ['Page', `${short(0)} — Recolour fit, add residuals`]);
  });

  it('says so, and renders nothing, for a plot git has never seen', async () => {
    const loose = path.join(figures, 'loose.png');
    copyFileSync(path.join(fixtures, 'gray.png'), loose);

    await history.exportHistoryCommand(selection, vscode.Uri.file(loose));

    assert.ok(recorder.messages.some((shown) => shown.kind === 'warning' && /no history in git/.test(shown.message)));
    assert.ok(!recorder.executed.some((entry) => entry.name === 'plotexcel.render'));
  });
});
