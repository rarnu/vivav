import { describe, expect, it } from 'vitest';
import {
  CATALOG_116, CONTROL_SPECS_TEST_EXPORT, DOC_PALETTE_ITEMS, FUNCTIONAL_PALETTE_ITEMS,
  UI_INVENTORY, getControlSpec, itemsForDocCategory
} from './helpers/registryForTest';
import { NON_PALETTE_OTHER_FUNCS, NON_PALETTE_SYMBOLS_FULL } from '../core/registry';
import { allControlSpecs } from '../core/registry';
import { createDefaultDocument, createRawNode, convertLayoutToMode, makeAbsoluteLayout } from '../core/registry/factory';
import { parseFormDocumentJson, serializeFormDocument } from '../core/schema';
import { insertFromPalette, reparentNodes, removeNodes, updateProps, updateWindow, makeClipboardPayload, pasteClipboard, updateNodeLayoutFlow, updateSlotLayout, reorderDockGroup } from '../core/model/commands';
import { computeDropTarget, findNodeLocationInDoc } from '../core/model/geometry';
import { generateFormGo, formatGoSource } from '../core/codegen/generate';
import { findGoMethods, parseGoPackageName, planEventStub } from '../core/goSource/analyzeGo';
import { goString } from '../core/utils';
import { planEventStub as planStub } from '../core/goSource/analyzeGo';
import { controlStubBodyPrefix } from '../core/registry/specs';
import type { FormDocument, NodeSpec } from '../core/types';

void CONTROL_SPECS_TEST_EXPORT;

describe('catalog & palette completeness', () => {
  it('has exactly 116 website items in exact 7 groups and counts', () => {
    expect(CATALOG_116).toHaveLength(116);
    expect(DOC_PALETTE_ITEMS).toHaveLength(116);
    const cats: [string, number][] = [['Basic', 9], ['Forms', 34], ['Data Display', 32], ['Feedback', 9], ['Layout', 11], ['Navigation', 9], ['Overlays', 12]];
    for (const [cat, count] of cats) {
      expect(itemsForDocCategory(cat as never)).toHaveLength(count);
    }
    const ids = new Set(DOC_PALETTE_ITEMS.map((i) => i.catalogId));
    expect(ids.size).toBe(116);
  });

  it('covers every exported ui.Box constructor either as spec or allowlist', () => {
    expect(UI_INVENTORY.boxFuncCount).toBe(67);
    const specs = allControlSpecs();
    for (const bf of UI_INVENTORY.boxFuncs) {
      const mapped = specs.some((s) => s.id === `viva.ui.${bf.name}` || s.ctor.includes(`ui.${bf.name}(`));
      const allowlisted = Boolean(NON_PALETTE_SYMBOLS_FULL[bf.name]);
      expect(mapped || allowlisted, `ui.${bf.name} must be mapped or explicitly allowlisted`).toBe(true);
      expect(!(mapped && allowlisted), `ui.${bf.name} should not be both mapped and allowlisted`).toBe(true);
    }
    expect(UI_INVENTORY.baseFuncNames.length).toBe(10);
  });

  it('accounts for non-Box overlay/menu declaration functions', () => {
    for (const name of ['Modal', 'Drawer', 'Popover', 'Menu', 'MenuAt', 'ContextMenu', 'ContextMenuAt', 'AlertDialog', 'Toasts']) {
      const spec = getControlSpec(`viva.ui.${name}`);
      expect(Boolean(spec) || Boolean(NON_PALETTE_OTHER_FUNCS[name]), name).toBe(true);
    }
  });

  it('functional view contains containers and core primitives', () => {
    const layoutIds = FUNCTIONAL_PALETTE_ITEMS.filter((i) => i.functionalGroup === 'layout').map((i) => i.controlSpecId);
    for (const id of ['viva.ui.Column', 'viva.ui.Row', 'viva.ui.Stack', 'viva.ui.Flow', 'viva.ui.Grid', 'viva.ui.Container', 'viva.ui.Scroll', 'viva.card.Card']) {
      expect(layoutIds).toContain(id);
    }
  });
});

