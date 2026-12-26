import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import {
  DOC_PALETTE_ITEMS, allControlSpecs, getControlSpec, getPaletteItem
} from '../core/registry';
import { SPEC_MAP } from '../core/registry/specs';
import { createDefaultDocument, createRawNode } from '../core/registry/factory';
import { insertFromPalette, updateProps } from '../core/model/commands';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import { planEventStub } from '../core/goSource/analyzeGo';
import { parseFormDocumentJson } from '../core/schema';
import { DEFAULT_META_FILE, applyMetaFileForTestSafe } from './helpers/metaTestHelper';
import type { FormDocument, NodeSpec } from '../core/types';

describe('metadata-driven registry and fine-grained controls', () => {
  afterEach(() => {
    applyMetaFileForTestSafe(DEFAULT_META_FILE);
  });

  it('maps all 116 catalog items without Card fallback (only explicit template badges use templates)', () => {
    expect(DOC_PALETTE_ITEMS).toHaveLength(116);
    for (const item of DOC_PALETTE_ITEMS) {
      if (item.catalogId === 'card') {
        expect(item.controlSpecId).toBe('viva.card.Card');
      } else {
        expect(item.controlSpecId, `${item.catalogId} should not fall back to Card`).not.toBe('viva.card.Card');
      }
      const spec = getControlSpec(item.controlSpecId);
      expect(spec, `${item.catalogId} spec must exist`).toBeTruthy();
    }
    const templates = DOC_PALETTE_ITEMS.filter((i) => i.badge === '模板');
    expect(templates.map((t) => t.catalogId).sort()).toEqual(['dock', 'graph', 'tree-navigation']);
    expect(DOC_PALETTE_ITEMS.filter((i) => i.badge === '文档')).toHaveLength(113);
  });

  it('List generates row-template bindings, child Sender.Index, Submitted unpack and Reorder callback', () => {
    const doc = createDefaultDocument({ structName: 'DemoForm', fileBase: 'demo', businessModel: 'DemoModel' });
    doc.go.package = 'main';
    const listSpec = getControlSpec('viva.ui.List')!;
    const list = createRawNode(listSpec, 'List1', { mode: 'flow' });
    list.name = 'List1';
    list.props = { ...list.props, stateField: 'List1', items: ['苹果', '香蕉'] };
    list.events = { submit: 'List1Submit', change: 'List1Change', reorder: 'List1Reorder' };
    const rowSlot = list.slots!.find((s) => s.id === 'row')!;
    rowSlot.children.push({
      id: 'txtRow', type: 'viva.ui.Text', name: 'RowText',
      props: { text: '默认', bindRowData: true }, layout: { mode: 'flow' },
      events: { click: 'RowTextClick' }
    });
    rowSlot.children.push({
      id: 'btnRow', type: 'viva.ui.Button', name: 'RowDelete',
      props: { label: '删除' }, layout: { mode: 'flow' },
      events: { click: 'RowDeleteClick' }
    });
    doc.root.slots![0].children.push(list);

    const gen = generateFormGo(doc);
    expect(gen.errors).toEqual([]);
    expect(gen.rawCode).toContain('m.List1Rows = []string{"苹果", "香蕉"}');
    expect(gen.rawCode).toContain('ui.List(&m.List1, len(m.List1Rows)');
    expect(gen.rawCode).toContain('if row.Selected() {');
    expect(gen.rawCode).toContain('re = re.Background(th.Selection)');
    expect(gen.rawCode).toContain('ui.Text(m.List1Rows[row.Index])');
    expect(gen.rawCode).toContain('Index: row.Index');
    expect(gen.rawCode).toContain('if row, ok := m.List1.Submitted(); ok {');
    expect(gen.rawCode).toContain('Index: row,');
    expect(gen.rawCode).toContain('m.List1.Reorder = func(rows []int, to int) { m.List1Reorder(rows, to) }');
    expect(gen.rawCode).toContain('Text   string');
    expect(gen.rawCode).toContain('Value  float64');
    expect(gen.rawCode).not.toContain('m.List1.Reorder = func(rows []int, to int) { m.List1Change');

    expect(gen.rawCode).not.toContain('m.List1.Select(');
    list.props.initialSelected = 2;
    const gen2 = generateFormGo(doc);
    expect(gen2.rawCode).toContain('m.List1.Select(2)');
    const fmt = formatGoSource(gen.rawCode);
    expect(fmt.error).toBeUndefined();

    const reorderEv = listSpec.events.find((e) => e.id === 'reorder')!;
    expect(reorderEv.handlerParams).toBeTruthy();
    let logic = 'package main\n';
    const p1 = planEventStub(logic, 'DemoForm', 'List1Reorder', 'Sender', '', reorderEv.handlerParams);
    expect(p1.kind).toBe('append');
    if (p1.kind === 'append') logic += p1.text;
    expect(logic).toContain('func (m *DemoForm) List1Reorder(rows []int, to int)');
    const p2 = planEventStub(logic, 'DemoForm', 'List1Reorder', 'Sender', '', reorderEv.handlerParams);
    expect(p2.kind).toBe('exists');
  });

  it('List legacy props (sample format without items prop) still render list rows', () => {
    const raw = fs.readFileSync('sample/my_form.form.json', 'utf8');
    const parsed = parseFormDocumentJson(raw);
    expect(parsed.errors).toEqual([]);
    const gen = generateFormGo(parsed.doc!);
    expect(gen.errors).toEqual([]);
    expect(formatGoSource(gen.rawCode).error).toBeUndefined();
  });

  it('Accordion keyed slots preserve children per item across reorder and deletion', () => {
    const spec = getControlSpec('viva.ui.Accordion')!;
    const doc = createDefaultDocument({ structName: 'AccForm', fileBase: 'acc', businessModel: 'AccModel' });
    const acc = createRawNode(spec, 'Accordion1', { mode: 'absolute', left: 10, top: 10, width: 300, height: 200, rightOffset: 10, bottomOffset: 10, anchors: { left: true, top: true, right: false, bottom: false } });
    acc.props.accordionItems = [{ title: 'A' }, { title: 'B' }, { title: 'C' }];
    doc.root.slots![0].children.push(acc);
    // Sync via updateProps so _key generated and slots aligned
    const r0 = updateProps(doc, [acc.id], { accordionItems: acc.props.accordionItems });
    const node0 = findInDoc(r0.doc, acc.id)!;
    const items0 = node0.props.accordionItems as Record<string, unknown>[];
    expect(items0[0]._key).toBeTruthy();
    expect(node0.slots!.length).toBe(3);
    const keyB = String(items0[1]._key);
    const keyC = String(items0[2]._key);
    const slotB = node0.slots!.find((s) => s.id === `item:${keyB}`)!;
    slotB.children.push({
      id: 'child_in_B', type: 'viva.ui.Button', name: 'BtnInB', props: { label: 'B内按钮' },
      layout: { mode: 'flow' }, events: {}
    });

    // Remove first item 'A' and reorder C before B
    const nextItems = [items0[2], items0[1]];
    const r1 = updateProps(r0.doc, [acc.id], { accordionItems: nextItems });
    const node1 = findInDoc(r1.doc, acc.id)!;
    expect(node1.slots!.map((s) => s.id)).toEqual([`item:${keyC}`, `item:${keyB}`]);
    const slotBAfter = node1.slots!.find((s) => s.id === `item:${keyB}`)!;
    expect(slotBAfter.children.map((c) => c.id)).toEqual(['child_in_B']);
  });

  it('Accordion legacy string array migrates to keyed object items on load', () => {
    const spec = getControlSpec('viva.ui.Accordion')!;
    const doc = createDefaultDocument({ structName: 'OldAccForm', fileBase: 'oldacc', businessModel: 'OldModel' });
    const acc = createRawNode(spec, 'Accordion1', { mode: 'flow' });
    acc.props.accordionItems = ['第一项', '第二项'];
    acc.slots = [
      { id: 'item:0', label: '第一项', layout: { mode: 'flow' }, children: [] },
      { id: 'item:1', label: '第二项', layout: { mode: 'flow' }, children: [] }
    ];
    doc.root.slots![0].children.push(acc);
    const parsed = parseFormDocumentJson(JSON.stringify(doc));
    expect(parsed.errors).toEqual([]);
    const loaded = findInDoc(parsed.doc!, acc.id)!;
    const items = loaded.props.accordionItems as Record<string, unknown>[];
    expect(items[0].title).toBe('第一项');
    expect(typeof items[0]._key).toBe('string');
    expect(loaded.slots!.every((s) => s.id.startsWith('item:k'))).toBe(true);
  });

  it('auto meta specs emit correct ctor handles, Spec literals and non-Box result events', () => {
    // rate handle
    const rateSpec = getControlSpec('viva.meta.rate')!;
    const doc = createDefaultDocument({ structName: 'MetaForm', fileBase: 'meta', businessModel: 'MetaModel' });
    const rate = createRawNode(rateSpec, 'Rate1', { mode: 'flow' });
    rate.name = 'Rate1';
    rate.props = { ...rate.props, h_Count: 10, h_AllowHalf: true, initialValue: 4 };
    rate.events = { change: 'RateChanged' };
    doc.root.slots![0].children.push(rate);

    // tag resultBox
    const tagSpec = getControlSpec('viva.meta.tag')!;
    const tag = createRawNode(tagSpec, 'Tag1', { mode: 'flow' });
    tag.name = 'Tag1';
    tag.props = { ...tag.props, label: '生产', Closable: true };
    tag.events = { closed: 'TagClosed', toggled: 'TagToggled' };
    doc.root.slots![0].children.push(tag);

    const gen = generateFormGo(doc);
    expect(gen.errors).toEqual([]);
    expect(gen.rawCode).toContain('m.Rate1 = rate.New()');
    expect(gen.rawCode).toContain('.Count(10)');
    expect(gen.rawCode).toContain('.AllowHalf()');
    expect(gen.rawCode).toContain('m.Rate1.View(');
    expect(gen.rawCode).toContain('m.Rate1.Changed()');
    expect(gen.rawCode).toContain('tag.View(');
    expect(gen.rawCode).toContain('b := res.Box');
    expect(gen.rawCode).toContain('if res.Closed {');
    expect(gen.rawCode).toContain('if res.Toggled {');
    expect(formatGoSource(gen.rawCode).error).toBeUndefined();

    // Table objectList columns
    const tDoc = createDefaultDocument({ structName: 'TableForm', fileBase: 'tbl', businessModel: 'TModel' });
    const t = createRawNode(getControlSpec('viva.ui.Table')!, 'Table1', { mode: 'flow' });
    t.props = { ...t.props, columns: [{ Title: '城市', Width: 220, Alignment: 'right', Sortable: true, Filterable: false }] };
    t.events = { rowClick: 'TableRowClick' };
    tDoc.root.slots![0].children.push(t);
    const tg = generateFormGo(tDoc);
    expect(tg.errors).toEqual([]);
    expect(tg.rawCode).toContain('Title: "城市", Width: 220, Alignment: ui.TableAlignRight, Sortable: true');
    expect(tg.rawCode).toContain('if row, ok := b.RowClicked(); ok {');

    // Popover anchor nodeRef resolution
    const pDoc = createDefaultDocument({ structName: 'PopForm', fileBase: 'pop', businessModel: 'PModel' });
    const btn = createRawNode(getControlSpec('viva.ui.Button')!, 'AnchorBtn', { mode: 'flow' });
    btn.name = 'AnchorBtn';
    pDoc.root.slots![0].children.push(btn);
    const popItem = getPaletteItem('doc116:popover')!;
    const r = insertFromPalette(pDoc, { paletteItemId: popItem.id, localPoint: { left: 20, top: 20 } });
    expect(r.error).toBeUndefined();
    expect(r.doc.nonVisual.some((n) => n.type === 'viva.meta.popover')).toBe(true);
    const popNode = r.doc.nonVisual.find((n) => n.type === 'viva.meta.popover')!;
    const rp = updateProps(r.doc, [popNode.id], { anchorNode: btn.id, Title: '详情浮层' });
    const pg = generateFormGo(rp.doc);
    expect(pg.errors).toEqual([]);
    const safeId = btn.id.replace(/[^A-Za-z0-9_]/g, '_');
    expect(pg.rawCode).toContain(`var vBox_${safeId} ui.Box`);
    expect(pg.rawCode).toContain(`ui.Popover(vBox_${safeId}, `);
    expect(formatGoSource(pg.rawCode).error).toBeUndefined();
  });

  it('supports a newly added metadata field without any TS mapping edits, and applyMetaFile refreshes palette', () => {
    const metaCopy = JSON.parse(JSON.stringify(DEFAULT_META_FILE));
    const alertEntry = metaCopy.entries.find((e: { catalogId: string }) => e.catalogId === 'alert');
    alertEntry.props.push({
      key: 'FutureLabelTest', label: '未来新增属性', category: '测试', type: { kind: 'string' },
      default: 'hello', source: 'specField', fieldName: 'Description', paramIndex: 0
    });
    const appliedCount = applyMetaFileForTestSafe(metaCopy);
    expect(appliedCount).toBeGreaterThan(50);
    const alertSpec = getControlSpec('viva.meta.alert')!;
    expect(alertSpec.props.some((p) => p.key === 'FutureLabelTest')).toBe(true);

    const doc = createDefaultDocument({ structName: 'FutureForm', fileBase: 'future', businessModel: 'FModel' });
    const n = createRawNode(alertSpec, 'Alert1', { mode: 'flow' });
    n.props = { ...n.props, FutureLabelTest: '来自未来字段的值' };
    doc.root.slots![0].children.push(n);
    const gen = generateFormGo(doc);
    expect(gen.errors).toEqual([]);
    expect(gen.rawCode).toContain('Description: "来自未来字段的值"');
    expect(formatGoSource(gen.rawCode).error).toBeUndefined();
    void allControlSpecs();
  });
});

function findInDoc(doc: FormDocument, id: string): NodeSpec | undefined {
  let found: NodeSpec | undefined;
  const walk = (n: NodeSpec) => {
    if (n.id === id) found = n;
    for (const s of n.slots ?? []) s.children.forEach(walk);
  };
  walk(doc.root);
  doc.nonVisual.forEach(walk);
  return found;
}

void SPEC_MAP;
