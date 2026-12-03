import * as vscode from 'vscode';

import {
  abbreviateCommit,
  generateComparison,
  generateFolderComparison,
} from '../../../core/src/build/generateLayout.ts';
import { formatLayout, type LayoutFile } from '../../../core/src/layout/layoutFile.ts';
import { createGitRevisionReader } from '../../../tools/src/git.ts';
import { pageCounter, requireTrust, settings } from '../machine.ts';
import { log } from '../output.ts';
import type { SelectionState } from '../selection.ts';
import { chooseFolder, ensureProjectFolder, layoutUriFor } from '../storage.ts';

/**
 * The visual diff commands.
 *
 * Select one thing, then compare a second thing against it — the same gesture
 * as VS Code's own compare, and it sits in the same menu group. Each command
 * writes a layout and then renders it, rather than rendering directly: same
 * code path as everything else, and it leaves behind a file the user can edit
 * when the pages do not line up.
 */

export async function selectForDiffCommand(state: SelectionState, uri?: vscode.Uri): Promise<void> {
  if (uri === undefined) return;

  // No git here: Compare with Revision is offered on any plot or folder and
  // says so itself when there is no history, so asking whether this one is
  // tracked would start a process to decide nothing.
  const stat = await vscode.workspace.fs.stat(uri);

  await state.set({ uri, isFolder: stat.type === vscode.FileType.Directory });
}

export async function compareWithSelectedCommand(state: SelectionState, uri?: vscode.Uri): Promise<void> {
  if (!(await requireTrust())) return;

  const selection = state.value;
  if (selection === undefined || uri === undefined) return;

  const stat = await vscode.workspace.fs.stat(uri);
  const isFolder = stat.type === vscode.FileType.Directory;

  if (isFolder !== selection.isFolder) {
    void vscode.window.showWarningMessage(
      'plotExcel compares a file with a file, or a folder with a folder — not one of each.',
    );
    return;
  }

  await buildAndRender(
    isFolder
      ? async (layoutDir) =>
          generateFolderComparison({
            left: selection.uri.fsPath,
            right: uri.fsPath,
            layoutDir,
            resolution: settings().defaultResolution,
            nPagesMax: settings().nPagesMax,
            pageCounter: await pageCounter(layoutDir),
          })
      : async (layoutDir) =>
          generateComparison({
            first: selection.uri.fsPath,
            second: uri.fsPath,
            layoutDir,
            resolution: settings().defaultResolution,
            pageCounter: await pageCounter(layoutDir),
          }),
    uri,
    `${basename(selection.uri)}-vs-${basename(uri)}`,
  );

  await state.clear();
}

/** Two files picked together in the Explorer: no stored selection needed. */
export async function compareTwoSelectedCommand(_uri?: vscode.Uri, uris?: vscode.Uri[]): Promise<void> {
  if (!(await requireTrust())) return;

  const [first, second] = uris ?? [];
  if (first === undefined || second === undefined) {
    void vscode.window.showWarningMessage('Select exactly two files to compare them.');
    return;
  }

  await buildAndRender(
    async (layoutDir) =>
      generateComparison({
        first: first.fsPath,
        second: second.fsPath,
        layoutDir,
        resolution: settings().defaultResolution,
        pageCounter: await pageCounter(layoutDir),
      }),
    first,
    `${basename(first)}-vs-${basename(second)}`,
  );
}

export async function compareWithRevisionCommand(state: SelectionState, uri?: vscode.Uri): Promise<void> {
  if (!(await requireTrust())) return;

  // The right-clicked resource wins over the stored selection, so this works
  // straight from the Explorer as well as after Select for Visual Diff.
  const target = uri ?? state.value?.uri;
  if (target === undefined) {
    void vscode.window.showWarningMessage('Right-click a plot or a folder of plots and choose Compare with Revision.');
    return;
  }

  const git = createGitRevisionReader();
  const isFolder = await isDirectory(target);
  const revisions = await git.listRevisions(target.fsPath, 40);

  if (revisions.length === 0) {
    void vscode.window.showWarningMessage(
      `${basename(target)} has no history in git, so there is no earlier version to compare against.`,
    );
    return;
  }

  const picked = await vscode.window.showQuickPick(
    revisions.map((revision) => ({
      label: revision.subject,
      description: `${revision.shortHash}  ${revision.date}`,
      detail: revision.author,
      revision,
    })),
    { placeHolder: `Compare ${basename(target)} against which version?`, matchOnDescription: true },
  );

  if (picked === undefined) return;

  const commit = picked.revision.hash;
  const revision = { commitSubject: picked.revision.subject, commitDate: picked.revision.date };
  // The same twelve characters the layout's `::commit` cells use, rather than
  // git's `%h`, whose length depends on the size of the repository.
  const name = `${basename(target)}-vs-${abbreviateCommit(commit)}`;
  const configuration = settings();

  if (isFolder) {
    // Both sides' file lists are needed and only one is on disk, so git is
    // asked what the folder held then.
    const commitFiles = await git.listFiles(target.fsPath, commit);

    await buildAndRender(
      async (layoutDir) =>
        generateFolderComparison({
          left: target.fsPath,
          commit,
          ...revision,
          ...(commitFiles === undefined ? {} : { commitFiles }),
          layoutDir,
          resolution: configuration.defaultResolution,
          nPagesMax: configuration.nPagesMax,
          pageCounter: await pageCounter(layoutDir),
        }),
      target,
      name,
    );
  } else {
    await buildAndRender(
      async (layoutDir) =>
        generateComparison({
          first: target.fsPath,
          commit,
          ...revision,
          layoutDir,
          resolution: configuration.defaultResolution,
          pageCounter: await pageCounter(layoutDir),
        }),
      target,
      name,
    );
  }

  await state.clear();
}

export async function isDirectory(uri: vscode.Uri): Promise<boolean> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    return stat.type === vscode.FileType.Directory;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------- //

/**
 * Write a generated layout to the project folder, then render it. The history
 * export shares it: the same flow, with a column per commit instead of a pair.
 */
export async function buildAndRender(
  build: (layoutDir: string) => Promise<{ layout: LayoutFile }> | { layout: LayoutFile },
  near: vscode.Uri,
  name: string,
  what = 'comparison',
): Promise<void> {
  const folder = await chooseFolder(near);
  if (folder === undefined) return;

  const paths = await ensureProjectFolder(folder);
  const destination = await layoutUriFor(paths, name);
  const layoutDir = vscode.Uri.joinPath(destination, '..').fsPath;

  const generated = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: `plotExcel: preparing ${what}…` },
    async () => build(layoutDir),
  );

  await vscode.workspace.fs.writeFile(destination, Buffer.from(formatLayout(generated.layout), 'utf8'));
  log().info(`Layout for the ${what} written to ${vscode.workspace.asRelativePath(destination)}.`);

  await vscode.commands.executeCommand('plotexcel.render', destination);
}

export function basename(uri: vscode.Uri): string {
  const parts = uri.path.split('/').filter((part) => part.length > 0);
  const last = parts[parts.length - 1] ?? 'plot';
  return last.replace(/\.[^.]+$/, '');
}