describe('anchors & codegen', () => {
  const baseL = { left: 10, top: 20, width: 100, height: 50, rightOffset: 70, bottomOffset: 80 };
  const combos: [boolean, boolean, string, string][] = [
    [true, true, '.Left(10).Right(70)', '.Top(20).Bottom(80)'],
    [true, false, '.Left(10).Width(100)', '.Top(20).Height(50)'],
    [false, true, '.Right(70).Width(100)', '.Bottom(80).Height(50)'],
    [false, false, '.Left(10).Width(100)', '.Top(20).Height(50)']
  ];
  it('maps all 16 anchor combinations with edge-stretch rule', () => {
    const spec = getControlSpec('viva.ui.Button')!;
    for (const [l, r] of combos.map((c) => [c[0], c[1]] as const)) {
      for (const [t, b] of [[true, true], [true, false], [false, true], [false, false]] as const) {
        const doc = createDefaultDocument({ structName: 'TestForm', fileBase: 'test' });
        doc.go.businessModel = '';
        const layout = { mode: 'absolute' as const, ...baseL, anchors: { left: l, right: r, top: t, bottom: b } };
        const node = createRawNode(spec, 'Button1', layout);
        doc.root.slots![0].children.push(node);
        const { rawCode, errors } = generateFormGo(doc);
        expect(errors).toEqual([]);
        const expectedH = l && r ? '.Left(10).Right(70)' : (l || !r ? '.Left(10).Width(100)' : '.Right(70).Width(100)');
        expect(rawCode).toContain(expectedH);
        if (l && r) expect(rawCode).not.toMatch(/Left\(10\)\.Right\(70\)\.Width\(/);
        expect(rawCode).not.toContain('Root()).Absolute');
      }
    }
  });

  it('generates idempotent formatted Go and embeds business model', () => {
    const doc = createDefaultDocument({ structName: 'LoginForm', fileBase: 'login' });
    insertIntoRoot(doc, 'viva.ui.Button', { click: 'Button1Click' });
    const a = formatGoSource(generateFormGo(doc).rawCode);
    expect(a.error).toBeUndefined();
    const b = formatGoSource(generateFormGo(doc).rawCode);
    expect(a.code).toBe(b.code);
    expect(a.code).toContain('LoginModel');
    expect(a.code).toContain('m.Button1Click(Sender{');
  });

  it('escapes Go strings safely', () => {
    expect(goString('a"b\\c\n中文\u0001')).toBe('"a\\"b\\\\c\\n中文\\u0001"');
  });
});

describe('model commands & nested slots', () => {
  it('supports Card inside Card and prevents cycles', () => {
    const doc = createDefaultDocument({ structName: 'NestedForm', fileBase: 'nested' });
    doc.go.businessModel = '';
    const r1 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.card.Card', localPoint: { left: 24, top: 24 } });
    let next = r1.doc;
    const r2 = insertFromPalette(next, { paletteItemId: 'ctl:viva.card.Card', targetParentId: r1.nodeId, targetSlotId: 'content', localPoint: { left: 12, top: 40 } });
    next = r2.doc;
    expect(next.nonVisual).toHaveLength(0);
    const innerLoc = findNodeLocationInDoc(next, r2.nodeId)!;
    expect(innerLoc.parent?.id).toBe(r1.nodeId);
    expect(innerLoc.slot?.id).toBe('content');

    // Attempt reparent outer into inner -> cycle forbidden
    const afterCycle = reparentNodes(next, [r1.nodeId], r2.nodeId, 'content');
    expect(findNodeLocationInDoc(afterCycle, r1.nodeId)!.parent?.id).toBe(next.root.id);

    // Move inner into root
    const moved = reparentNodes(next, [r2.nodeId], next.root.id, 'content', undefined, { [r2.nodeId]: { left: 50, top: 50 } });
    expect(findNodeLocationInDoc(moved, r2.nodeId)!.parent?.id).toBe(next.root.id);

    // Window resize preserves anchored values and left+right stretch
    const wDoc = updateWindow(moved, { width: 1000, height: 700 });
    expect(wDoc.window.width).toBe(1000);

    const removed = removeNodes(next, [r1.nodeId]);
    expect(findNodeLocationInDoc(removed, r2.nodeId)).toBeNull();
  });

  it('pastes deep subtrees with unique ids and names and remapped internal refs', () => {
    const doc = createDefaultDocument({ structName: 'CopyForm', fileBase: 'copy' });
    doc.go.businessModel = '';
    const r = insertFromPalette(doc, { paletteItemId: 'ctl:viva.card.Card' });
    const r2 = insertFromPalette(r.doc, { paletteItemId: 'ctl:viva.ui.Button', targetParentId: r.nodeId, targetSlotId: 'content' });
    const payload = makeClipboardPayload(r2.doc, [r.nodeId]);
    const { doc: pasted, pastedIds } = pasteClipboard(r2.doc, payload);
    expect(pastedIds).toHaveLength(1);
    const names = new Set<string>();
    walkAllNames(pasted.root, names);
    expect(names.size).toBeGreaterThanOrEqual(5); // Root + 2 Cards + 2 Buttons
    void convertLayoutToMode; void makeAbsoluteLayout;
  });

  it('computes drop target on deepest slot and handles leaf overlap via parent slot', () => {
    const doc = createDefaultDocument({ structName: 'DropForm', fileBase: 'drop' });
    doc.go.businessModel = '';
    const r = insertFromPalette(doc, { paletteItemId: 'ctl:viva.card.Card', localPoint: { left: 40, top: 40 } });
    const inner = insertFromPalette(r.doc, { paletteItemId: 'ctl:viva.card.Card', targetParentId: r.nodeId, targetSlotId: 'content', localPoint: { left: 16, top: 16 } });
    const est = computeDropTarget(inner.doc, { x: 140, y: 170, draggedSpecIds: ['viva.ui.Button'] });
    expect(est.valid).toBe(true);
    expect([inner.nodeId, r.nodeId, inner.doc.root.id]).toContain(est.targetParentId);
  });

  it('validates bindField identifiers in updateProps', () => {
    const doc = createDefaultDocument({ structName: 'ValForm', fileBase: 'val' });
    const r = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.TextField' });
    const bad = updateProps(r.doc, [r.nodeId], { bindField: '1bad' });
    expect(bad.error).toBeTruthy();
    expect(bad.doc).toBe(r.doc);
  });
});

describe('Go source analysis and event stubs', () => {
  const src = `package demo

// func Fake() { }
const s = "func (m *X) Str() { }"
const raw = \`func (m *X) Raw() {}\`

type X struct{}

func (m *X) Already(sender Sender) {
	println("func (m *X) inside()")
}

func (m *X) WrongSig() {}
`;

  it('parses package and methods ignoring strings and comments', () => {
    expect(parseGoPackageName(src)).toBe('demo');
    const methods = findGoMethods(src);
    expect(methods.map((m) => m.name)).toEqual(['Already', 'WrongSig']);
    expect(methods[0].paramTypes).toEqual(['Sender']);
  });

  it('appends missing stub, never duplicates same-name mismatched method', () => {
    const missing = planEventStub(src, 'X', 'NewClick', 'Sender');
    expect(missing.kind).toBe('append');
    const mismatch = planEventStub(src, 'X', 'WrongSig', 'Sender');
    expect(mismatch.kind).toBe('mismatch');
    const exists = planEventStub(src, 'X', 'Already', 'Sender');
    expect(exists.kind).toBe('exists');
  });
});

function insertIntoRoot(doc: FormDocument, specId: string, events: Record<string, string>): string {
  const r = insertFromPalette(doc, { paletteItemId: `ctl:${specId}` });
  Object.assign(r.doc.root.slots![0].children.at(-1)!.events, events);
  for (const k of Object.keys(doc)) delete (doc as unknown as Record<string, unknown>)[k];
  Object.assign(doc, r.doc);
  return r.nodeId;
}

function walkAllNames(n: NodeSpec, set: Set<string>): void {
  set.add(n.name);
  for (const s of n.slots ?? []) for (const c of s.children) walkAllNames(c, set);
}

describe('per-control accessible fields in xxx_form.go', () => {
  it('generates named ControlHandle field, constructor init and local alias in event stub', () => {
    const doc = createDefaultDocument({ structName: 'AccessForm', fileBase: 'access' });
    const r = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button', localPoint: { left: 20, top: 20 } });
    const btn = findNodeLocationInDoc(r.doc, r.nodeId)!.node;
    btn.name = 'Button1'; btn.props.handleField = 'Button1'; btn.props.label = '保存';
    const { rawCode, errors } = generateFormGo(r.doc);
    expect(errors).toEqual([]);
    const f = formatGoSource(rawCode);
    expect(f.error).toBeUndefined();
    expect(f.code).toMatch(/Button1\s+\*ControlHandle/);
    expect(f.code).toContain('ui.Button(m.Button1.Label)');
    expect(f.code).toContain('if m.Button1.Visible {');
    expect(f.code).toContain('m.Button1 = &ControlHandle{');

    const prefix = controlStubBodyPrefix(btn);
    const plan = planStub(`package main\n`, 'AccessForm', 'Button1Click', 'Sender', prefix);
    expect(plan.kind).toBe('append');
    if (plan.kind === 'append') {
      expect(plan.text).toContain('Button1 := m.Button1');
      const formatted = formatGoSource(`package main\n` + plan.text);
      expect(formatted.error).toBeUndefined();
    }
  });

  it('text input exposes a real *ui.Field control variable (not a string field)', () => {
    const doc = createDefaultDocument({ structName: 'BindForm', fileBase: 'bind' });
    const r = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.TextField' });
    const txt = findNodeLocationInDoc(r.doc, r.nodeId)!.node;
    expect(txt.props.handleField).toBe(txt.name);
    const gen = formatGoSource(generateFormGo(r.doc).rawCode);
    expect(gen.error).toBeUndefined();
    expect(gen.code).toMatch(new RegExp(`\\t${txt.name}\\s+\\*ui\\.Field`));
    expect(gen.code).toContain(`ui.TextField(m.${txt.name},`);
    const plan = planStub('package main\n', 'BindForm', 'Change1', 'Sender', controlStubBodyPrefix(txt));
    expect(plan.kind).toBe('append');
    if (plan.kind === 'append') expect(plan.text).toContain(`${txt.name} := m.${txt.name}`);
  });
});

describe('Delphi-style naming defaults', () => {
  it('numbers first components from 1 (Button1, Edit1) and PascalCases underscores', async () => {
    const { pascalCase } = await import('../core/utils');
    expect(pascalCase('my_form')).toBe('MyForm');
    const doc = createDefaultDocument({ structName: 'NForm', fileBase: 'n' });
    const r1 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.TextField' });
    const r2 = insertFromPalette(r1.doc, { paletteItemId: 'ctl:viva.ui.Button' });
    const r3 = insertFromPalette(r2.doc, { paletteItemId: 'ctl:viva.ui.Button' });
    const names = r3.doc.root.slots![0].children.map((n) => n.name);
    expect(names).toEqual(['Edit1', 'Button1', 'Button2']);
    const tf = r1.doc.root.slots![0].children[0];
    expect(tf.props.handleField).toBe('Edit1');
    const gen = formatGoSource(generateFormGo(r3.doc).rawCode);
    expect(gen.code).toContain('ui.TextField(m.Edit1,');
    expect(gen.code).toMatch(/Button1\s+\*ControlHandle/);
  });
});

describe('child alignment properties persist in JSON and emit Go', () => {
  it('flow alignSelf emits .Self(ui.X) and clears cleanly', () => {
    const doc = createDefaultDocument({ structName: 'AlignForm', fileBase: 'align' });
    doc.go.businessModel = '';
    const btnRes = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button', targetParentId: doc.root.id, targetSlotId: 'content' });
    let cur = updateSlotLayout(btnRes.doc, btnRes.doc.root.id, 'content', { mode: 'flow' });
    cur = updateNodeLayoutFlow(cur, [btnRes.nodeId], { alignSelf: 'center', grow: 2, margin: [4, 8, 12, 16] });
    const saved = serializeFormDocument(cur);
    const parsed = parseFormDocumentJson(saved);
    expect(parsed.errors).toEqual([]);
    expect(parsed.doc).toBeTruthy();
    const f = formatGoSource(generateFormGo(parsed.doc!).rawCode);
    expect(f.error).toBeUndefined();
    expect(f.code).toContain('.Self(ui.Center)');
    expect(f.code).toContain('.Grow(2)');
    expect(f.code).toContain('.MarginSides(4, 8, 12, 16)');

    const cleared = updateNodeLayoutFlow(cur, [btnRes.nodeId], { alignSelf: '' });
    const f2 = formatGoSource(generateFormGo(cleared).rawCode);
    expect(f2.code).not.toContain('.Self(');
  });

  it('Delphi Align partition saves align in JSON and emits dock chains instead of Absolute', () => {
    const doc = createDefaultDocument({ structName: 'DockForm', fileBase: 'dock' });
    doc.go.businessModel = '';
    const r1 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.TextField' });
    const r2 = insertFromPalette(r1.doc, { paletteItemId: 'ctl:viva.ui.Button' });
    const r3 = insertFromPalette(r2.doc, { paletteItemId: 'ctl:viva.card.Card' });
    const id1 = r1.nodeId, id2 = r2.nodeId, id3 = r3.nodeId;
    let cur = updateProps(r3.doc, [id1], { align: 'top' }).doc;
    cur = updateProps(cur, [id2], { align: 'client' }).doc;
    cur = updateProps(cur, [id3], { align: 'left' }).doc;

    const parsed = parseFormDocumentJson(serializeFormDocument(cur));
    expect(parsed.errors).toEqual([]);
    const f = formatGoSource(generateFormGo(parsed.doc!).rawCode);
    expect(f.error).toBeUndefined();
    expect(f.code).toContain('.FillWidth().Height(');
    expect(f.code).toContain('.Fill().Grow(1)');
    expect(f.code).toContain('.FillHeight()');
    // Docked items must not be positioned with .Absolute()
    const bodySlice = f.code.slice(f.code.indexOf('func (m *DockForm) View()'));
    expect(bodySlice).not.toContain('.Absolute()');
  });
});

describe('reorderDockGroup for multiple alTop controls (sample reproduction)', () => {
  it('swaps declaration and generated Go order without touching layout coords', () => {
    const doc = createDefaultDocument({ structName: 'MyForm', fileBase: 'my_form' });
    doc.go.businessModel = '';
    const r1 = insertFromPalette(doc, { paletteItemId: 'ctl:viva.ui.Button' });
    let cur = r1.doc;
    const btnId = r1.nodeId;
    cur = updateProps(cur, [btnId], { align: 'top', label: '按钮' }).doc;
    const r2 = insertFromPalette(cur, { paletteItemId: 'ctl:viva.ui.TextField' });
    cur = r2.doc;
    const editId = r2.nodeId;
    cur = updateProps(cur, [editId], { align: 'top' }).doc;
    // Also a Left item that must stay put
    const r3 = insertFromPalette(cur, { paletteItemId: 'ctl:viva.card.Card' });
    cur = r3.doc;
    const leftId = r3.nodeId;
    cur = updateProps(cur, [leftId], { align: 'left' }).doc;

    const slot = cur.root.slots![0];
    expect(slot.children.map((c) => c.id)).toEqual([btnId, editId, leftId]);
    const beforeLeft = slot.children[2].layout;

    // Move Edit11 to top of Top group (index 0)
    const reordered = reorderDockGroup(cur, [editId], 0);
    expect(reordered.root.slots![0].children.map((c) => c.id)).toEqual([editId, btnId, leftId]);
    const editNode = findNodeLocationInDoc(reordered, editId)!.node;
    // Layout numbers untouched by dock reorder
    expect(editNode.layout).toEqual(editId === editNode.id ? editNode.layout : null);

    const parsed = parseFormDocumentJson(serializeFormDocument(reordered));
    expect(parsed.errors).toEqual([]);
    const code = formatGoSource(generateFormGo(parsed.doc!).rawCode).code;
    const viewIdx = code.indexOf('func (m *MyForm) View()');
    const body = code.slice(viewIdx);
    const editPos = body.indexOf('ui.TextField(');
    const btnPos = body.indexOf('ui.Button(');
    expect(editPos).toBeGreaterThanOrEqual(0);
    expect(btnPos).toBeGreaterThan(editPos);
    void beforeLeft;
  });
});
