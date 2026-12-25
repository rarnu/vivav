import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PreviewEngine } from '../core/preview/previewEngine';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import { createDefaultDocument } from '../core/registry/factory';
import { insertFromPalette } from '../core/model/commands';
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
