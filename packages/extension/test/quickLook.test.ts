import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';

import { tempDir } from '../../core/test/tmpdir.ts';
import { createMupdfRenderer } from '../../tools/src/renderers/mupdf.ts';
import { installStub, loadVscode, type Recorder, type StubState } from './harness.ts';

/**
 * Quick Look at a document with more than one page.
 *
 * It used to show page 1 and nothing else, so a multi-page PDF could only be
 * looked at whole by generating a layout. Now a short document is shown whole,
 * in a grid, and a long one asks which pages first. These drive the command
 * against the stub and check what was asked, what was rendered and what the
 * panel holds.
 */

installStub();

/**
 * A real PDF of `pages` blank pages, small enough to write by hand.
 *
 * The cross-reference table is computed, not approximated: MuPDF would repair
 * a wrong one, but quietly, and a test fixture should not need repairing.
 */
function blankPdf(pages: number): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, index) => `${index + 3} 0 R`).join(' ')}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 144 144] >>'),
  ];

  let text = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(text.length);
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }

  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) text += `${String(offset).padStart(10, '0')} 00000 n \n`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  return Buffer.from(text, 'latin1');
}

describe('quick look at a document with several pages', () => {
  let recorder: Recorder;
  let state: StubState;
  let vscode: typeof import('vscode');
  let preview: typeof import('../src/commands/preview.ts');
  let folder: string;
  let canRender: boolean;

  before(async () => {
    ({ recorder, state } = await loadVscode());
    vscode = await import('vscode');
    preview = await import('../src/commands/preview.ts');
    folder = tempDir('extension-quicklook');
    // A clone that has not run `npm install` has no MuPDF, and then nothing
    // here can render; the questions asked are still checked.
    canRender = (await createMupdfRenderer(undefined)) !== undefined;
  });

  beforeEach(() => {
    recorder.reset();
  });

  function pdf(name: string, pages: number): import('vscode').Uri {
    const file = path.join(folder, name);
    writeFileSync(file, blankPdf(pages));
    return vscode.Uri.file(file);
  }

  const figures = (html: string) => [...html.matchAll(/<figure data-page="(\d+)"/g)].map((match) => Number(match[1]));

  it('shows every page of a short document in a 2×2 grid, without asking', async (t) => {
    const uri = pdf('four.pdf', 4);
    if (!canRender) return t.skip('MuPDF is not installed here');

    await preview.quickLookCommand(uri);

    assert.deepEqual(recorder.inputs, [], 'four pages is few enough to show without asking');
    const [panel] = recorder.panels;
    assert.ok(panel !== undefined, 'no panel was opened');
    assert.equal(panel.title, 'four.pdf — pages 1–4');
    assert.deepEqual(figures(panel.webview.html), [1, 2, 3, 4]);
    assert.match(panel.webview.html, /grid-template-columns: repeat\(2,/);
  });

  it('asks which pages of a long document, with an example of how to write them', async () => {
    const uri = pdf('seven.pdf', 7);

    await preview.quickLookCommand(uri);

    const [asked] = recorder.inputs;
    assert.ok(asked !== undefined, 'seven pages should prompt for a choice');
    assert.match(asked.prompt ?? '', /7 pages/);
    assert.match(`${asked.prompt} ${asked.placeHolder}`, /1,4-6,9/);
    assert.deepEqual(recorder.panels, [], 'dismissing the question should render nothing');
  });

  it('shows the pages that were named, and only those', async (t) => {
    const uri = pdf('nine.pdf', 9);
    if (!canRender) return t.skip('MuPDF is not installed here');
    state.inputAnswers = ['9, 2-3'];

    await preview.quickLookCommand(uri);

    const [panel] = recorder.panels;
    assert.ok(panel !== undefined, 'no panel was opened');
    assert.equal(panel.title, 'nine.pdf — pages 2–3, 9');
    assert.deepEqual(figures(panel.webview.html), [2, 3, 9]);
  });

  it('will not take a page past the end of the document', async () => {
    const uri = pdf('six.pdf', 6);
    state.inputAnswers = ['5-8'];

    await preview.quickLookCommand(uri);

    assert.match(recorder.inputs[0]?.refusal ?? '', /6 pages, so 8 is past the end/);
    assert.deepEqual(recorder.panels, []);
  });

  it('opens a one-page document in the image viewer, as it always did', async (t) => {
    const uri = pdf('one.pdf', 1);
    if (!canRender) return t.skip('MuPDF is not installed here');

    await preview.quickLookCommand(uri);

    assert.deepEqual(recorder.inputs, []);
    assert.deepEqual(recorder.panels, []);
    assert.ok(recorder.executed.some((entry) => entry.name === 'vscode.open'));
  });
});

describe('the quick look grid', () => {
  let preview: typeof import('../src/commands/preview.ts');

  before(async () => {
    await loadVscode();
    preview = await import('../src/commands/preview.ts');
  });

  it('puts two pages side by side, four in a square, and more as near square as they go', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 9, 10, 16].map((count) => preview.gridColumns(count)), [1, 2, 2, 2, 3, 3, 4, 4]);
  });

  it('writes a selection back the way a person would type it', () => {
    assert.equal(preview.describePages([1, 2, 3, 4]), 'pages 1–4');
    assert.equal(preview.describePages([1, 4, 5, 6, 9]), 'pages 1, 4–6, 9');
    assert.equal(preview.describePages([3]), 'page 3');
  });

  it('labels a page that could not be rendered with the reason, escaped', () => {
    const html = preview.pagesGrid([
      { page: 1, base64: 'AAAA' },
      { page: 2, base64: 'AAAA', issue: 'Page <2> is "missing"' },
    ]);

    assert.match(html, /Page 2 — Page &#60;2&#62; is &#34;missing&#34;/);
    assert.doesNotMatch(html, /<2>/);
  });
});
