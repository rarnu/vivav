import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createDefaultDocument } from '../../core/registry/factory';
import { insertFromPalette } from '../../core/model/commands';
import { parseFormDocumentJson, serializeFormDocument } from '../../core/schema';
import { formatGoSource, generateFormGo } from '../../core/codegen/generate';
import type { SessionCoordinator } from '../../extension/sessionCoordinator';
import type { FormDocument } from '../../core/types';

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(fn: () => T | Promise<T>, cond: (v: T) => boolean, timeoutMs: number, label: string): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (cond(v)) return v;
    await sleep(250);
  }
  throw new Error('Timed out waiting for: ' + label);
}

export async function run(): Promise<void> {
  const workspaceDir = process.env.VIVAV_TEST_WORKSPACE!;
  assert.ok(workspaceDir && fs.existsSync(path.join(workspaceDir, 'go.mod')), 'fixture workspace with go.mod must exist');

  const ext = vscode.extensions.getExtension('rarnu.vivav');
  assert.ok(ext, 'extension rarnu.vivav found');
  const api = await ext!.activate() as { coordinator: SessionCoordinator };
  const coord = api.coordinator;
  assert.ok(coord, 'coordinator exposed from activate()');
  console.log('[vivav-it] extension activated');

  // Build initial form document with a Card containing a Button and TextField
  let doc = createDefaultDocument({
    structName: 'DemoForm', fileBase: 'demo', packageName: 'main', businessModel: 'DemoModel',
    title: '演示窗口', width: 680, height: 480
  });
  const cardRes = insertFromPalette(doc, { paletteItemId: 'ctl:viva.card.Card', localPoint: { left: 40, top: 40 } });
  doc = cardRes.doc;
  const cardId = cardRes.nodeId;
  const btnRes = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button', targetParentId: cardId, targetSlotId: 'content' });
  doc = btnRes.doc;
  const btnId = btnRes.nodeId;
  doc.root.slots![0].children.find((n) => n.id === cardId)!.slots!.find((s) => s.id === 'content')!.children.find((n) => n.id === btnId)!.props.label = '点击测试';

  const markerPath = path.join(workspaceDir, 'preview-clicked.marker');

  const formJsonPath = path.join(workspaceDir, 'demo.form.json');
  const formGoPath = path.join(workspaceDir, 'demo_form.go');
  const logicPath = path.join(workspaceDir, 'demo.go');

  fs.writeFileSync(formJsonPath, serializeFormDocument(doc));
  fs.writeFileSync(formGoPath, formatGoSource(generateFormGo(doc).rawCode).code);
  fs.writeFileSync(logicPath, `package main

import "os"

type DemoModel struct{}

func (m *DemoForm) InitialCheck() {
	_ = os.WriteFile
}
`);

  // Open custom designer editor
  await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(formJsonPath), 'vivav.formDesigner');
  const docUriStr = vscode.Uri.file(formJsonPath).toString();
  await waitFor(() => coord.getEntry(docUriStr)?.doc, (d) => Boolean(d), 15000, 'custom designer session doc loaded');
  console.log('[vivav-it] custom designer opened and loaded');

  // Open sidebar tool palette + secondary sidebar object inspector containers
  await vscode.commands.executeCommand('workbench.view.extension.vivav');
  await sleep(1200);
  await vscode.commands.executeCommand('workbench.view.extension.vivavInspectorContainer');
  await sleep(1200);
  console.log('[vivav-it] palette and inspector views resolved');

  // 1. Automated UI insert modifies .form.json and xxx_form.go, NEVER xxx.go
  const logicBeforeUI = fs.readFileSync(logicPath, 'utf8');
  await coord.handleDesignerMessage(docUriStr, {
    type: 'insertPaletteItem', paletteItemId: 'ctl:viva.ui.Slider',
    targetParentId: cardId, targetSlotId: 'content'
  });
  await waitFor(() => fs.readFileSync(formGoPath, 'utf8'), (txt) => txt.includes('ui.Slider('), 10000, 'xxx_form.go includes Slider');
  await sleep(300);
  assert.strictEqual(fs.readFileSync(logicPath, 'utf8'), logicBeforeUI, 'xxx.go must NOT change during automated UI codegen');
  const docAfterSlider = parseFormDocumentJson(fs.readFileSync(formJsonPath, 'utf8')).doc!;
  assert.ok(hasSliderInCard(docAfterSlider, cardId));
  console.log('[vivav-it] UI codegen isolated to xxx_form.go OK');

  // 2. Event double-click generates Sender stub in xxx.go, binding in xxx_form.go, and jumps cursor inside body
  await coord.handleDesignerMessage(docUriStr, {
    type: 'triggerEvent', nodeId: btnId, eventId: 'click', action: 'activate'
  });
  const logicWithHandler = await waitFor(
    () => fs.readFileSync(logicPath, 'utf8'),
    (txt) => txt.includes('sender Sender'),
    10000, 'xxx.go event stub appended with Sender param'
  );
  assert.ok(logicWithHandler.includes('func (m *DemoForm) Button') || logicWithHandler.includes('Click(sender Sender)'));
  await waitFor(() => fs.readFileSync(formGoPath, 'utf8'), (txt) => txt.includes('sender Sender') || txt.includes('m.') && txt.includes('Sender{'), 10000, 'xxx_form.go has Sender binding');
  await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath, (p) => p === logicPath, 8000, 'editor switched to xxx.go');

  const docWithEvent = parseFormDocumentJson(fs.readFileSync(formJsonPath, 'utf8')).doc!;
  const boundBtn = findNodeByIdLocal(docWithEvent.root, btnId)!;
  const methodName = boundBtn.events['click'];
  assert.ok(methodName, 'event method name recorded in JSON');
  const activeEditor = vscode.window.activeTextEditor!;
  const methodsMatches = logicWithHandler.split(`func (m *DemoForm) ${methodName}(`).length - 1;
  assert.strictEqual(methodsMatches, 1, 'exactly one handler method appended');

  // Inject business logic into handler body to test run-preview clicks execute it
  const fullDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(logicPath));
  const fnHeader = `func (m *DemoForm) ${methodName}(sender Sender) {`;
  const startIdx = fullDoc.getText().indexOf(fnHeader);
  assert.ok(startIdx >= 0, 'stub method header found in xxx.go: ' + fullDoc.getText().slice(-400));
  const closeBraceIdx = fullDoc.getText().indexOf('\n}', startIdx);
  const edit = new vscode.WorkspaceEdit();
  const bodyInsertOffset = closeBraceIdx;
  edit.insert(fullDoc.uri, fullDoc.positionAt(bodyInsertOffset), `\t_ = os.WriteFile(${JSON.stringify(markerPath)}, []byte("hit"), 0644)\n`);
  await vscode.workspace.applyEdit(edit);
  await fullDoc.save();

  // Re-activate bound event -> should jump, NOT append duplicate
  await coord.handleDesignerMessage(docUriStr, { type: 'triggerEvent', nodeId: btnId, eventId: 'click', action: 'activate' });
  await sleep(500);
  const logicAfterSecond = fs.readFileSync(logicPath, 'utf8');
  assert.strictEqual(logicAfterSecond.split(`func (m *DemoForm) ${methodName}(`).length - 1, 1, 'double-click existing event does not duplicate method');
  console.log('[vivav-it] event stub + jump + non-duplication OK');

  // 3. Undo/Redo via coordinator history (step back across event-bind + slider insert commits)
  for (let i = 0; i < 6; i++) {
    const cur = parseFormDocumentJson(fs.readFileSync(formJsonPath, 'utf8')).doc!;
    if (!hasSliderInCard(cur, cardId)) break;
    await coord.handleDesignerMessage(docUriStr, { type: 'undo' });
    await sleep(500);
  }
  await waitFor(
    () => parseFormDocumentJson(fs.readFileSync(formJsonPath, 'utf8')).doc!,
    (d) => !hasSliderInCard(d, cardId),
    8000, 'undo removes Slider from .form.json'
  );
  for (let i = 0; i < 6; i++) {
    const cur = parseFormDocumentJson(fs.readFileSync(formJsonPath, 'utf8')).doc!;
    if (hasSliderInCard(cur, cardId)) break;
    await coord.handleDesignerMessage(docUriStr, { type: 'redo' });
    await sleep(500);
  }
  await waitFor(
    () => parseFormDocumentJson(fs.readFileSync(formJsonPath, 'utf8')).doc!,
    (d) => hasSliderInCard(d, cardId),
    8000, 'redo restores Slider'
  );
  console.log('[vivav-it] undo/redo OK');

  // Ensure event binding is bound (undo test above may have unwound the event binding commit)
  await coord.handleDesignerMessage(docUriStr, { type: 'bindEventName', nodeId: btnId, eventId: 'click', methodName });
  await sleep(500);
  // 4. Delete xxx_form.go -> file watcher auto-regenerates it from .form.json
  await coord.handleDesignerMessage(docUriStr, { type: 'regenerate' });
  await sleep(600);
  const beforeDeleteGo = fs.readFileSync(formGoPath, 'utf8');
  await vscode.workspace.fs.delete(vscode.Uri.file(formGoPath));
  await waitFor(() => fs.existsSync(formGoPath), (exists) => exists, 10000, 'xxx_form.go auto-rebuilt after deletion');
  await sleep(400);
  const rebuiltGo = fs.readFileSync(formGoPath, 'utf8');
  assert.ok(rebuiltGo.includes('// Code generated by vivav'), 'rebuilt file has DO NOT EDIT header');
  assert.ok(rebuiltGo.includes(methodName), 'rebuilt file includes event binding');
  assert.ok(beforeDeleteGo.includes(methodName));
  console.log('[vivav-it] delete xxx_form.go auto-regeneration OK');

  // 5. Live preview produces real Viva frame and click triggers xxx.go business logic on disk
  await waitFor(() => coord.getEntry(docUriStr)?.lastFrame, (f) => Boolean(f && f.pngBase64.length > 500), 60000, 'live preview first frame from VS Code session');
  const entry = coord.getEntry(docUriStr)!;
  const btnBounds = entry.lastFrame!.nodeBounds[btnId];
  assert.ok(btnBounds && btnBounds.w > 10, `button bounds mapped in live preview: ${JSON.stringify(btnBounds)}`);

  // Make sure business edit saved earlier is in preview build -> trigger explicit regenerate/update now
  await coord.handleDesignerMessage(docUriStr, { type: 'regenerate' });
  await sleep(2500);
  const frameNow = coord.getEntry(docUriStr)!.lastFrame!;
  const btnNow = frameNow.nodeBounds[btnId] || btnBounds;
  const previewApi = (coord as unknown as { preview: { sendInput(k: string, a: string, args: Record<string, unknown>): Promise<unknown> } }).preview;
  if (fs.existsSync(markerPath)) fs.rmSync(markerPath);
  await previewApi.sendInput(entry.formKey, 'click', { x: btnNow.x + btnNow.w / 2, y: btnNow.y + btnNow.h / 2 });
  await waitFor(() => fs.existsSync(markerPath), (v) => v, 10000, 'preview click executes xxx.go handler writing marker file');
  console.log('[vivav-it] live preview frame + click business execution OK');

  // Metadata registry assertions: all 116 doc items mapped, no Card fallback, sync command registered
  const reg = await import('../../core/registry');
  assert.strictEqual(reg.DOC_PALETTE_ITEMS.length, 116, 'doc palette has 116 items');
  for (const item of reg.DOC_PALETTE_ITEMS) {
    if (item.catalogId !== 'card') assert.notStrictEqual(item.controlSpecId, 'viva.card.Card', item.catalogId + ' must not fall back to Card');
  }
  const allCmds = await vscode.commands.getCommands(true);
  assert.ok(allCmds.includes('vivav.syncVivaMeta'), 'vivav.syncVivaMeta command is registered');
  console.log('[vivav-it] metadata registry 116 mapping + sync command OK');

  console.log('VIVAV_INTEGRATION_ALL_PASSED');
}

function findNodeByIdLocal(root: import('../../core/types').NodeSpec, id: string): import('../../core/types').NodeSpec | undefined {
  if (root.id === id) return root;
  for (const s of root.slots ?? []) {
    for (const c of s.children) {
      const f = findNodeByIdLocal(c, id);
      if (f) return f;
    }
  }
  return undefined;
}

function hasSliderInCard(doc: FormDocument, cardId: string): boolean {
  const card = findNodeByIdLocal(doc.root, cardId);
  const content = card?.slots?.find((s) => s.id === 'content');
  return Boolean(content && content.children.some((n) => n.type === 'viva.ui.Slider'));
}
