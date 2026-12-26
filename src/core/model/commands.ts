import type {
  FormDocument, NodeLayout, NodeSpec, SlotInstance, SlotLayout
} from '../types';
import {
  convertLayoutToMode, createRawNode, makeAbsoluteLayout, uniqueName
} from '../registry/factory';
import { getControlSpec } from '../registry/specs';
import { getPaletteItem } from '../registry';
import { CATALOG_116 } from '../registry';
import { deepClone, isGoIdentifier, newId, walkNodes } from '../utils';
import { getNodeAlign } from './dock';
import { collectSubtreeIds, findNodeLocationInDoc } from './geometry';
import type { GeometryMaps } from './geometry';

function cloneDoc(doc: FormDocument): FormDocument {
  return deepClone(doc);
}

function existingNames(doc: FormDocument): Set<string> {
  const set = new Set<string>();
  walkNodes(doc.root, (n) => set.add(n.name));
  for (const n of doc.nonVisual) walkNodes(n, (x) => set.add(x.name));
  return set;
}

function findNodeInDoc(doc: FormDocument, id: string): NodeSpec | undefined {
  let found: NodeSpec | undefined;
  walkNodes(doc.root, (n) => { if (n.id === id) found = n; });
  if (found) return found;
  for (const nv of doc.nonVisual) walkNodes(nv, (n) => { if (n.id === id) found = n; });
  return found;
}

function findParentOfSlotInDoc(doc: FormDocument, parentId: string): { parent: NodeSpec | null; container: NodeSpec; slot: SlotInstance } | null {
  let result: { parent: NodeSpec | null; container: NodeSpec; slot: SlotInstance } | null = null;
  const search = (n: NodeSpec, parent: NodeSpec | null) => {
    for (const s of n.slots ?? []) {
      if (n.id === parentId) result = { parent, container: n, slot: s };
    }
    for (const s of n.slots ?? []) for (const c of s.children) search(c, n);
  };
  search(doc.root, null);
  if (result) return result;
  for (const nv of doc.nonVisual) {
    search(nv, null);
    if (result) return result;
  }
  return result;
}

export function updateRightOffsetsForSlot(slot: SlotInstance, slotWidth: number, slotHeight: number): void {
  for (const c of slot.children) {
    if (c.layout.mode === 'absolute') {
      c.layout.rightOffset = Math.round(slotWidth - c.layout.left - c.layout.width);
      c.layout.bottomOffset = Math.round(slotHeight - c.layout.top - c.layout.height);
    }
  }
}

export function applyGeometryMapsOffsets(doc: FormDocument, geom: GeometryMaps): void {
  const visit = (node: NodeSpec) => {
    for (const s of node.slots ?? []) {
      const r = geom.slotSurfaces[`${node.id}/${s.id}`];
      updateRightOffsetsForSlot(s, r?.w ?? doc.window.width, r?.h ?? doc.window.height);
      s.children.forEach(visit);
    }
  };
  visit(doc.root);
}

export interface InsertFromPaletteInput {
  paletteItemId: string;
  targetParentId?: string;
  targetSlotId?: string;
  index?: number;
  localPoint?: { left: number; top: number };
  slotWidth?: number;
  slotHeight?: number;
}

