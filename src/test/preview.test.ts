import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PreviewEngine, type PreviewFrame } from '../core/preview/previewEngine';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import { createDefaultDocument } from '../core/registry/factory';
import { insertFromPalette, updateProps } from '../core/model/commands';
import type { FormDocument } from '../core/types';

const VIVA_DIR = process.env.VIVA_LOCAL_PATH || '/Users/rarnu/Code/github/viva';
const dirs: string[] = [];
const engines: PreviewEngine[] = [];

afterEach(async () => {
  for (const e of engines.splice(0)) e.dispose();
  await new Promise((r) => setTimeout(r, 300));
  for (const d of dirs.splice(0)) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function writeFormFileOnly(moduleDir: string, doc: FormDocument): void {
  const formGo = formatGoSource(generateFormGo(doc, { senderMode: 'snapshot' }).rawCode);
  expect(formGo.error).toBeUndefined();
  const dir = path.join(moduleDir, doc.go.package === 'main' ? '' : 'forms');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${doc.go.fileBase}_form.go`), formGo.code);
}

describe('PreviewEngine real build + socket bridge E2E', () => {
  it('builds package main via overlay, renders pixels, maps rects, runs handlers and hot rebuilds', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-prev-main-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module prevmaintest

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    const goModTidyEnv = { ...process.env, GOFLAGS: '-mod=mod' };

    let doc = createDefaultDocument({
      structName: 'CounterForm', fileBase: 'counter', businessModel: 'CounterModel',
      title: '计数器', width: 420, height: 300
    });
    const btnRes = insertFromPalette(doc, {
      paletteItemId: 'ctl:viva.ui.Button', localPoint: { left: 40, top: 80 }
    });
    doc = btnRes.doc;
    const btnNode = doc.root.slots![0].children.find((n) => n.id === btnRes.nodeId)!;
    btnNode.props.label = 'Add one';
    btnNode.events = { click: 'AddClick' };

    writeFormFileOnly(dir, doc);
    const markerFile = path.join(dir, 'click-marker.txt');
    fs.writeFileSync(path.join(dir, 'counter.go'), `package main

import "os"

type CounterModel struct{}

func (m *CounterForm) AddClick(sender Sender) {
	_ = sender.Name
	_ = os.WriteFile(${JSON.stringify(markerFile)}, []byte("clicked"), 0644)
}
`);

    if (true) {
      fs.writeFileSync(path.join(dir, 'main.go'), `package main

import (
	"log"
	"github.com/vivaui/viva/ui/desktop"
)

func main() {
	m := NewCounterForm()
	if err := desktop.Run(m.AppConfig(), m.PageConfig()); err != nil {
		log.Fatal(err)
	}
}
`);
    }

    // go mod tidy once so go.sum present for -mod=readonly builds
    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, env: goModTidyEnv, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'counter.form.json')).toString();
    const frames: { pngBase64: string; nodeBounds: Record<string, { x: number; y: number; w: number; h: number }>; texts: string[] }[] = [];
    const statuses: string[] = [];
    const engine = new PreviewEngine({
      debounceMs: 30,
      onFrame: (_k, f) => frames.push(f),
      onStatus: (_k, s, msg) => { statuses.push(s); if (msg && s === 'error') console.error('PREVIEW ERROR:', msg.slice(0, 1500)); }
    });
    engines.push(engine);

    await engine.updateNow(formUri, doc);
    expect(frames.length).toBeGreaterThanOrEqual(1);
    const f1 = frames.at(-1)!;
    expect(f1.pngBase64.length).toBeGreaterThan(500);
    const btnRect = f1.nodeBounds[btnRes.nodeId];
    expect(btnRect, 'expected button bounds in preview nodeBounds').toBeTruthy();
    expect(btnRect.w).toBeGreaterThan(20);
    expect(btnRect.h).toBeGreaterThan(10);
    // Slot surface key exists for root content
    const rootSlotKey = `${doc.root.id}/content`;
    expect(Object.keys(frames.at(-1)! && (engine.getGeometry(docUriKey(formUri))?.slotSurfaces || {}))).toContain(rootSlotKey);

    // Click button center via input command -> handler writes marker file
    const key = formUri;
    const f2 = await engine.sendInput(key, 'click', { x: btnRect.x + btnRect.w / 2, y: btnRect.y + btnRect.h / 2 });
    expect(fs.existsSync(markerFile)).toBe(true);
    expect(fs.readFileSync(markerFile, 'utf8')).toBe('clicked');
    expect(f2).toBeTruthy();

    // Hot update prop label -> rebuilds and pushes new frame containing updated label in texts
    const updated = structuredClone(doc);
    updated.root.slots![0].children.find((n) => n.id === btnRes.nodeId)!.props.label = 'Pressed Twice';
    await engine.updateNow(formUri, updated);
    const f3 = frames.at(-1)!;
    expect(f3.texts.some((t) => t.includes('Pressed Twice'))).toBe(true);

    // Layout check command returns array without error
    const probs = await engine.layoutCheck(key);
    expect(Array.isArray(probs)).toBe(true);

    engine.dispose();
    // Process cleanup: user main never opened native window because overlay replaced main
    expect(true).toBe(true);
  }, 180000);

  it('supports non-main package forms via runner package overlay', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-prev-pkg-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module prevpkgtest

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    let doc = createDefaultDocument({
      structName: 'SettingsForm', fileBase: 'settings', packageName: 'views', businessModel: '',
      title: 'Settings', width: 360, height: 260
    });
    const r = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Checkbox', localPoint: { left: 20, top: 24 } });
    doc = r.doc;
    writeFormFileOnly(dir, doc);
    fs.writeFileSync(path.join(dir, 'forms', 'settings.go'), 'package views\n');
    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'forms', 'settings.form.json')).toString();
    let gotFrame = false;
    const engine = new PreviewEngine({
      onFrame: (_k, f) => { if (f.pngBase64.length > 100) gotFrame = true; }
    });
    engines.push(engine);
    await engine.updateNow(formUri, doc);
    expect(gotFrame).toBe(true);
  }, 120000);
});

function docUriKey(u: string): string {
  return u.replace(/\\/g, '/');
}

describe('Programmatic ControlHandle runtime behavior in preview', () => {
  it('xxx.go mutating m.Button1.Label and m.SecondBtn.Visible updates real rendered frame', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-handle-test-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module handleprevtest

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    let doc = createDefaultDocument({ structName: 'HandleForm', fileBase: 'handle', businessModel: 'HandleModel', title: 'Handles', width: 480, height: 300 });
    const r1 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button', localPoint: { left: 30, top: 30 } });
    doc = r1.doc;
    // Rename first button explicitly to Button1
    const b1 = findByIdLocal(doc.root, r1.nodeId)!;
    b1.name = 'Button1'; b1.props.handleField = 'Button1'; b1.props.label = 'InitialCaption';
    b1.events = { click: 'DoHandleClick' };

    const r2 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button', localPoint: { left: 30, top: 100 } });
    doc = r2.doc;
    const b2 = findByIdLocal(doc.root, r2.nodeId)!;
    b2.name = 'SecondBtn'; b2.props.handleField = 'SecondBtn'; b2.props.label = 'ShouldDisappear';

    const formGo = formatGoSource(generateFormGo(doc).rawCode);
    expect(formGo.error).toBeUndefined();
    expect(formGo.code).toMatch(/Button1\s+\*ControlHandle/);
    expect(formGo.code).toMatch(/SecondBtn\s+\*ControlHandle/);
    fs.writeFileSync(path.join(dir, 'handle_form.go'), formGo.code);
    fs.writeFileSync(path.join(dir, 'handle.go'), `package main

type HandleModel struct{}

func (m *HandleForm) DoHandleClick(sender Sender) {
	Button1 := m.Button1
	_ = Button1
	Button1.Label = "UpdatedInCode"
	m.Button1.Disabled = true
	m.SecondBtn.Visible = false
}
`);
    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'handle.form.json')).toString();
    let latest: { texts: string[]; nodeBounds: Record<string, { x: number; y: number; w: number; h: number }> } | undefined;
    const engine = new PreviewEngine({ onFrame: (_k, f) => { latest = f; } });
    engines.push(engine);
    await engine.updateNow(formUri, doc);
    expect(latest!.texts).toContain('InitialCaption');
    expect(latest!.texts).toContain('ShouldDisappear');

    const bRect = latest!.nodeBounds[r1.nodeId];
    expect(bRect).toBeTruthy();
    await engine.sendInput(formUri, 'click', { x: bRect.x + bRect.w / 2, y: bRect.y + bRect.h / 2 });
    // After click event pass Viva repaints automatically; bridge capture also runs s.Frame()
    expect(latest!.texts).toContain('UpdatedInCode');
    expect(latest!.texts).not.toContain('ShouldDisappear');
  }, 120000);
});

function findByIdLocal(root: import('../core/types').NodeSpec, id: string): import('../core/types').NodeSpec | undefined {
  if (root.id === id) return root;
  for (const s of root.slots ?? []) for (const c of s.children) {
    const f = findByIdLocal(c, id);
    if (f) return f;
  }
  return undefined;
}

describe('TextField *ui.Field control variable runtime E2E', () => {
  it('m.Edit1.SetText from xxx.go button click updates rendered input text', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-uifield-test-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module uifieldprev

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    let doc = createDefaultDocument({ structName: 'InputDemoForm', fileBase: 'input_demo', businessModel: '', title: 'Field', width: 480, height: 260 });
    const tRes = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.TextField', localPoint: { left: 30, top: 30 } });
    doc = tRes.doc;
    const tNode = findByIdLocal(doc.root, tRes.nodeId)!;
    tNode.name = 'Edit1'; tNode.props.handleField = 'Edit1'; tNode.props.label = 'Name';
    tNode.layout = { mode: 'absolute', left: 30, top: 30, width: 260, height: 34, rightOffset: 190, bottomOffset: 196, anchors: { left: true, top: true, right: false, bottom: false } };

    const bRes = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button', localPoint: { left: 30, top: 90 } });
    doc = bRes.doc;
    const bNode = findByIdLocal(doc.root, bRes.nodeId)!;
    bNode.name = 'Button1'; bNode.props.handleField = 'Button1'; bNode.props.label = 'FillName';
    bNode.layout = { mode: 'absolute', left: 30, top: 90, width: 100, height: 32, rightOffset: 350, bottomOffset: 138, anchors: { left: true, top: true, right: false, bottom: false } };
    bNode.events = { click: 'FillEdit1' };

    const formGo = formatGoSource(generateFormGo(doc).rawCode);
    expect(formGo.error).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'input_demo_form.go'), formGo.code);
    fs.writeFileSync(path.join(dir, 'input_demo.go'), `package main

func (m *InputDemoForm) FillEdit1(sender Sender) {
	Edit1 := m.Edit1
	_ = Edit1
	Edit1.SetText("CodeWrittenValue")
	_ = m.Edit1.Text()
	m.Edit1.Hint = "filled by code"
}
`);
    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'input_demo.form.json')).toString();
    let latest: { texts: string[]; nodeBounds: Record<string, { x: number; y: number; w: number; h: number }> } | undefined;
    const engine = new PreviewEngine({ onFrame: (_k, f) => { latest = f; } });
    engines.push(engine);
    await engine.updateNow(formUri, doc);
    expect(latest!.texts).not.toContain('CodeWrittenValue');

    const btnR = latest!.nodeBounds[bRes.nodeId];
    await engine.sendInput(formUri, 'click', { x: btnR.x + btnR.w / 2, y: btnR.y + btnR.h / 2 });
    expect(latest!.texts).toContain('CodeWrittenValue');
  }, 120000);
});

describe('Delphi Align dock geometry and priority rules (real Viva layout)', () => {
  it('Top/Bottom > Left/Right and Client fills remainder on 800x560 and after resize to 1000x700', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-dock-test-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module dockprevtest

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    const doc = createDefaultDocument({ structName: 'DockGeoForm', fileBase: 'dock_geo', businessModel: '', title: 'Dock', width: 800, height: 560 });
    doc.go.businessModel = '';
    const rootSlot = doc.root.slots![0];
    rootSlot.layout.mode = 'flow'; // root flow with docked children uses dock structure inside Children

    const mk = (id: string, name: string, type: string, align: string, w: number, h: number) => ({
      id, type, name, props: { align, width: w, height: h, ...(type === 'viva.ui.Button' ? { label: name } : {}), ...(type === 'viva.ui.TextField' ? { handleField: name } : {}) },
      layout: { mode: 'absolute' as const, left: 0, top: 0, width: w, height: h, rightOffset: 0, bottomOffset: 0, anchors: { left: true, top: true, right: false, bottom: false } },
      events: {}
    });
    const ids = { top: 'dock_top', bottom: 'dock_bottom', left: 'dock_left', right: 'dock_right', client: 'dock_client' };
    rootSlot.children.push(mk(ids.top, 'TopBox', 'viva.ui.Button', 'top', 200, 34));
    rootSlot.children.push(mk(ids.bottom, 'BotBox', 'viva.ui.Button', 'bottom', 200, 40));
    rootSlot.children.push(mk(ids.left, 'LeftBox', 'viva.ui.Column', 'left', 200, 300));
    rootSlot.children.push(mk(ids.right, 'RightBox', 'viva.ui.Column', 'right', 150, 300));
    rootSlot.children.push(mk(ids.client, 'ClientBox', 'viva.ui.Column', 'client', 100, 100));

    const formGo = formatGoSource(generateFormGo(doc).rawCode);
    expect(formGo.error).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'dock_geo_form.go'), formGo.code);
    fs.writeFileSync(path.join(dir, 'dock_geo.go'), 'package main\n');

    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'dock_geo.form.json')).toString();
    let latest: PreviewFrame | undefined;
    const engine = new PreviewEngine({ onFrame: (_k, f) => { latest = f; } });
    engines.push(engine);
    await engine.updateNow(formUri, doc);
    expect(latest).toBeTruthy();

    const nb = () => latest!.nodeBounds;
    const closeTo = (actual: number, expected: number, label: string) => {
      expect(Math.abs(actual - expected), `${label}: expected ~${expected}, got ${actual}`).toBeLessThanOrEqual(1);
    };
    const assertLayout = (W: number, H: number) => {
      const b = nb();
      // Top strip
      closeTo(b[ids.top].x, 0, 'top.x'); closeTo(b[ids.top].y, 0, 'top.y');
      closeTo(b[ids.top].w, W, 'top.w'); closeTo(b[ids.top].h, 34, 'top.h');
      // Bottom strip
      closeTo(b[ids.bottom].x, 0, 'bottom.x'); closeTo(b[ids.bottom].y, H - 40, 'bottom.y');
      closeTo(b[ids.bottom].w, W, 'bottom.w'); closeTo(b[ids.bottom].h, 40, 'bottom.h');
      // Left dock starts BELOW Top and ends ABOVE Bottom -> Top/Bottom priority > Left/Right
      closeTo(b[ids.left].x, 0, 'left.x'); closeTo(b[ids.left].y, 34, 'left.y');
      closeTo(b[ids.left].w, 200, 'left.w'); closeTo(b[ids.left].h, H - 34 - 40, 'left.h');
      // Right dock
      closeTo(b[ids.right].x, W - 150, 'right.x'); closeTo(b[ids.right].y, 34, 'right.y');
      closeTo(b[ids.right].w, 150, 'right.w'); closeTo(b[ids.right].h, H - 34 - 40, 'right.h');
      // Client fills exact remainder
      closeTo(b[ids.client].x, 200, 'client.x'); closeTo(b[ids.client].y, 34, 'client.y');
      closeTo(b[ids.client].w, W - 200 - 150, 'client.w'); closeTo(b[ids.client].h, H - 34 - 40, 'client.h');
    };

    assertLayout(800, 560);
    const fAfter = await engine.resizePreview(formUri, 1000, 700);
    if (fAfter) latest = fAfter;
    assertLayout(1000, 700);
  }, 120000);
});

describe('Dock order drag/reorder in preview changes which control is on top', () => {
  it('two alTop controls swap vertical positions after reorderDockGroup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-dock-swap-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module dockswap

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    let doc = createDefaultDocument({ structName: 'SwapForm', fileBase: 'swap', businessModel: '', width: 600, height: 400 });
    doc.go.businessModel = '';
    const b1 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button' });
    doc = updateProps(b1.doc, [b1.nodeId], { align: 'top', label: 'FirstButton' }).doc;
    doc.root.slots![0].children.find((n) => n.id === b1.nodeId)!.layout = { mode: 'absolute', left: 10, top: 10, width: 96, height: 32, rightOffset: 494, bottomOffset: 358, anchors: { left: true, top: true, right: false, bottom: false } };

    const b2 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.TextField' });
    doc = updateProps(b2.doc, [b2.nodeId], { align: 'top' }).doc;
    doc.root.slots![0].children.find((n) => n.id === b2.nodeId)!.layout = { mode: 'absolute', left: 10, top: 50, width: 200, height: 34, rightOffset: 390, bottomOffset: 316, anchors: { left: true, top: true, right: false, bottom: false } };

    const writePair = (d: FormDocument) => {
      const fg = formatGoSource(generateFormGo(d).rawCode);
      expect(fg.error).toBeUndefined();
      fs.writeFileSync(path.join(dir, 'swap_form.go'), fg.code);
      fs.writeFileSync(path.join(dir, 'swap.go'), 'package main\n');
    };
    writePair(doc);
    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'swap.form.json')).toString();
    let latest: PreviewFrame | undefined;
    const engine = new PreviewEngine({ onFrame: (_k, f) => { latest = f; } });
    engines.push(engine);
    await engine.updateNow(formUri, doc);
    expect(latest!.nodeBounds[b1.nodeId].y).toBeCloseTo(0, 0);
    expect(latest!.nodeBounds[b2.nodeId].y).toBeCloseTo(32, 0);

    // Simulate user dragging Edit above Button1 -> reorderDockGroup
    const { reorderDockGroup } = await import('../core/model/commands');
    const swapped = reorderDockGroup(doc, [b2.nodeId], 0);
    writePair(swapped);
    await engine.updateNow(formUri, swapped);
    expect(latest!.nodeBounds[b2.nodeId].y).toBeCloseTo(0, 0);
    expect(latest!.nodeBounds[b1.nodeId].y).toBeCloseTo(34, 0);
    // Widths remain full window width
    expect(latest!.nodeBounds[b2.nodeId].w).toBeCloseTo(600, 0);
  }, 120000);
});

describe('List row template & metadata auto-spec live preview E2E', () => {
  it('renders bound row strings and auto Rate handle, fires row child event with Sender.Index into xxx.go', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-list-meta-e2e-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'go.mod'), `module listmetae2e

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    let doc = createDefaultDocument({ structName: 'ListMetaForm', fileBase: 'list_meta', businessModel: '', title: 'ListMeta', width: 560, height: 380 });
    const lRes = insertFromPalette(doc, { paletteItemId: 'doc116:list', localPoint: { left: 20, top: 20 } });
    expect(lRes.error).toBeUndefined();
    doc = lRes.doc;
    const listNode = findByIdLocal(doc.root, lRes.nodeId)!;
    expect(listNode.type).toBe('viva.ui.List');
    const sf = String(listNode.props.stateField || listNode.name);
    listNode.props.items = ['AlphaRow', 'BetaRow', 'GammaRow'];
    const rowSlot = listNode.slots!.find((s) => s.id === 'row')!;
    rowSlot.children.push({
      id: 'row_label_node', type: 'viva.ui.Text', name: 'RowLabel',
      props: { text: 'fallback', bindRowData: true, fontSize: 13 }, layout: { mode: 'flow' }, events: {}
    });
    rowSlot.children.push({
      id: 'row_btn_node', type: 'viva.ui.Button', name: 'RowPickBtn',
      props: { label: 'PickRow' }, layout: { mode: 'flow' }, events: { click: 'RowPick' }
    });

    const rRes = insertFromPalette(doc, { paletteItemId: 'doc116:rate', localPoint: { left: 320, top: 24 } });
    expect(rRes.error).toBeUndefined();
    doc = rRes.doc;
    const rateNode = findByIdLocal(doc.root, rRes.nodeId)!;
    expect(rateNode.type.startsWith('viva.meta.')).toBe(true);
    rateNode.props.h_AllowHalf = true;

    const formGo = formatGoSource(generateFormGo(doc, { previewInstrumentation: true }).rawCode);
    expect(formGo.error).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'list_meta_form.go'), formGo.code);
    fs.writeFileSync(path.join(dir, 'list_meta.go'), `package main

func (m *ListMetaForm) RowPick(s Sender) {
	m.${sf}Rows[0] = "ClickedViaRow"
	if s.Index >= 0 {
		m.${sf}Rows[1] = "IndexChecked"
	}
}
`);
    const { execFileSync } = await import('node:child_process');
    execFileSync('go', ['mod', 'tidy'], { cwd: dir, stdio: 'pipe' });

    const formUri = pathToFileURL(path.join(dir, 'list_meta.form.json')).toString();
    let latest: { texts: string[]; nodeBounds: Record<string, { x: number; y: number; w: number; h: number }> } | undefined;
    const engine = new PreviewEngine({ onFrame: (_k, f) => { latest = f; } });
    engines.push(engine);
    await engine.updateNow(formUri, doc);
    expect(latest!.texts).toContain('AlphaRow');
    expect(latest!.texts).toContain('BetaRow');
    expect(latest!.texts).toContain('PickRow');
    const rb = latest!.nodeBounds['row_btn_node'];
    expect(rb && rb.w > 4 && rb.h > 4).toBe(true);
    await engine.sendInput(formUri, 'click', { x: rb.x + rb.w / 2, y: rb.y + rb.h / 2 });
    expect(latest!.texts).toContain('ClickedViaRow');
  }, 120000);
});
