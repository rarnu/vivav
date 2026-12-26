import type {
  AbsoluteLayout, FlowLayout, FormDocument, NodeLayout, NodeSpec, SlotInstance, SlotLayout
} from '../types';
import type { ControlSpec, PropertySpec } from './types';
import { getControlSpec } from './specs';
import { deepClone, newId, pascalCase } from '../utils';

export function defaultPropsOf(spec: ControlSpec, presetProps?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pr of spec.props) out[pr.key] = deepClone(pr.default);
  if (presetProps) {
    for (const [k, v] of Object.entries(presetProps)) out[k] = deepClone(v);
  }
  return out;
}

export function createSlotsForNode(spec: ControlSpec, props: Record<string, unknown>, fallbackMode: 'absolute' | 'flow'): SlotInstance[] {
  if (!spec.slots || spec.slots.length === 0) return [];
  if (spec.choiceDrivenSlots) {
    return buildChoiceSlots(spec, props, undefined);
  }
  return spec.slots.map((s) => ({
    id: s.id,
    label: s.label,
    layout: deepClone(s.defaultLayout),
    children: []
  }));
}

export function buildChoiceSlots(spec: ControlSpec, props: Record<string, unknown>, existingSlots?: SlotInstance[]): SlotInstance[] {
  const cds = spec.choiceDrivenSlots!;
  const tpl = spec.slots?.[0]?.defaultLayout ?? { mode: 'flow' as const };
  const prevSlots = existingSlots ?? [];
  const arr = Array.isArray(props[cds.choicesProp]) ? (props[cds.choicesProp] as unknown[]) : [];

  if (cds.itemKeyField) {
    const usedKeys = new Set<string>();
    const norm: Record<string, unknown>[] = arr.map((raw, i) => {
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const obj: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
        let k = typeof obj[cds.itemKeyField!] === 'string' ? String(obj[cds.itemKeyField!]).trim() : '';
        if (!k || usedKeys.has(k)) k = nextSlotKey(usedKeys);
        usedKeys.add(k);
        obj[cds.itemKeyField!] = k;
        return obj;
      }
      const k = nextSlotKey(usedKeys);
      usedKeys.add(k);
      return { _key: k, title: String(raw ?? `项 ${i + 1}`) };
    });
    props[cds.choicesProp] = norm;
    const prefix = cds.slotPrefix || 'item';
    const byId = new Map(prevSlots.map((sl) => [sl.id, sl]));
    return norm.map((item, i) => {
      const id = `${prefix}:${String(item[cds.itemKeyField!])}`;
      const label = String(item.title ?? item.label ?? `项 ${i + 1}`);
      const ex = byId.get(id);
      if (ex) return { ...ex, id, label, layout: ex.layout };
      return { id, label, layout: { ...deepClone(tpl), mode: tpl.mode || 'flow' }, children: [] };
    });
  }

  const count = Math.max(1, arr.length);
  const isTab = cds.choicesProp === 'choices';
  const out: SlotInstance[] = [];
  for (let i = 0; i < count; i++) {
    const ex = prevSlots[i];
    const label = String(arr[i] ?? `项 ${i + 1}`);
    if (ex) out.push({ ...ex, label });
    else out.push({ id: `${isTab ? 'tab' : 'item'}:${i}`, label, layout: { ...deepClone(tpl), mode: tpl.mode || 'flow' }, children: [] });
  }
  return out;
}

function nextSlotKey(used: Set<string>): string {
  for (let tries = 0; tries < 100; tries++) {
    const k = 'k' + newId('').replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
    if (!used.has(k)) return k;
  }
  return 'k_' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
}

export function syncChoiceDrivenSlots(node: NodeSpec, spec: ControlSpec): void {
  if (!spec.choiceDrivenSlots || !spec.slots?.length) return;
  node.slots = buildChoiceSlots(spec, node.props, node.slots);
}

export function makeAbsoluteLayout(spec: ControlSpec, left: number, top: number, parentW: number, parentH: number, w?: number, h?: number): AbsoluteLayout {
  const width = Math.max(8, Math.round(w ?? spec.defaultSize.width));
  const height = Math.max(8, Math.round(h ?? spec.defaultSize.height));
  const x = Math.round(left);
  const y = Math.round(top);
  return {
    mode: 'absolute', left: x, top: y, width, height,
    rightOffset: Math.round(parentW - x - width),
    bottomOffset: Math.round(parentH - y - height),
    anchors: { left: true, top: true, right: false, bottom: false }
  };
}

export function makeFlowLayout(spec: ControlSpec): FlowLayout {
  const base: FlowLayout = { mode: 'flow' };
  if (spec.defaultFlowLayout) {
    const { mode: _m, ...rest } = spec.defaultFlowLayout;
    Object.assign(base, deepClone(rest));
  } else {
    base.width = spec.functionalGroup === 'layout' || spec.functionalGroup === 'forms' ? 'fill' : 'auto';
    base.height = 'auto';
  }
  return base;
}