export function insertFromPalette(doc: FormDocument, input: InsertFromPaletteInput): { doc: FormDocument; nodeId: string; error?: string } {
  const next = cloneDoc(doc);
  const item = getPaletteItem(input.paletteItemId);
  if (!item) return { doc, nodeId: '', error: `未知工具箱卡片: ${input.paletteItemId}` };
  const spec = getControlSpec(item.controlSpecId);
  if (!spec) return { doc, nodeId: '', error: `未知控件类型: ${item.controlSpecId}` };

  const rootSlotId = next.root.slots?.[0]?.id || 'content';
  let container = input.targetParentId ? findNodeInDoc(next, input.targetParentId) : next.root;
  if (!container || container.slots?.length === 0) container = next.root;
  const availSlots = container.slots ?? [];
  let slot = input.targetSlotId ? availSlots.find((s) => s.id === input.targetSlotId) : undefined;
  if (!slot) slot = availSlots.find((s) => s.id === 'content' || s.id === 'body') ?? availSlots[0];
  if (!slot) {
    container = next.root;
    slot = next.root.slots?.find((s) => s.id === rootSlotId) ?? next.root.slots?.[0];
  }
  if (!slot) return { doc, nodeId: '', error: '目标容器没有可放置的槽位' };

  const mergedPreset = item.presetProps ? { ...item.presetProps } : undefined;
  const names = existingNames(next);
  const name = uniqueName(names, spec.defaultBaseName);
  const mode = slot.layout.mode;
  const lp = input.localPoint ?? { left: 16, top: 16 };
  const sw = input.slotWidth ?? (typeof slot.layout.width === 'number' ? slot.layout.width : next.window.width);
  const sh = input.slotHeight ?? (typeof slot.layout.height === 'number' ? slot.layout.height : next.window.height);

  const newNode = createRawNode(spec, name, convertLayoutToMode(undefined, spec, mode, lp, { width: Number(sw) || next.window.width, height: Number(sh) || next.window.height }), mergedPreset, mode);
  if (spec.choiceDrivenSlots) {
    // Rebuild slots if presetProps changed the choices array size
    const effectiveChoices = mergedPreset?.[spec.choiceDrivenSlots.choicesProp] ?? newNode.props[spec.choiceDrivenSlots.choicesProp];
    if (Array.isArray(effectiveChoices)) newNode.props[spec.choiceDrivenSlots.choicesProp] = deepClone(effectiveChoices);
    nodeSlotsRefreshChoiceDriven(newNode, spec, next.window.width, next.window.height);
  }

  const list = slot.children;
  const insertIdx = mode === 'flow' ? Math.max(0, Math.min(list.length, input.index ?? list.length)) : list.length;
  list.splice(insertIdx, 0, newNode);
  updateRightOffsetsForSlot(slot, Number(sw) || next.window.width, Number(sh) || next.window.height);

  // Fallback labeled template scaffold for doc116 items without a dedicated native adapter yet.
  if (item.origin === 'doc116' && item.badge === '模板' && item.catalogId) {
    const entry = CATALOG_116.find((c) => c.id === item.catalogId);
    newNode.props.title = item.titleZh;
    const textSpec = getControlSpec('viva.ui.Text')!;
    const childName = uniqueName(names, `${name}Text`);
    const child = createRawNode(textSpec, childName, convertLayoutToMode(undefined, textSpec, mode, { left: 0, top: 0 }, { width: Number(sw) || next.window.width, height: Number(sh) || next.window.height }), { text: entry?.summaryZh || item.titleEn }, mode);
    const firstSlot = newNode.slots?.find((s) => s.id === 'content') ?? newNode.slots?.[0];
    if (firstSlot) {
      firstSlot.children.push(child);
      updateRightOffsetsForSlot(firstSlot, Number(sw) || next.window.width, Number(sh) || next.window.height);
    }
  }

  if (spec.placement === 'formOverlay') {
    const pushedList = slot.children;
    const pos = pushedList.indexOf(newNode);
    if (pos >= 0) pushedList.splice(pos, 1);
    next.nonVisual.push(newNode);
  }

  return { doc: next, nodeId: newNode.id };
}

function nodeSlotsRefreshChoiceDriven(node: NodeSpec, spec: ReturnType<typeof getControlSpec>, w: number, h: number): void {
  if (!spec?.choiceDrivenSlots || !node.slots) return;
  const arr = node.props[spec.choiceDrivenSlots.choicesProp];
  const list = Array.isArray(arr) ? arr : [];
  const tpl = spec.slots?.[0]?.defaultLayout ?? { mode: 'flow' };
  while (node.slots.length < Math.max(1, list.length)) {
    const i = node.slots.length;
    node.slots.push({ id: `tab:${i}`, label: String(list[i] ?? `项 ${i + 1}`), layout: deepClone(tpl), children: [] });
  }
  while (node.slots.length > Math.max(1, list.length)) node.slots.pop();
  node.slots.forEach((s, i) => { if (list[i] !== undefined) s.label = String(list[i]); });
}

