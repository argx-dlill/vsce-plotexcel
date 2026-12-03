import * as vscode from 'vscode';

import { generateHistory } from '../../../core/src/build/generateLayout.ts';
import { createGitRevisionReader } from '../../../tools/src/git.ts';
import { pageCounter, requireTrust, settings } from '../machine.ts';
import type { SelectionState } from '../selection.ts';
import { basename, buildAndRender, isDirectory } from './compare.ts';

/**
 * A plot's history as a workbook: one column per commit, newest first.
 *
 * Compare with Revision shows one earlier version against now; this shows
 * the last few next to each other, which is how "when did this plot change"
 * gets answered without comparing pair after pair. How many is a setting
 * rather than a question, because every column multiplies the render.
 */
export async function exportHistoryCommand(state: SelectionState, uri?: vscode.Uri): Promise<void> {
  if (!(await requireTrust())) return;

  // The right-clicked resource wins over the stored selection, as in Compare
  // with Revision, so the palette entry works after Select for Visual Diff.
  const target = uri ?? state.value?.uri;
  if (target === undefined) {
    void vscode.window.showWarningMessage(
      'Right-click a plot or a folder of plots and choose Export Git History to Workbook.',
    );
    return;
  }

  const git = createGitRevisionReader();
  const configuration = settings();
  const isFolder = await isDirectory(target);
  // A hand-edited setting can be zero or a fraction, and `git log -n0` lists
  // nothing, which would read as "no history".
  const limit = Math.max(1, Math.floor(configuration.historyMaxCommits));
  const revisions = await git.listRevisions(target.fsPath, limit);

  if (revisions.length === 0) {
    void vscode.window.showWarningMessage(
      `${basename(target)} has no history in git, so there are no earlier versions to export.`,
    );
    return;
  }

  // One commit at a time: each is a git process, and ten at once gains little
  // over a command that already takes seconds to render.
  const revisionFiles = new Map<string, readonly string[]>();
  if (isFolder) {
    for (const revision of revisions) {
      const files = await git.listFiles(target.fsPath, revision.hash);
      if (files !== undefined) revisionFiles.set(revision.hash, files);
    }
  }

  const includeWorkingTree = await git.hasUncommittedChanges(target.fsPath);

  await buildAndRender(
    async (layoutDir) =>
      generateHistory({
        target: target.fsPath,
        kind: isFolder ? 'folder' : 'file',
        revisions,
        includeWorkingTree,
        revisionFiles,
        layoutDir,
        resolution: configuration.defaultResolution,
        nPagesMax: configuration.nPagesMax,
        pageCounter: await pageCounter(layoutDir),
      }),
    target,
    `${basename(target)}-history`,
    'history',
  );
}