export function convertLayoutToMode(
  layout: NodeLayout | undefined, spec: ControlSpec, mode: 'absolute' | 'flow',
  dropPoint?: { left: number; top: number }, slotSize?: { width: number; height: number }
): NodeLayout {
  if (mode === 'absolute') {
    if (layout && layout.mode === 'absolute') return deepClone(layout);
    const w = layout && layout.mode === 'flow' && typeof layout.width === 'number' ? layout.width : spec.defaultSize.width;
    const h = layout && layout.mode === 'flow' && typeof layout.height === 'number' ? layout.height : spec.defaultSize.height;
    const pw = slotSize?.width ?? 800;
    const ph = slotSize?.height ?? 600;
    return makeAbsoluteLayout(spec, dropPoint?.left ?? 16, dropPoint?.top ?? 16, pw, ph, w, h);
  }
  if (layout && layout.mode === 'flow') return deepClone(layout);
  const fl = makeFlowLayout(spec);
  if (layout && layout.mode === 'absolute') {
    fl.width = layout.width;
    fl.height = layout.height;
  }
  return fl;
}

export function createRawNode(
  spec: ControlSpec,
  name: string,
  layout: NodeLayout,
  presetProps?: Record<string, unknown>,
  layoutModeFallback: 'absolute' | 'flow' = 'flow'
): NodeSpec {
  const props: Record<string, unknown> = { ...(presetProps ? deepClone(presetProps) : {}) };
  // Materialize identity-related field names so renaming `name` later never silently renames Go fields.
  const hasProp = (key: string) => spec.props.some((pr) => pr.key === key);
  if (hasProp('bindField') && !spec.metaHandle && !(typeof props.bindField === 'string' && props.bindField)) props.bindField = name;
  if (hasProp('stateField') && !spec.metaHandle && !(typeof props.stateField === 'string' && props.stateField)) props.stateField = stateFieldDefault(spec, name);
  if (hasProp('openField') && !(typeof props.openField === 'string' && props.openField)) props.openField = `${name}Open`;
  if (hasProp('handleField') && !(typeof props.handleField === 'string' && props.handleField)) props.handleField = name;
  if (hasProp('choices') && props.choices === undefined) props.choices = deepClone(defaultProp(spec, 'choices'));
  if (hasProp('accordionItems') && props.accordionItems === undefined) props.accordionItems = deepClone(defaultProp(spec, 'accordionItems'));
  if (spec.id === 'viva.ui.List' && props.items === undefined && !presetProps?.itemCount) props.items = deepClone(defaultProp(spec, 'items'));

  const slots = createSlotsForNode(spec, props, layoutModeFallback);
  const node: NodeSpec = {
    id: newId('n'),
    type: spec.id,
    name,
    props,
    layout,
    events: {}
  };
  if (slots.length > 0) node.slots = slots;
  if (spec.catalogIds[0]) node.catalogId = spec.catalogIds[0];
  return node;
}

function stateFieldDefault(spec: ControlSpec, name: string): string {
  // FormField default uses FieldState suffix convention
  if (spec.id === 'viva.ui.FormField') return `${name}FieldState`;
  if (spec.id === 'viva.ui.TextSelectionArea') return `${name}State`;
  return name;
}

function defaultProp(spec: ControlSpec, key: string): unknown {
  const found = spec.props.find((pr) => pr.key === key);
  return found ? found.default : undefined;
}

export function uniqueName(existingNames: Set<string>, base: string): string {
  const clean = pascalCase(base, 'Control');
  // Delphi convention: default component names start at 1 (Button1, Edit1, Row1, Card1).
  if (base && /[0-9]$/.test(base.trim()) && !existingNames.has(clean)) return clean;
  const root = /[0-9]$/.test(clean) ? clean : `${clean}1`;
  if (!existingNames.has(root)) return root;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${clean}${i}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${clean}_${Date.now()}`;
}

export function createDefaultDocument(opts: {
  structName: string;
  fileBase: string;
  packageName?: string;
  businessModel?: string;
  title?: string;
  width?: number;
  height?: number;
}): FormDocument {
  const width = opts.width ?? 800;
  const height = opts.height ?? 560;
  const rootSpec = getControlSpec('viva.ui.Column')!;
  const root: NodeSpec = {
    id: newId('root'),
    type: rootSpec.id,
    name: 'Root',
    props: { fill: true, pad: 0 },
    layout: { mode: 'absolute', left: 0, top: 0, width, height, rightOffset: 0, bottomOffset: 0, anchors: { left: true, top: true, right: true, bottom: true } },
    events: {},
    slots: [{ id: 'content', label: '内容', layout: { mode: 'absolute', pad: 0, gap: 0, width: 'fill', height: 'fill' }, children: [] }]
  };
  return {
    schemaVersion: 1,
    kind: 'form',
    go: {
      package: opts.packageName || 'main',
      fileBase: opts.fileBase,
      structName: opts.structName,
      businessModel: opts.businessModel ?? `${opts.structName.replace(/Form$/, '')}Model`
    },
    window: {
      title: opts.title || opts.structName,
      width, height,
      minWidth: Math.min(320, width), minHeight: Math.min(240, height),
      theme: 'system', background: null
    },
    layoutMode: 'absolute',
    root,
    nonVisual: [],
    design: {
      gridSize: 4, showGrid: true, snapToGrid: true, showGuides: true,
      lockedIds: [], activeTabSlotByNode: {}
    }
  };
}