export function moveNodesByDelta(doc: FormDocument, ids: string[], dx: number, dy: number, geom?: GeometryMaps, snap = true): FormDocument {
  const next = cloneDoc(doc);
  // Filter out nodes whose ancestor is also moved (so they move once via parent).
  const locs = ids.map((id) => findNodeLocationInDoc(next, id)).filter(Boolean) as NonNullable<ReturnType<typeof findNodeLocationInDoc>>[];
  const topLevelIds = locs.filter((l) => !l.ancestors.some((a) => ids.includes(a))).map((l) => l.node.id);

  const applyMove = (node: NodeSpec, parent: NodeSpec | null, slot: SlotInstance | null) => {
    if (topLevelIds.includes(node.id) && slot && slot.layout.mode === 'absolute' && node.layout.mode === 'absolute' && !isNodeLocked(node, next)) {
      const nl = node.layout;
      nl.left = snap ? Math.round(nl.left + dx) : Math.round((nl.left + dx) * 100) / 100;
      nl.top = snap ? Math.round(nl.top + dy) : Math.round((nl.top + dy) * 100) / 100;
      const sr = geom?.slotSurfaces[`${parent!.id}/${slot.id}`];
      if (sr) {
        nl.rightOffset = Math.round(sr.w - nl.left - nl.width);
        nl.bottomOffset = Math.round(sr.h - nl.top - nl.height);
      } else {
        nl.rightOffset -= Math.round(dx);
        nl.bottomOffset -= Math.round(dy);
      }
    }
    for (const s of node.slots ?? []) for (const c of s.children) applyMove(c, node, s);
  };
  applyMove(next.root, null, null);
  return next;
}

function isNodeLocked(node: NodeSpec, doc: FormDocument): boolean {
  const loc = findNodeLocationInDoc(doc, node.id);
  const ancestors = loc?.ancestors ?? [];
  return doc.design.lockedIds.includes(node.id) || ancestors.some((a) => doc.design.lockedIds.includes(a));
}

export function resizeNode(doc: FormDocument, nodeId: string, patch: { left?: number; top?: number; width?: number; height?: number; anchors?: Partial<import('../types').Anchors> }, geom?: GeometryMaps): FormDocument {
  const next = cloneDoc(doc);
  const loc = findNodeLocationInDoc(next, nodeId);
  if (!loc || isNodeLocked(loc.node, next)) return doc;
  if (loc.node.layout.mode !== 'absolute') return doc;
  const l = loc.node.layout;
  l.left = Math.round(patch.left ?? l.left);
  l.top = Math.round(patch.top ?? l.top);
  l.width = Math.max(8, Math.round(patch.width ?? l.width));
  l.height = Math.max(8, Math.round(patch.height ?? l.height));
  if (patch.anchors) l.anchors = { ...l.anchors, ...patch.anchors };
  const sr = loc.parent && loc.slot ? geom?.slotSurfaces[`${loc.parent.id}/${loc.slot.id}`] : undefined;
  if (sr) {
    l.rightOffset = Math.round(sr.w - l.left - l.width);
    l.bottomOffset = Math.round(sr.h - l.top - l.height);
  }
  return next;
}

export function updateNodeLayoutFlow(doc: FormDocument, nodeIds: string[], patch: Partial<Extract<NodeLayout, { mode: 'flow' }>>): FormDocument {
  const next = cloneDoc(doc);
  const ids = new Set(nodeIds);
  const applyFlow = (list: NodeSpec[]) => {
    for (const n of list) {
      if (ids.has(n.id) && n.layout.mode === 'flow') {
        const merged = { ...n.layout, ...deepClone(patch) };
        if ('alignSelf' in patch && (!patch.alignSelf || patch.alignSelf === 'auto')) delete merged.alignSelf;
        n.layout = merged;
      }
      for (const s of n.slots ?? []) applyFlow(s.children);
    }
  };
  applyFlow([next.root, ...next.nonVisual]);
  return next;
}

