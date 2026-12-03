import assert from 'node:assert/strict';
import path from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';

import { tempDir } from '../../core/test/tmpdir.ts';
import { installStub, loadVscode, repositoryRoot, type Recorder, type StubState } from './harness.ts';

/**
 * From a folder of plots to an open workbook, without stopping on the way.
 *
 * Generating a layout used to open it in an editor and wait for "Render it",
 * and a render that finished then asked whether to open what it had made.
 * Both are now settings, on by default, and these tests drive the commands
 * against the stub to check what the person sees with each of them: which
 * command ran, what was opened, and which buttons were offered.
 */

installStub();

const fixtures = path.join(repositoryRoot, 'packages/core/test/fixtures/png');
const slashed = (value: string) => value.replace(/\\/g, '/');

describe('generating a layout', () => {
  let recorder: Recorder;
  let state: StubState;
  let vscode: typeof import('vscode');
  let generate: typeof import('../src/commands/generate.ts');

  before(async () => {
    ({ recorder, state } = await loadVscode());
    vscode = await import('vscode');
    generate = await import('../src/commands/generate.ts');
  });

  beforeEach(() => {
    recorder.reset();
    const root = tempDir('extension-generate');
    state.workspaceFolders = [{ uri: vscode.Uri.file(root), name: 'workspace', index: 0 }];
    state.directories = [slashed(fixtures)];
    state.files = {
      [slashed(path.join(fixtures, 'gray.png'))]: 'png',
      [slashed(path.join(fixtures, 'rgba.png'))]: 'png',
    };
  });

  const renders = () => recorder.executed.filter((entry) => entry.name === 'plotexcel.render');

  it('renders the layout it wrote, without opening it in an editor', async () => {
    await generate.generateLayoutCommand(vscode.Uri.file(fixtures));

    const [render] = renders();
    const layout = render?.args[0] as { path: string } | undefined;

    assert.ok(layout !== undefined, 'plotexcel.render was never run');
    assert.match(layout.path, /\.plotexcel\/layouts\/png\.plotexcel\.tsv$/);
    assert.ok(state.files?.[layout.path] !== undefined, 'the render was handed a layout that was never written');
    assert.deepEqual(recorder.opened, [], 'the layout should stay on disk, not open in an editor');
    assert.ok(
      !recorder.messages.some((shown) => shown.actions?.includes('Render it')),
      'there is nothing left to press Render it for',
    );
  });

  it('does the same for plots laid out side by side', async () => {
    await generate.layoutSideBySideCommand(undefined, [
      vscode.Uri.file(path.join(fixtures, 'gray.png')),
      vscode.Uri.file(path.join(fixtures, 'rgba.png')),
    ]);

    assert.equal(renders().length, 1);
    assert.deepEqual(recorder.opened, []);
  });

  it('opens the layout and offers Render it when renderAfterGenerate is off', async () => {
    state.settings = { 'plotexcel.renderAfterGenerate': false };

    await generate.generateLayoutCommand(vscode.Uri.file(fixtures));

    assert.equal(recorder.opened.length, 1, 'the layout should open to be edited');
    assert.ok(recorder.messages.some((shown) => shown.actions?.includes('Render it')));
    // The stub dismisses every notification, so nothing presses the button.
    assert.deepEqual(renders(), []);
  });
});

describe('finishing a render', () => {
  let recorder: Recorder;
  let state: StubState;
  let vscode: typeof import('vscode');
  let render: typeof import('../src/commands/render.ts');
  let layoutPath: string;

  before(async () => {
    ({ recorder, state } = await loadVscode());
    vscode = await import('vscode');
    render = await import('../src/commands/render.ts');
  });

  beforeEach(() => {
    recorder.reset();
    const root = tempDir('extension-render');
    state.workspaceFolders = [{ uri: vscode.Uri.file(root), name: 'workspace', index: 0 }];
    layoutPath = path.join(root, '.plotexcel', 'layouts', 'plots.plotexcel.tsv');
  });

  /** A layout of real plots, plus one that is not there when `broken` is set. */
  function arrangeLayout(broken: boolean): void {
    const plot = slashed(path.relative(path.dirname(layoutPath), path.join(fixtures, 'rgba.png')));
    const rows = ['Plot', plot, ...(broken ? ['no-such-plot.png'] : [])];
    state.files = { [slashed(layoutPath)]: `${rows.join('\n')}\n` };
  }

  const buttons = () => recorder.messages.flatMap((shown) => shown.actions ?? []);

  it('opens the workbook and offers no buttons when every cell rendered', async () => {
    arrangeLayout(false);

    await render.renderCommand(vscode.Uri.file(layoutPath));

    assert.equal(recorder.external.length, 1, 'the workbook should have been opened');
    assert.match(recorder.external[0]!.fsPath, /\.xlsx$/);
    assert.ok(!buttons().includes('Open') && !buttons().includes('Reveal in File Explorer'));
    assert.equal(recorder.statusBar.length, 1, 'a finished render is worth a line in the status bar');
    assert.match(recorder.statusBar[0]!, /Rendered 1 cells/);
  });

  it('opens the workbook anyway when a cell failed, and offers only the details', async () => {
    arrangeLayout(true);

    await render.renderCommand(vscode.Uri.file(layoutPath));

    assert.equal(recorder.external.length, 1, 'a failed cell is a placeholder in the workbook, so it should open');

    const warning = recorder.messages.find((shown) => shown.kind === 'warning' && /could not be produced/.test(shown.message));
    assert.ok(warning !== undefined, 'a failed cell has to be said out loud, not only in the log');
    assert.deepEqual(warning.actions, ['Show details']);
  });

  it('asks with Open and Reveal instead when openAfterRender is off', async () => {
    arrangeLayout(false);
    state.settings = { 'plotexcel.openAfterRender': false };

    await render.renderCommand(vscode.Uri.file(layoutPath));

    assert.deepEqual(recorder.external, [], 'nothing should open on its own');
    assert.deepEqual(recorder.statusBar, []);
    assert.deepEqual(buttons(), ['Open', 'Reveal in File Explorer']);
  });
});
