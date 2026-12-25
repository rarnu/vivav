import type { FormDocument, NodeSpec, SlotInstance } from '../types';
import { getControlSpec } from '../registry/specs';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GeometryMaps {
  nodeBounds: Record<string, Rect>;
  slotSurfaces: Record<string, Rect>;
}

export function slotKeyOf(parentId: string, slotId: string): string {
  return `${parentId}/${slotId}`;
}

export function computeEstimatedGeometry(doc: FormDocument): GeometryMaps {
  const nodeBounds: Record<string, Rect> = {};
  const slotSurfaces: Record<string, Rect> = {};

  const placeNode = (node: NodeSpec, parentRect: Rect, depth: number) => {
    const spec = getControlSpec(node.type);
    let rect: Rect;
    if (spec?.placement === 'formOverlay') {
      const w = Number(node.props.width ?? spec.defaultSize.width) || spec.defaultSize.width;
      const h = Number(node.props.height ?? spec.defaultSize.height) || spec.defaultSize.height;
      const x = parentRect.x + Math.max(0, (parentRect.w - w) / 2);
      const y = parentRect.y + Math.max(0, (parentRect.h - h) / 2);
      rect = { x, y, w, h };
    } else if (node.layout.mode === 'absolute') {
      rect = { x: parentRect.x + node.layout.left, y: parentRect.y + node.layout.top, w: node.layout.width, h: node.layout.height };
    } else {
      rect = { x: parentRect.x, y: parentRect.y, w: parentRect.w, h: 32 };
      if (typeof node.layout.width === 'number') rect.w = node.layout.width;
      if (typeof node.layout.height === 'number') rect.h = node.layout.height;
    }
    nodeBounds[node.id] = rect;
    placeSlots(node, rect, depth + 1);
  };

  const placeSlots = (node: NodeSpec, ownRect: Rect, depth: number) => {
    for (const slot of node.slots ?? []) {
      const pad = slot.layout.pad ?? 0;
      // Inner slot surface sits inside the node's padding area (approximation).
      const inner: Rect = { x: ownRect.x + pad, y: ownRect.y + pad, w: Math.max(20, ownRect.w - 2 * pad), h: Math.max(20, ownRect.h - 2 * pad) };
      slotSurfaces[slotKeyOf(node.id, slot.id)] = inner;
      if (slot.layout.mode === 'flow') {
        const dir = slot.layout.direction ?? 'column';
        const gap = slot.layout.gap ?? 0;
        let cursor = dir === 'row' ? inner.x + pad : inner.y + pad;
        for (const child of slot.children) {
          const spec = getControlSpec(child.type);
          let cw = spec?.defaultSize.width ?? 80;
          let ch = spec?.defaultSize.height ?? 32;
          if (child.layout.mode === 'flow') {
            if (typeof child.layout.width === 'number') cw = child.layout.width;
            if (child.layout.width === 'fill') cw = inner.w;
            if (typeof child.layout.height === 'number') ch = child.layout.height;
          }
          const r: Rect = dir === 'row'
            ? { x: cursor, y: inner.y + pad, w: cw, h: ch }
            : { x: inner.x + pad, y: cursor, w: cw, h: ch };
          nodeBounds[child.id] = r;
          placeSlots(child, r, depth + 1);
          cursor += (dir === 'row' ? cw : ch) + gap;
        }
      } else {
        for (const child of slot.children) placeNode(child, inner, depth);
      }
    }
  };

  const rootRect = { x: 0, y: 0, w: doc.window.width, h: doc.window.height };
  nodeBounds[doc.root.id] = rootRect;
  placeSlots(doc.root, rootRect, 0);
  for (const ov of doc.nonVisual) placeNode(ov, rootRect, 0);
  // Also place formOverlay children of root's slots (they are inside root slots but positioned as overlay)
  const walkOverlays = (n: NodeSpec) => {
    for (const s of n.slots ?? []) {
      for (const c of s.children) {
        const spec = getControlSpec(c.type);
        if (spec?.placement === 'formOverlay') placeNode(c, rootRect, 0);
        else walkOverlays(c);
      }
    }
  };
  walkOverlays(doc.root);
  return { nodeBounds, slotSurfaces };
}

export function isLocked(nodeId: string, lockedIds: string[], ancestors: string[]): boolean {
  return lockedIds.includes(nodeId) || ancestors.some((a) => lockedIds.includes(a));
}

export function collectSubtreeIds(node: NodeSpec): Set<string> {
  const set = new Set<string>();
  const walk = (n: NodeSpec) => {
    set.add(n.id);
    for (const s of n.slots ?? []) s.children.forEach(walk);
  };
  walk(node);
  return set;
}

export function findNodeLocation(root: NodeSpec, nodeId: string): {
  node: NodeSpec; parent: NodeSpec | null; slot: SlotInstance | null; index: number; ancestors: string[];
} | null {
  const search = (n: NodeSpec, parent: NodeSpec | null, slot: SlotInstance | null, index: number, ancestors: string[]): ReturnType<typeof findNodeLocation> => {
    if (n.id === nodeId) return { node: n, parent, slot, index, ancestors };
    for (const s of n.slots ?? []) {
      for (let i = 0; i < s.children.length; i++) {
        const found = search(s.children[i], n, s, i, [...ancestors, n.id]);
        if (found) return found;
      }
    }
    return null;
  };
  return search(root, null, null, -1, []);
}

export function findNodeLocationInDoc(doc: FormDocument, nodeId: string) {
  const inRoot = findNodeLocation(doc.root, nodeId);
  if (inRoot) return inRoot;
  for (const nv of doc.nonVisual) {
    const found = findNodeLocation(nv, nodeId);
    if (found) return found;
  }
  return null;
}