export function reparentNodes(doc: FormDocument, ids: string[], targetParentId: string, targetSlotId: string, index?: number, dropLocals?: Record<string, { left: number; top: number }>, slotSize?: { width: number; height: number }): FormDocument {
  const next = cloneDoc(doc);
  const tParent = findNodeInDoc(next, targetParentId);
  if (!tParent) return doc;
  const tSlot = tParent.slots?.find((s) => s.id === targetSlotId);
  if (!tSlot) return doc;
  if (next.design.lockedIds.includes(tParent.id)) return doc;
  const tSpec = getControlSpec(tParent.type);
  if (tSpec?.rejects?.some((r) => ids.some((id) => findNodeInDoc(next, id)?.type.startsWith(r)))) return doc;

  // Prevent moving into self/descendant, and dedupe while filtering nodes whose ancestor is also moving.
  const movingSet = new Set(ids);
  const topIds = ids.filter((id) => {
    const loc = findNodeLocationInDoc(next, id);
    return loc && !loc.ancestors.some((a) => movingSet.has(a));
  });

  const extracted: { node: NodeSpec; fromSlot: SlotInstance }[] = [];
  for (const id of topIds) {
    const loc = findNodeLocationInDoc(next, id);
    if (!loc || !loc.slot) continue;
    if (loc.node.id === tParent.id || collectSubtreeIds(loc.node).has(tParent.id)) continue; // cycle
    if (loc.slot.id === tSlot.id && loc.parent?.id === tParent.id) {
      // same slot handled with careful index adjust
    }
    loc.slot.children.splice(loc.index, 1);
    extracted.push({ node: loc.node, fromSlot: loc.slot });
  }

  const insertBase = index === undefined ? tSlot.children.length : Math.max(0, Math.min(tSlot.children.length, index));
  extracted.forEach(({ node }, i) => {
    const mode = tSlot.layout.mode;
    node.layout = convertLayoutToMode(node.layout, getControlSpec(node.type)!, mode, dropLocals?.[node.id], slotSize);
    tSlot.children.splice(Math.min(tSlot.children.length, insertBase + i), 0, node);
  });
  updateRightOffsetsForSlot(tSlot, slotSize?.width ?? next.window.width, slotSize?.height ?? next.window.height);
  return next;
}

export function updateProps(doc: FormDocument, nodeIds: string[], patch: Record<string, unknown>): { doc: FormDocument; error?: string } {
  if ('name' in patch) {
    const nm = String(patch.name ?? '');
    if (!isGoIdentifier(nm)) return { doc, error: `控件名称 "${nm}" 必须是合法标识符` };
    if (nodeIds.length === 1) {
      const names = existingNames(doc);
      const loc = findNodeLocationInDoc(doc, nodeIds[0]);
      if (loc) {
        const oldName = loc.node.name;
        // existingNames contains old name once; simulate uniqueness
        let count = 0;
        walkNodes(doc.root, (n) => { if (n.name === nm) count++; });
        for (const nv of doc.nonVisual) walkNodes(nv, (n) => { if (n.name === nm) count++; });
        if (count > (nm === oldName ? 1 : 0)) return { doc, error: `控件名称 "${nm}" 在当前窗体中已存在` };
      }
      void names;
    }
  }
  for (const key of ['bindField', 'stateField', 'openField']) {
    if (key in patch && patch[key] !== '' && typeof patch[key] === 'string') {
      if (!isGoIdentifier(patch[key] as string)) {
        return { doc, error: `字段 ${key} 的值 "${patch[key]}" 不是合法的 Go 标识符` };
      }
    }
  }
  const next = cloneDoc(doc);
  const ids = new Set(nodeIds);
  walkNodes(next.root, (n) => {
    if (ids.has(n.id)) {
      const spec = getControlSpec(n.type);
      if (typeof patch.name === 'string' && patch.name.trim()) {
        n.name = patch.name.trim();
      }
      const { name: _omitName, ...restPatch } = patch;
      void _omitName;
      n.props = { ...n.props, ...deepClone(restPatch) };
      if (spec?.choiceDrivenSlots) {
        syncChoiceSlots(n, spec.choiceDrivenSlots.choicesProp, next);
      }
    }
  });
  for (const nv of next.nonVisual) {
    if (ids.has(nv.id)) { const { name: _n, ...rest } = patch; nv.props = { ...nv.props, ...deepClone(rest) }; }
  }
  return { doc: next };
}

function syncChoiceSlots(node: NodeSpec, choicesProp: string, doc: FormDocument): void {
  const spec = getControlSpec(node.type);
  if (!spec?.slots || !node.slots) return;
  const arr = Array.isArray(node.props[choicesProp]) ? (node.props[choicesProp] as string[]) : [];
  const count = Math.max(1, arr.length);
  const isTab = choicesProp === 'choices';
  const tpl = spec.slots[0].defaultLayout;
  while (node.slots.length < count) {
    const i = node.slots.length;
    node.slots.push({ id: `${isTab ? 'tab' : 'item'}:${i}`, label: String(arr[i] ?? `项 ${i + 1}`), layout: deepClone(tpl), children: [] });
  }
  while (node.slots.length > count) node.slots.pop();
  node.slots.forEach((s, i) => { s.label = String(arr[i] ?? `项 ${i + 1}`); });
}

export function updateSlotLayout(doc: FormDocument, nodeId: string, slotId: string, patch: Partial<SlotLayout>): FormDocument {
  const next = cloneDoc(doc);
  const parent = findNodeInDoc(next, nodeId);
  const slot = parent?.slots?.find((s) => s.id === slotId);
  if (!parent || !slot) return doc;
  const prevMode = slot.layout.mode;
  slot.layout = { ...slot.layout, ...deepClone(patch) };
  if (patch.mode && patch.mode !== prevMode) {
    for (const child of slot.children) {
      child.layout = convertLayoutToMode(child.layout, getControlSpec(child.type)!, patch.mode, { left: child.layout.mode === 'absolute' ? child.layout.left : 16, top: child.layout.mode === 'absolute' ? child.layout.top : 16 });
    }
  }
  return next;
}

export function removeNodes(doc: FormDocument, ids: string[]): FormDocument {
  const next = cloneDoc(doc);
  const idSet = new Set(ids.filter((id) => id !== next.root.id));
  const prune = (list: NodeSpec[]): NodeSpec[] => {
    return list.filter((n) => !idSet.has(n.id)).map((n) => {
      for (const s of n.slots ?? []) s.children = prune(s.children);
      return n;
    });
  };
  for (const r of [next.root, ...next.nonVisual]) {
    for (const s of r.slots ?? []) s.children = prune(s.children);
  }
  next.nonVisual = prune(next.nonVisual);
  next.design.lockedIds = next.design.lockedIds.filter((id) => !idSet.has(id));
  return next;
}

export function bindEvent(doc: FormDocument, nodeId: string, eventId: string, methodName: string): { doc: FormDocument; error?: string } {
  if (!isGoIdentifier(methodName)) return { doc, error: `事件方法名 "${methodName}" 不是合法 Go 标识符` };
  const next = cloneDoc(doc);
  let target = findNodeInDoc(next, nodeId);
  if (!target) target = next.nonVisual.find((n) => n.id === nodeId);
  if (!target) return { doc, error: '未找到控件节点' };
  target.events = { ...target.events, [eventId]: methodName };
  return { doc: next };
}

export function unbindEvent(doc: FormDocument, nodeId: string, eventId: string): FormDocument {
  const next = cloneDoc(doc);
  const target = findNodeInDoc(next, nodeId) ?? next.nonVisual.find((n) => n.id === nodeId);
  if (target && target.events[eventId]) {
    const copy = { ...target.events };
    delete copy[eventId];
    target.events = copy;
  }
  return next;
}

export function updateWindow(doc: FormDocument, patch: Partial<FormDocument['window']>): FormDocument {
  const next = cloneDoc(doc);
  const prevW = next.window.width, prevH = next.window.height;
  next.window = { ...next.window, ...deepClone(patch) };
  if (next.window.width < 120) next.window.width = 120;
  if (next.window.height < 100) next.window.height = 100;
  next.root.layout = { mode: 'absolute', left: 0, top: 0, width: next.window.width, height: next.window.height, rightOffset: 0, bottomOffset: 0, anchors: { left: true, top: true, right: true, bottom: true } };
  // Re-layout direct absolute children of root according to anchors
  for (const s of next.root.slots ?? []) {
    for (const c of s.children) {
      if (c.layout.mode === 'absolute') applyAnchorResize(c.layout, prevW, prevH, next.window.width, next.window.height);
    }
  }
  return next;
}