export interface DropComputationInput {
  x: number;
  y: number;
  draggedSpecIds: string[];
  draggingNodeIds?: string[];
  geometry?: GeometryMaps;
  forceOuterDelta?: number; // Alt/Space cycling outward 0..n-1
  grabOffset?: { x: number; y: number };
  respectGrid?: boolean;
}

export interface DropComputation {
  targetParentId: string;
  targetSlotId: string;
  index: number;
  left: number;
  top: number;
  valid: boolean;
  reason?: string;
  slotRect?: Rect;
  isFlow: boolean;
}

export function computeDropTarget(doc: FormDocument, input: DropComputationInput): DropComputation {
  const geom = input.geometry ?? computeEstimatedGeometry(doc);
  const dragIds = input.draggingNodeIds ?? [];
  const excludedIds = new Set<string>(dragIds);
  for (const id of dragIds) {
    const loc = findNodeLocation(doc.root, id);
    if (loc) for (const d of collectSubtreeIds(loc.node)) excludedIds.add(d);
  }

  interface SlotCandidate { parent: NodeSpec; slot: SlotInstance; rect: Rect; depth: number; ancestors: string[] }
  const candidates: SlotCandidate[] = [];
  const collect = (node: NodeSpec, depth: number, ancestors: string[]) => {
    if (!isLocked(node.id, doc.design.lockedIds, ancestors)) {
      for (const slot of node.slots ?? []) {
        const rect = geom.slotSurfaces[slotKeyOf(node.id, slot.id)];
        if (rect && slotAccepts(node, slot, input.draggedSpecIds)) {
          candidates.push({ parent: node, slot, rect, depth, ancestors });
        }
      }
    }
    for (const s of node.slots ?? []) {
      for (const c of s.children) {
        if (!excludedIds.has(c.id)) collect(c, depth + 1, [...ancestors, node.id]);
      }
    }
  };
  collect(doc.root, 0, []);
  for (const ov of doc.nonVisual) collect(ov, 0, []);

  const containing = candidates
    .filter((c) => input.x >= c.rect.x && input.x <= c.rect.x + c.rect.w && input.y >= c.rect.y && input.y <= c.rect.y + c.rect.h)
    .sort((a, b) => (b.depth - a.depth) || (a.rect.w * a.rect.h - b.rect.w * b.rect.h));

  const fallbackParent = doc.root;
  if (containing.length === 0) {
    const slot = fallbackParent.slots?.[0];
    const rect = slot ? geom.slotSurfaces[slotKeyOf(fallbackParent.id, slot.id)] : undefined;
    return {
      targetParentId: fallbackParent.id, targetSlotId: slot?.id ?? 'content', index: slot?.children.length ?? 0,
      left: input.x - (rect?.x ?? 0), top: input.y - (rect?.y ?? 0),
      valid: Boolean(slot), reason: slot ? undefined : '根容器没有可用槽位', slotRect: rect, isFlow: slot?.layout.mode === 'flow'
    };
  }

  const outerIdx = Math.min(containing.length - 1, Math.max(0, input.forceOuterDelta ?? 0));
  const chosen = containing[outerIdx];
  const isFlow = chosen.slot.layout.mode === 'flow';
  const pad = chosen.slot.layout.pad ?? 0;
  const localX = input.x - chosen.rect.x - pad - (input.grabOffset?.x ?? 0);
  const localY = input.y - chosen.rect.y - pad - (input.grabOffset?.y ?? 0);
  let left = Math.round(localX);
  let top = Math.round(localY);
  if (input.respectGrid !== false && doc.design.snapToGrid && doc.design.gridSize > 0) {
    left = Math.round(left / doc.design.gridSize) * doc.design.gridSize;
    top = Math.round(top / doc.design.gridSize) * doc.design.gridSize;
  }

  let index = chosen.slot.children.length;
  if (isFlow) {
    const dir = chosen.slot.layout.direction ?? 'column';
    const others = chosen.slot.children.filter((c) => !dragIds.includes(c.id));
    index = others.length;
    for (let i = 0; i < others.length; i++) {
      const r = geom.nodeBounds[others[i].id];
      if (!r) continue;
      const mid = dir === 'row' ? r.x + r.w / 2 : r.y + r.h / 2;
      const mouse = dir === 'row' ? input.x : input.y;
      if (mouse < mid) { index = i; break; }
    }
  }

  return {
    targetParentId: chosen.parent.id, targetSlotId: chosen.slot.id, index,
    left, top, valid: true, slotRect: chosen.rect, isFlow
  };
}

function slotAccepts(parent: NodeSpec, slot: SlotInstance, draggedSpecIds: string[]): boolean {
  const parentSpec = getControlSpec(parent.type);
  if (parentSpec?.rejects?.length && inputAnyInList(draggedSpecIds, parentSpec.rejects)) return false;
  if (slot.id === 'headerExtra') {
    // Header Extra is intended for compact action controls, allow buttons/badges/switches etc.
    return true;
  }
  if (parentSpec?.accepts?.length && !inputEveryInList(draggedSpecIds, parentSpec.accepts)) {
    // Prefix or exact matching
    const allowed = draggedSpecIds.every((id) => parentSpec.accepts!.some((a) => id.startsWith(a)));
    if (!allowed) return false;
  }
  return true;
}

function inputAnyInList(items: string[], list: string[]): boolean {
  return items.some((i) => list.some((l) => i === l || i.startsWith(l)));
}
function inputEveryInList(items: string[], list: string[]): boolean {
  return items.every((i) => list.some((l) => i === l || i.startsWith(l)));
}