function applyAnchorResize(l: Extract<NodeLayout, { mode: 'absolute' }>, oldW: number, oldH: number, newW: number, newH: number): void {
  const { left, top, width, height, anchors } = l;
  let nl = left, nt = top, nw = width, nh = height;
  if (anchors.left && anchors.right) {
    nw = Math.max(8, newW - left - (oldW - left - width));
  } else if (!anchors.left && anchors.right) {
    nl = newW - (oldW - left - width) - width;
  } else if (!anchors.left && !anchors.right) {
    nl = Math.round(left + (newW - oldW) / 2);
  }
  if (anchors.top && anchors.bottom) {
    nh = Math.max(8, newH - top - (oldH - top - height));
  } else if (!anchors.top && anchors.bottom) {
    nt = newH - (oldH - top - height) - height;
  } else if (!anchors.top && !anchors.bottom) {
    nt = Math.round(top + (newH - oldH) / 2);
  }
  l.left = nl; l.top = nt; l.width = nw; l.height = nh;
  l.rightOffset = newW - nl - nw;
  l.bottomOffset = newH - nt - nh;
}

export function setDesignFlag(doc: FormDocument, patch: Partial<FormDocument['design']>): FormDocument {
  return { ...cloneDoc(doc), design: { ...doc.design, ...deepClone(patch) } };
}

export function toggleLock(doc: FormDocument, ids: string[]): FormDocument {
  const next = cloneDoc(doc);
  const set = new Set(next.design.lockedIds);
  for (const id of ids) {
    if (set.has(id)) set.delete(id); else set.add(id);
  }
  next.design.lockedIds = [...set];
  return next;
}

export interface ClipboardPayload {
  kind: 'vivav/nodes';
  nodes: NodeSpec[];
}

export function makeClipboardPayload(doc: FormDocument, ids: string[]): ClipboardPayload {
  const result: NodeSpec[] = [];
  for (const id of ids) {
    const loc = findNodeLocationInDoc(doc, id);
    if (loc && !loc.ancestors.some((a) => ids.includes(a))) result.push(deepClone(loc.node));
  }
  return { kind: 'vivav/nodes', nodes: result };
}

export function pasteClipboard(doc: FormDocument, payload: ClipboardPayload, targetParentId?: string, targetSlotId?: string): { doc: FormDocument; pastedIds: string[] } {
  const next = cloneDoc(doc);
  const names = existingNames(next);
  const idMap = new Map<string, string>();

  const remapAllIds = (n: NodeSpec) => {
    idMap.set(n.id, newId('n'));
    for (const s of n.slots ?? []) s.children.forEach(remapAllIds);
  };
  payload.nodes.forEach(remapAllIds);

  const applyRemap = (n: NodeSpec) => {
    n.id = idMap.get(n.id)!;
    n.name = uniqueName(names, n.name);
    names.add(n.name);
    for (const k of Object.keys(n.props)) {
      const v = n.props[k];
      if (typeof v === 'string' && idMap.has(v)) n.props[k] = idMap.get(v);
      if (Array.isArray(v)) n.props[k] = v.map((item) => typeof item === 'string' && idMap.has(item) ? idMap.get(item)! : item);
    }
    for (const s of n.slots ?? []) s.children.forEach(applyRemap);
  };
  const clones = deepClone(payload.nodes);
  clones.forEach(applyRemap);

  const targetParent = (targetParentId && findNodeInDoc(next, targetParentId)) || next.root;
  const slot = (targetSlotId && targetParent.slots?.find((s) => s.id === targetSlotId)) || targetParent.slots?.[0];
  if (!slot) return { doc: next, pastedIds: [] };

  const pastedIds: string[] = [];
  for (const c of clones) {
    if (c.layout.mode === 'absolute' && slot.layout.mode === 'absolute') {
      c.layout.left += 12;
      c.layout.top += 12;
      c.layout.rightOffset = next.window.width - c.layout.left - c.layout.width;
      c.layout.bottomOffset = next.window.height - c.layout.top - c.layout.height;
    } else {
      c.layout = convertLayoutToMode(c.layout, getControlSpec(c.type)!, slot.layout.mode, { left: 24, top: 24 });
    }
    slot.children.push(c);
    pastedIds.push(c.id);
  }
  return { doc: next, pastedIds };
}

export function alignNodes(doc: FormDocument, ids: string[], mode: 'left' | 'right' | 'hcenter' | 'top' | 'bottom' | 'vcenter', rects: Record<string, { x: number; y: number; w: number; h: number }>): FormDocument {
  if (ids.length < 2) return doc;
  const next = cloneDoc(doc);
  const valid = ids.map((id) => ({ id, r: rects[id], loc: findNodeLocationInDoc(next, id) })).filter((x) => x.r && x.loc);
  if (valid.length < 2) return doc;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const v of valid) {
    minX = Math.min(minX, v.r.x); maxX = Math.max(maxX, v.r.x + v.r.w);
    minY = Math.min(minY, v.r.y); maxY = Math.max(maxY, v.r.y + v.r.h);
  }
  for (const v of valid) {
    if (v.loc!.node.layout.mode !== 'absolute') continue;
    const l = v.loc!.node.layout;
    let nl = l.left, nt = l.top;
    if (mode === 'left') nl += (minX - v.r.x);
    else if (mode === 'right') nl += (maxX - (v.r.x + v.r.w));
    else if (mode === 'hcenter') nl += ((minX + maxX) / 2 - (v.r.x + v.r.w / 2));
    else if (mode === 'top') nt += (minY - v.r.y);
    else if (mode === 'bottom') nt += (maxY - (v.r.y + v.r.h));
    else if (mode === 'vcenter') nt += ((minY + maxY) / 2 - (v.r.y + v.r.h / 2));
    l.left = Math.round(nl); l.top = Math.round(nt);
  }
  for (const p of [next.root, ...next.nonVisual]) {
    for (const s of p.slots ?? []) updateRightOffsetsForSlot(s, next.window.width, next.window.height);
  }
  return next;
}

export function reorderZ(doc: FormDocument, ids: string[], action: 'front' | 'back'): FormDocument {
  const next = cloneDoc(doc);
  const idSet = new Set(ids);
  const visit = (list: NodeSpec[]) => {
    const moving = list.filter((n) => idSet.has(n.id));
    if (moving.length === 0 || moving.length === list.length) return;
    const rest = list.filter((n) => !idSet.has(n.id));
    const nextList = action === 'front' ? [...rest, ...moving] : [...moving, ...rest];
    list.splice(0, list.length, ...nextList);
  };
  const walkList = (n: NodeSpec) => {
    for (const s of n.slots ?? []) { visit(s.children); s.children.forEach(walkList); }
  };
  walkList(next.root);
  for (const nv of next.nonVisual) walkList(nv);
  return next;
}

// Reorders docked nodes (align != 'none') within their align group in their parent slot.
// targetGroupIndex is the insertion index among remaining siblings of the same align group
// (after removing the dragged items). Other groups and alNone items keep their slot positions.
export function reorderDockGroup(doc: FormDocument, ids: string[], targetGroupIndex: number): FormDocument {
  if (!ids.length) return doc;
  const next = cloneDoc(doc);
  const idSet = new Set(ids);

  const visitSlots = (node: NodeSpec) => {
    for (const slot of node.slots ?? []) {
      const hasMovingHere = slot.children.some((c) => idSet.has(c.id));
      if (hasMovingHere) {
        const aligns = Array.from(new Set(slot.children.filter((c) => idSet.has(c.id)).map((c) => getNodeAlign(c))));
        for (const align of aligns) {
          if (align === 'none') continue;
          const groupIndices: number[] = [];
          const groupItems: NodeSpec[] = [];
          slot.children.forEach((c, idx) => {
            if (getNodeAlign(c) === align) { groupIndices.push(idx); groupItems.push(c); }
          });
          const moving = groupItems.filter((c) => idSet.has(c.id));
          const rest = groupItems.filter((c) => !idSet.has(c.id));
          const insertAt = Math.max(0, Math.min(rest.length, Math.round(targetGroupIndex)));
          rest.splice(insertAt, 0, ...moving);
          groupIndices.forEach((idx, i) => { slot.children[idx] = rest[i]; });
        }
      }
      for (const c of slot.children) visitSlots(c);
    }
  };
  visitSlots(next.root);
  for (const nv of next.nonVisual) visitSlots(nv);
  return next;
}
