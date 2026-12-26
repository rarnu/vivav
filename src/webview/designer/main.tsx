import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { FormDocument, NodeSpec, SlotInstance } from '../../core/types';
import type { GeometryMaps, Rect } from '../../core/model/geometry';
import { computeDropTarget, computeEstimatedGeometry, findNodeLocationInDoc, slotKeyOf } from '../../core/model/geometry';
import { getControlSpec } from '../../core/registry/specs';
import { getPaletteItem } from '../../core/registry';
import type { PreviewFrame } from '../../core/preview/previewEngine';
import {
  PALETTE_DRAG_MIME, type DesignerToHostMessage, type HostToDesignerMessage
} from '../../shared/protocol';
import { vs } from '../shared/vscodeApi';
import '../shared/common.css';
import './style.css';

type Mode = 'design' | 'preview';

interface NodeInfo {
  node: NodeSpec;
  depth: number;
  parent: NodeSpec | null;
  slot: SlotInstance | null;
  locked: boolean;
  hidden: boolean;
}

interface GuideLine { vertical: boolean; pos: number; from: number; to: number }

interface MoveDrag {
  kind: 'move';
  startX: number; startY: number;
  ids: string[];
  primaryId: string;
  origRect: Rect;
  active: boolean;
  dx: number; dy: number;
  guides: GuideLine[];
}

interface ResizeDrag {
  kind: 'resize';
  nodeId: string;
  handle: string;
  orig: Rect;
  cur: Rect;
  startX: number; startY: number;
}

interface MarqueeDrag {
  kind: 'marquee';
  x0: number; y0: number; x1: number; y1: number;
}

type LocalDrag = MoveDrag | ResizeDrag | MarqueeDrag | null;

interface DropPreview {
  parentId: string; slotId: string; slotRect?: Rect; index: number; isFlow: boolean;
  ghostRect: Rect; label: string;
}

function post(m: DesignerToHostMessage): void {
  vs().postMessage(m);
}

function App(): React.JSX.Element {
  const [docUri, setDocUri] = useState<string>('');
  const [doc, setDoc] = useState<FormDocument | null>(null);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [frame, setFrame] = useState<PreviewFrame | null>(null);
  const [pstatus, setPstatus] = useState<'idle' | 'building' | 'ready' | 'error'>('idle');
  const [pmsg, setPmsg] = useState<string>('');
  const [mode, setMode] = useState<Mode>('design');
  const [zoom, setZoom] = useState<number>(1);
  const [paletteDragId, setPaletteDragId] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<DropPreview | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [localDrag, setLocalDrag] = useState<LocalDrag>(null);
  const [layoutProblems, setLayoutProblems] = useState<NonNullable<PreviewFrame['layoutProblems']>>([]);
  const [layoutPanelOpen, setLayoutPanelOpen] = useState(false);
  const [overlayEdit, setOverlayEdit] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const rootDivRef = useRef<HTMLDivElement | null>(null);
  const docRef = useRef<FormDocument | null>(null);
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  docRef.current = doc;
  const paletteDragRef = useRef<string | null>(null);
  paletteDragRef.current = paletteDragId;
  const frameRef = useRef<PreviewFrame | null>(null);
  frameRef.current = frame;

  useEffect(() => {
    const h = (ev: MessageEvent) => {
      const m = ev.data as HostToDesignerMessage;
      switch (m.type) {
        case 'designerState':
          setDocUri(m.docUri);
          setDoc(m.doc);
          setParseErrors(m.parseErrors);
          setSelectedIds(m.selectedIds);
          break;
        case 'previewFrame':
          setFrame(m.frame);
          break;
        case 'previewStatus':
          setPstatus(m.status);
          setPmsg(m.message || '');
          break;
        case 'paletteDrag':
          setPaletteDragId(m.paletteItemId);
          if (!m.paletteItemId) setDropPreview(null);
          break;
        case 'layoutCheckResult':
          setLayoutProblems(m.problems || []);
          setLayoutPanelOpen(true);
          break;
        case 'toast':
          setStatusToast(m.message);
          break;
      }
    };
    window.addEventListener('message', h);
    post({ type: 'ready' });
    return () => window.removeEventListener('message', h);
  }, []);

  const [statusToast, setStatusToast] = useState<string | null>(null);
  const showToast = (msg: string) => {
    setStatusToast(msg);
    setTimeout(() => setStatusToast(null), 2500);
  };

  const geom: GeometryMaps = useMemo(() => {
    const est = doc ? computeEstimatedGeometry(doc) : { nodeBounds: {}, slotSurfaces: {} };
    return {
      nodeBounds: { ...est.nodeBounds, ...(frame?.nodeBounds || {}) },
      slotSurfaces: { ...est.slotSurfaces, ...(frame?.slotSurfaces || {}) }
    };
  }, [doc, frame]);

  const nodeInfos = useMemo(() => doc ? collectNodeInfos(doc) : [], [doc]);

  const getNodeRect = useCallback((n: NodeSpec): Rect | undefined => {
    if (n.props.visible === false) {
      // Hidden nodes are not painted by Viva; use layout estimate for placeholder
      return computeEstimatedGeometry(doc!).nodeBounds[n.id] || geom.nodeBounds[n.id];
    }
    return geom.nodeBounds[n.id];
  }, [geom, doc]);

  const pointInSurface = useCallback((clientX: number, clientY: number) => {
    const el = surfaceRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return { x: (clientX - r.left) / zoomRef.current, y: (clientY - r.top) / zoomRef.current };
  }, []);

  // Global pointer move/up for move/resize/marquee
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const d = localDrag;
      const currentDoc = docRef.current;
      if (!d || !currentDoc) return;
      const pt = pointInSurface(ev.clientX, ev.clientY);
      if (d.kind === 'move') {
        let dx = pt.x - d.startX;
        let dy = pt.y - d.startY;
        const activeNow = d.active || Math.hypot(dx, dy) > 3;
        const guides: GuideLine[] = [];
        if (activeNow) {
          // Alignment guides + snap for primary rect edges/centers
          const others = collectAllRectsExcept(currentDoc, d.ids, geom);
          const movingSet = new Set(d.ids);
          void movingSet;
          const px = d.origRect.x + dx, py = d.origRect.y + dy;
          const pEdgesX = [px, px + d.origRect.w / 2, px + d.origRect.w];
          const pEdgesY = [py, py + d.origRect.h / 2, py + d.origRect.h];
          const targetXs: number[] = [0, currentDoc.window.width / 2, currentDoc.window.width];
          const targetYs: number[] = [0, currentDoc.window.height / 2, currentDoc.window.height];
          for (const r of others) {
            targetXs.push(r.x, r.x + r.w / 2, r.x + r.w);
            targetYs.push(r.y, r.y + r.h / 2, r.y + r.h);
          }
          const thresh = 5 / zoomRef.current;
          let bestX: { delta: number; pos: number } | null = null;
          let bestY: { delta: number; pos: number } | null = null;
          const isDockPrimary = primaryIsDocked(currentDoc, d.primaryId);
          if (!ev.altKey && !isDockPrimary) {
            for (const pe of pEdgesX) for (const tx of targetXs) {
              const delta = tx - pe;
              if (Math.abs(delta) <= thresh && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) bestX = { delta, pos: tx };
            }
            for (const pe of pEdgesY) for (const ty of targetYs) {
              const delta = ty - pe;
              if (Math.abs(delta) <= thresh && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) bestY = { delta, pos: ty };
            }
          }
          if (bestX) {
            dx += bestX.delta;
            if (currentDoc.design.showGuides) guides.push({ vertical: true, pos: bestX.pos, from: 0, to: currentDoc.window.height });
          }
          if (bestY) {
            dy += bestY.delta;
            if (currentDoc.design.showGuides) guides.push({ vertical: false, pos: bestY.pos, from: 0, to: currentDoc.window.width });
          }
        }
        if (Math.round(dx * 10) !== Math.round(d.dx * 10) || Math.round(dy * 10) !== Math.round(d.dy * 10) || activeNow !== d.active) {
          setLocalDrag({ ...d, active: activeNow, dx: activeNow ? dx : 0, dy: activeNow ? dy : 0, guides });
        }
      } else if (d.kind === 'resize') {
        const dx = pt.x - d.startX, dy = pt.y - d.startY;
        let { x, y, w, h } = d.orig;
        const hd = d.handle;
        if (hd.includes('w')) { x += dx; w -= dx; }
        if (hd.includes('e')) { w += dx; }
        if (hd.includes('n')) { y += dy; h -= dy; }
        if (hd.includes('s')) { h += dy; }
        if (ev.shiftKey) {
          const ratio = d.orig.w / Math.max(1, d.orig.h);
          if (hd === 'nw' || hd === 'ne' || hd === 'se' || hd === 'sw') { w = Math.max(w, h * ratio); h = w / ratio; }
        }
        w = Math.max(8, Math.round(w)); h = Math.max(8, Math.round(h));
        x = Math.round(x); y = Math.round(y);
        if (d.cur.x !== x || d.cur.y !== y || d.cur.w !== w || d.cur.h !== h) {
          setLocalDrag({ ...d, cur: { x, y, w, h } });
        }
      } else if (d.kind === 'marquee') {
        if (d.x1 !== pt.x || d.y1 !== pt.y) setLocalDrag({ ...d, x1: pt.x, y1: pt.y });
      }
    };

    const onUp = () => {
      const d = localDrag;
      if (!d || !docRef.current) return;
      const currentDoc = docRef.current;
      if (d.kind === 'move') {
        if (d.active && primaryIsDocked(currentDoc, d.primaryId)) {
          const primaryInfo = nodeInfos.find((n) => n.node.id === d.primaryId);
          const drop = computeDropTarget(currentDoc, {
            x: d.startX + d.dx, y: d.startY + d.dy,
            draggedSpecIds: [primaryInfo?.node.type || 'viva.ui.Button'],
            draggingNodeIds: d.ids, geometry: geom
          });
          const origParentId = primaryInfo?.parent?.id;
          const origSlotId = primaryInfo?.slot?.id;
          const changedSlot = drop.valid && (drop.targetParentId !== origParentId || drop.targetSlotId !== origSlotId);
          if (changedSlot && primaryInfo) {
            const dropLocals: Record<string, { left: number; top: number }> = {};
            for (const id of d.ids) {
              const info = nodeInfos.find((n) => n.node.id === id);
              const r = info ? getNodeRect(info.node) : undefined;
              if (r) dropLocals[id] = { left: drop.left + (r.x - d.origRect.x), top: drop.top + (r.y - d.origRect.y) };
            }
            post({
              type: 'reparentNodes', ids: d.ids, targetParentId: drop.targetParentId, targetSlotId: drop.targetSlotId,
              index: drop.isFlow ? drop.index : undefined, dropLocals,
              slotWidth: drop.slotRect?.w, slotHeight: drop.slotRect?.h
            });
          } else {
            const target = computeDockDragTarget(nodeInfos, geom, d);
            if (target && target.targetGroupIndex !== target.origGroupIndex) {
              post({ type: 'reorderDock', ids: d.ids, targetGroupIndex: target.targetGroupIndex });
            }
          }
          setLocalDrag(null);
          return;
        }
        if (d.active && (d.dx !== 0 || d.dy !== 0)) {
          // Check if dropped into a different slot / flow reorder via computeDropTarget
          const primaryInfo = nodeInfos.find((n) => n.node.id === d.primaryId);
          const cur = ptFromDrag(currentDoc, d);
          const primarySpec = primaryInfo ? getControlSpec(primaryInfo.node.type) : undefined;
          const drop = computeDropTarget(currentDoc, {
            x: d.startX + d.dx, y: d.startY + d.dy,
            draggedSpecIds: [primaryInfo?.node.type || 'viva.ui.Button'],
            draggingNodeIds: d.ids, geometry: geom
          });
          void cur; void primarySpec;
          if (primaryInfo?.slot) {
            const origParentId = primaryInfo.parent!.id;
            const origSlotId = primaryInfo.slot.id;
            const changedSlot = drop.valid && (drop.targetParentId !== origParentId || drop.targetSlotId !== origSlotId);
            const isFlowSameSlot = drop.valid && !changedSlot && drop.isFlow && drop.targetSlotId === origSlotId;
            if (changedSlot || isFlowSameSlot) {
              const dropLocals: Record<string, { left: number; top: number }> = {};
              // Compute offset of each moved node relative to primary
              for (const id of d.ids) {
                const info = nodeInfos.find((n) => n.node.id === id);
                const r = info ? getNodeRect(info.node) : undefined;
                if (r) dropLocals[id] = { left: drop.left + (r.x - d.origRect.x), top: drop.top + (r.y - d.origRect.y) };
              }
              post({
                type: 'reparentNodes', ids: d.ids, targetParentId: drop.targetParentId, targetSlotId: drop.targetSlotId,
                index: isFlowSameSlot ? undefined : drop.index, dropLocals,
                slotWidth: drop.slotRect?.w, slotHeight: drop.slotRect?.h
              });
            } else {
              // Exact snapped integer delta from original primary left/top
              const snappedDx = Math.round(d.origRect.x + d.dx) - Math.round(d.origRect.x);
              const snappedDy = Math.round(d.origRect.y + d.dy) - Math.round(d.origRect.y);
              post({ type: 'moveNodes', ids: d.ids, dx: snappedDx, dy: snappedDy, snap: false });
            }
          } else {
            post({ type: 'moveNodes', ids: d.ids, dx: Math.round(d.dx), dy: Math.round(d.dy), snap: false });
          }
        }
      } else if (d.kind === 'resize') {
        const info = nodeInfos.find((n) => n.node.id === d.nodeId);
        if (info && info.slot && info.slot.layout.mode === 'absolute' && info.node.layout.mode === 'absolute') {
          post({ type: 'resizeNode', nodeId: d.nodeId, patch: { left: d.cur.x, top: d.cur.y, width: d.cur.w, height: d.cur.h } });
        } else if (info) {
          post({ type: 'updateNodeLayoutFlow', nodeIds: [d.nodeId], patch: { width: d.cur.w, height: d.cur.h } });
        }
      } else if (d.kind === 'marquee') {
        const box = normRect(d.x0, d.y0, d.x1, d.y1);
        if (box.w > 3 || box.h > 3) {
          const hitIds = nodeInfos
            .filter((ni) => !ni.locked && !ni.hidden && ni.node.id !== currentDoc.root.id)
            .filter((ni) => {
              const r = geom.nodeBounds[ni.node.id];
              return r && rectsIntersect(box, r);
            })
            .map((ni) => ni.node.id);
          setSelectedIds(hitIds);
          post({ type: 'selectionChange', selectedIds: hitIds });
        }
      }
      setLocalDrag(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [localDrag, geom, nodeInfos, pointInSurface, getNodeRect]);

  // Keyboard shortcuts on designer root
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!doc) return;
    const targetTag = (e.target as HTMLElement)?.tagName;
    if (targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT') return;

    if (mode === 'preview') {
      e.preventDefault();
      const kmap: Record<string, string> = {
        Enter: 'enter', Escape: 'esc', Tab: 'tab', Backspace: 'backspace',
        ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ' ': 'space'
      };
      if (kmap[e.key]) post({ type: 'previewInput', action: 'key', args: { key: kmap[e.key] } });
      else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) post({ type: 'previewInput', action: 'type', args: { text: e.key } });
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); post(e.shiftKey ? { type: 'redo' } : { type: 'undo' }); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); post({ type: 'redo' }); return; }
    if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); if (selectedIds.length) post({ type: 'copyNodes', ids: selectedIds }); return; }
    if (mod && e.key.toLowerCase() === 'x') { e.preventDefault(); if (selectedIds.length) { post({ type: 'copyNodes', ids: selectedIds }); post({ type: 'removeNodes', ids: selectedIds }); } return; }
    if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); post({ type: 'pasteNodes' }); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); if (selectedIds.length) post({ type: 'duplicateNodes', ids: selectedIds }); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (selectedIds.length) { post({ type: 'removeNodes', ids: selectedIds }); setSelectedIds([]); } return; }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (!selectedIds.length) return;
      const loc = findNodeLocationInDoc(doc, selectedIds[0]);
      const parentId = loc?.parent && loc.parent.id !== doc.root.id ? loc.parent.id : undefined;
      const next = parentId ? [parentId] : [];
      setSelectedIds(next);
      post({ type: 'selectionChange', selectedIds: next });
      return;
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      const nextId = cycleSibling(doc, selectedIds[0], e.shiftKey ? -1 : 1);
      if (nextId) { setSelectedIds([nextId]); post({ type: 'selectionChange', selectedIds: [nextId] }); }
      return;
    }

    if (e.key.startsWith('Arrow')) {
      if (!selectedIds.length) return;
      e.preventDefault();
      const fine = e.metaKey || e.ctrlKey;
      const step = fine ? 1 : doc.design.gridSize;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      if (e.shiftKey && selectedIds.length === 1) {
        const n = allNodesList(doc).find((x) => x.id === selectedIds[0]);
        if (n && n.layout.mode === 'absolute') post({ type: 'resizeNode', nodeId: n.id, patch: { width: Math.max(8, n.layout.width + dx), height: Math.max(8, n.layout.height + dy) } });
      } else {
        post({ type: 'moveNodes', ids: selectedIds, dx, dy, snap: false });
      }
      return;
    }

    if (e.key === 'Enter' && selectedIds.length === 1) {
      const n = allNodesList(doc).find((x) => x.id === selectedIds[0]);
      const spec = n ? getControlSpec(n.type) : undefined;
      if (n && spec?.defaultEvent) {
        e.preventDefault();
        post({ type: 'triggerEvent', nodeId: n.id, eventId: spec.defaultEvent, action: 'activate' });
      }
    }
  };

  const onPointerDownSurface = (e: React.PointerEvent) => {
    if (mode !== 'design' || !doc) return;
    if (e.button !== 0) return;
    rootDivRef.current?.focus();
    const pt = pointInSurface(e.clientX, e.clientY);
    const hit = hitTest(doc, nodeInfos, geom, pt.x, pt.y);

    if (!hit || hit.id === doc.root.id) {
      // Click background -> start marquee; clear selection unless shift held
      if (!e.shiftKey && selectedIds.length) {
        setSelectedIds([]);
        post({ type: 'selectionChange', selectedIds: [] });
      }
      setLocalDrag({ kind: 'marquee', x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
      return;
    }

    let nextSel = selectedIds;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      nextSel = selectedIds.includes(hit.id) ? selectedIds.filter((x) => x !== hit.id) : [...selectedIds, hit.id];
    } else if (!selectedIds.includes(hit.id)) {
      nextSel = [hit.id];
    }
    if (e.altKey) {
      // Alt-click selects parent container
      const loc = findNodeLocationInDoc(doc, hit.id);
      const pid = loc?.parent && loc.parent.id !== doc.root.id ? loc.parent.id : undefined;
      if (pid) nextSel = [pid];
    }
    setSelectedIds(nextSel);
    post({ type: 'selectionChange', selectedIds: nextSel });

    // Start potential move for all non-locked selected nodes
    const moveIds = nextSel.filter((id) => {
      const ni = nodeInfos.find((n) => n.node.id === id);
      return ni && !ni.locked;
    });
    if (moveIds.length) {
      const primaryId = moveIds.includes(hit.id) ? hit.id : moveIds[0];
      const origRect = geom.nodeBounds[primaryId] || { x: pt.x, y: pt.y, w: 40, h: 30 };
      setLocalDrag({ kind: 'move', startX: pt.x, startY: pt.y, ids: moveIds, primaryId, origRect, active: false, dx: 0, dy: 0, guides: [] });
    }
  };

  // Palette HTML5 drag/drop handlers
  const onDragOver = (e: React.DragEvent) => {
    if (mode !== 'design' || !doc) return;
    const hasMime = e.dataTransfer.types.includes(PALETTE_DRAG_MIME) || e.dataTransfer.types.includes('text/plain');
    if (!paletteDragId && !hasMime) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const item = paletteDragId ? findPaletteSpecId(paletteDragId) : null;
    const pt = pointInSurface(e.clientX, e.clientY);
    const drop = computeDropTarget(doc, {
      x: pt.x, y: pt.y, draggedSpecIds: [item?.specId || 'viva.ui.Column'],
      geometry: geom, respectGrid: doc.design.snapToGrid
    });
    const spec = item ? getControlSpec(item.specId) : undefined;
    const ghostW = drop.isFlow ? spec?.defaultSize.width || 120 : Math.min(spec?.defaultSize.width || 120, drop.slotRect?.w || 200);
    const ghostH = drop.isFlow ? 28 : spec?.defaultSize.height || 60;
    const parentNode = allNodesList(doc).find((n) => n.id === drop.targetParentId);
    const slot = parentNode?.slots?.find((s) => s.id === drop.targetSlotId);
    setDropPreview({
      parentId: drop.targetParentId, slotId: drop.targetSlotId, slotRect: drop.slotRect,
      index: drop.index, isFlow: drop.isFlow,
      ghostRect: { x: (drop.slotRect?.x ?? 0) + (slot?.layout.pad ?? 0) + (drop.isFlow ? 0 : drop.left), y: (drop.slotRect?.y ?? 0) + (drop.isFlow ? 0 : drop.top), w: ghostW, h: ghostH },
      label: `放入：${parentNode?.name || 'Root'} › ${slot?.label || drop.targetSlotId}${drop.isFlow ? ` (位置 ${drop.index})` : ''}`
    });
  };

  const onDrop = (e: React.DragEvent) => {
    if (mode !== 'design' || !doc) return;
    e.preventDefault();
    e.stopPropagation();
    let itemId = paletteDragRef.current;
    try {
      const raw = e.dataTransfer.getData(PALETTE_DRAG_MIME);
      if (raw) {
        const parsed = JSON.parse(raw) as { paletteItemId?: string };
        if (parsed.paletteItemId) itemId = parsed.paletteItemId;
      }
      if (!itemId) {
        const txt = e.dataTransfer.getData('text/plain');
        if (txt.startsWith('vivav-palette:')) itemId = txt.slice('vivav-palette:'.length);
      }
    } catch { /* use state itemId */ }
    const pt = pointInSurface(e.clientX, e.clientY);
    setDropPreview(null);
    setPaletteDragId(null);
    if (!itemId) return;
    const specId = findPaletteSpecId(itemId)?.specId || 'viva.ui.Column';
    const drop = computeDropTarget(doc, {
      x: pt.x, y: pt.y, draggedSpecIds: [specId], geometry: geom, respectGrid: doc.design.snapToGrid
    });
    if (!drop.valid) { showToast(drop.reason || '此处不能放置该控件'); return; }
    post({
      type: 'insertPaletteItem', paletteItemId: itemId,
      targetParentId: drop.targetParentId, targetSlotId: drop.targetSlotId,
      index: drop.isFlow ? drop.index : undefined,
      localPoint: { left: drop.left, top: drop.top },
      slotWidth: drop.slotRect?.w, slotHeight: drop.slotRect?.h
    });
  };

  const fitZoom = () => {
    if (!doc || !viewportRef.current) return;
    const vw = viewportRef.current.clientWidth - 80;
    const vh = viewportRef.current.clientHeight - 80;
    const z = Math.min(vw / doc.window.width, vh / doc.window.height, 2);
    setZoom(Math.max(0.2, Math.round(z * 100) / 100));
  };

  // Draw overlays
  const selectionBoxes: React.ReactNode[] = [];
  const handleNodes: React.ReactNode[] = [];
  const layoutRects: React.ReactNode[] = [];
  const guides: GuideLine[] = [];

  if (doc) {
    const selSet = new Set(selectedIds);
    for (const id of selectedIds) {
      const info = nodeInfos.find((n) => n.node.id === id);
      if (!info) continue;
      let r = getNodeRect(info.node);
      if (!r) continue;
      if (localDrag?.kind === 'move' && localDrag.active && localDrag.ids.includes(id)) {
        r = { ...r, x: r.x + localDrag.dx, y: r.y + localDrag.dy };
      }
      if (localDrag?.kind === 'resize' && localDrag.nodeId === id) r = localDrag.cur;
      const primary = id === selectedIds[0] || selectedIds.length === 1;
      selectionBoxes.push(
        <div
          key={`sel-${id}`} className={`sel-box ${primary ? 'primary' : ''} ${info.hidden ? 'hidden-node' : ''}`}
          style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
        />
      );
      if (selectedIds.length === 1 && mode === 'design') {
        for (const h of HANDLES) {
          const isFlowNode = info.node.layout.mode === 'flow' || info.slot?.layout.mode === 'flow';
          if (isFlowNode && h.id !== 'e' && h.id !== 's' && h.id !== 'se') continue;
          handleNodes.push(
            <div
              key={`h-${h.id}`} className="resize-handle" data-handle={h.id}
              style={{ left: r.x + r.w * h.fx - 4, top: r.y + r.h * h.fy - 4, cursor: h.cursor }}
              onPointerDown={(ev) => {
                ev.stopPropagation();
                ev.preventDefault();
                const pt = pointInSurface(ev.clientX, ev.clientY);
                setLocalDrag({ kind: 'resize', nodeId: id, handle: h.id, orig: r, cur: { ...r }, startX: pt.x, startY: pt.y });
              }}
            />
          );
        }
      }
    }

    // Hover outline (not when already selected)
    if (mode === 'design' && hoverId && !selSet.has(hoverId)) {
      const hi = nodeInfos.find((n) => n.node.id === hoverId);
      const r = hi ? getNodeRect(hi.node) : undefined;
      if (r && hi && !hi.locked) {
        selectionBoxes.push(<div key="hover-box" className="hover-box" style={{ left: r.x, top: r.y, width: r.w, height: r.h }} />);
      }
    }

    // Hidden nodes placeholders
    if (mode === 'design') {
      for (const ni of nodeInfos) {
        if (!ni.hidden || ni.node.id === doc.root.id) continue;
        const r = geom.nodeBounds[ni.node.id] ? computeEstimatedGeometry(doc).nodeBounds[ni.node.id] : undefined;
        if (r) layoutRects.push(<div key={`hid-${ni.node.id}`} className="hidden-placeholder" style={{ left: r.x, top: r.y, width: r.w, height: r.h }} title={`隐藏控件 ${ni.node.name}`}>隐藏 · {ni.node.name}</div>);
      }
      // Empty container slot hints (overlay UI only, never in generated Go)
      for (const ni of nodeInfos) {
        for (const s of ni.node.slots ?? []) {
          if (s.children.length > 0) continue;
          const sr = geom.slotSurfaces[slotKeyOf(ni.node.id, s.id)];
          if (!sr || sr.w < 40 || sr.h < 24) continue;
          layoutRects.push(
            <div key={`empty-${ni.node.id}-${s.id}`} className="empty-slot-hint" style={{ left: sr.x + 2, top: sr.y + 2, width: Math.max(20, sr.w - 4), height: Math.max(18, sr.h - 4) }}>
              {sr.w > 90 && sr.h > 30 ? `拖入控件到 ${ni.node.name}` : ''}
            </div>
          );
        }
      }
      // Resize label
      if (localDrag?.kind === 'resize') {
        const r = localDrag.cur;
        layoutRects.push(<div key="size-tip" className="drag-size-tip" style={{ left: r.x + r.w + 6, top: r.y + r.h }}>{Math.round(r.w)} × {Math.round(r.h)}</div>);
      }
      if (localDrag?.kind === 'move' && localDrag.active) {
        const d = localDrag;
        guides.push(...d.guides);
        const dockT = computeDockDragTarget(nodeInfos, geom, d);
        if (dockT && dockT.targetGroupIndex !== dockT.origGroupIndex) {
          layoutRects.push(<div key="dock-insert-line" className="insert-bar dock-line" style={{ left: dockT.line.x, top: dockT.line.y, width: dockT.line.w, height: dockT.line.h }} />);
        }
        // Ghost slice of primary node bitmap
        const pr = getNodeRect(nodeInfos.find((n) => n.node.id === d.primaryId)!.node);
        if (pr && frame?.pngBase64) {
          layoutRects.push(
            <div
              key="ghost-slice" className="ghost-slice"
              style={{
                left: d.origRect.x + d.dx, top: d.origRect.y + d.dy, width: pr.w, height: pr.h,
                backgroundImage: `url(data:image/png;base64,${frame.pngBase64})`,
                backgroundSize: `${doc.window.width}px ${doc.window.height}px`,
                backgroundPosition: `${-pr.x}px ${-pr.y}px`
              }}
            />
          );
        }
        // Move delta tooltip
        layoutRects.push(<div key="pos-tip" className="drag-size-tip" style={{ left: d.origRect.x + d.dx, top: Math.max(0, d.origRect.y + d.dy - 22) }}>X: {Math.round(d.origRect.x + d.dx)} Y: {Math.round(d.origRect.y + d.dy)}</div>);
      }
      if (localDrag?.kind === 'marquee') {
        const box = normRect(localDrag.x0, localDrag.y0, localDrag.x1, localDrag.y1);
        layoutRects.push(<div key="marquee" className="marquee-box" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />);
      }
    }

    // Drop preview overlays from palette DnD
    if (dropPreview) {
      if (dropPreview.slotRect) {
        selectionBoxes.push(<div key="drop-slot" className="drop-slot-box" style={{ left: dropPreview.slotRect.x, top: dropPreview.slotRect.y, width: dropPreview.slotRect.w, height: dropPreview.slotRect.h }} />);
      }
      if (dropPreview.isFlow) {
        // Insertion bar position among children of target slot
        const parent = allNodesList(doc).find((n) => n.id === dropPreview.parentId);
        const slot = parent?.slots?.find((s) => s.id === dropPreview.slotId);
        const sr = dropPreview.slotRect;
        if (sr) {
          let barX = sr.x + 4, barY = sr.y + 4, horizBar = (slot?.layout.direction ?? 'column') === 'column';
          if (slot && slot.children.length > 0) {
            const siblingIdx = Math.min(slot.children.length - 1, Math.max(0, dropPreview.index - 1));
            const srChild = geom.nodeBounds[slot.children[siblingIdx].id];
            if (srChild) {
              if (horizBar) { barX = srChild.x; barY = dropPreview.index >= slot.children.length ? srChild.y + srChild.h + 3 : srChild.y - 3; }
              else { barX = dropPreview.index >= slot.children.length ? srChild.x + srChild.w + 3 : srChild.x - 3; barY = srChild.y; }
            }
          }
          selectionBoxes.push(
            horizBar
              ? <div key="insert-bar" className="insert-bar h" style={{ left: barX, top: barY, width: Math.max(30, sr.w - 8) }} />
              : <div key="insert-bar" className="insert-bar v" style={{ left: barX, top: barY, height: Math.max(30, sr.h - 8) }} />
          );
        }
      } else {
        selectionBoxes.push(<div key="drop-ghost" className="drop-ghost-box" style={{ left: dropPreview.ghostRect.x, top: dropPreview.ghostRect.y, width: dropPreview.ghostRect.w, height: dropPreview.ghostRect.h }} />);
      }
      selectionBoxes.push(<div key="drop-label" className="drop-label" style={{ left: (dropPreview.slotRect?.x ?? 0) + 6, top: Math.max(0, (dropPreview.slotRect?.y ?? 0) - 24) }}>{dropPreview.label}</div>);
    }
  }

  const ancestors = useMemo(() => {
    if (!doc || !selectedIds.length) return [];
    const loc = findNodeLocationInDoc(doc, selectedIds[0]);
    return loc ? loc.ancestors : [];
  }, [doc, selectedIds]);

  const win = doc?.window;

  return (
    <div
      ref={rootDivRef}
      className="designer-root"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        // Keep focus tracking within root
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHoverId(null);
      }}
    >
      <div className="canvas-toolbar">
        <div className="seg-group tight">
          <button className={mode === 'design' ? 'active-seg' : 'secondary'} onClick={() => setMode('design')}>设计</button>
          <button className={mode === 'preview' ? 'active-seg' : 'secondary'} onClick={() => { setMode('preview'); setDropPreview(null); }}>运行预览</button>
        </div>
        <span className="t-sep" />
        <button className="secondary tb" title="撤销 (Ctrl/Cmd+Z)" onClick={() => post({ type: 'undo' })}>↶</button>
        <button className="secondary tb" title="重做 (Ctrl/Cmd+Shift+Z)" onClick={() => post({ type: 'redo' })}>↷</button>
        <span className="t-sep" />
        <button className="secondary tb" title="缩小" onClick={() => setZoom((z) => Math.max(0.2, Math.round((z - 0.1) * 100) / 100))}>-</button>
        <span className="zoom-label" onClick={() => setZoom(1)} title="点击恢复 100%">{Math.round(zoom * 100)}%</span>
        <button className="secondary tb" title="放大" onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.1) * 100) / 100))}>+</button>
        <button className="secondary tb" onClick={fitZoom}>适应</button>
        <span className="t-sep" />
        {mode === 'design' ? (
          <>
            <label className="tb-check"><input type="checkbox" checked={Boolean(doc?.design.showGrid)} onChange={(e) => post({ type: 'setDesignFlag', patch: { showGrid: e.target.checked } })} />网格</label>
            <label className="tb-check"><input type="checkbox" checked={Boolean(doc?.design.snapToGrid)} onChange={(e) => post({ type: 'setDesignFlag', patch: { snapToGrid: e.target.checked } })} />吸附</label>
            <label className="tb-check"><input type="checkbox" checked={Boolean(doc?.design.showGuides)} onChange={(e) => post({ type: 'setDesignFlag', patch: { showGuides: e.target.checked } })} />参考线</label>
            <label className="tb-check" title="设计时临时展开浮层以便往里面拖控件（不改变代码中的初始打开状态）"><input type="checkbox" checked={overlayEdit} onChange={(e) => { setOverlayEdit(e.target.checked); post({ type: 'showOverlayEditChanged', show: e.target.checked }); }} />浮层编辑</label>
            {selectedIds.length >= 2 && (
              <>
                <span className="t-sep" />
                {([
                  ['left', '左对齐'], ['hcenter', '水平居中'], ['right', '右对齐'],
                  ['top', '顶对齐'], ['vcenter', '垂直居中'], ['bottom', '底对齐']
                ] as const).map(([m, t]) => (
                  <button key={m} className="secondary tb" title={t} onClick={() => {
                    const rects: Record<string, { x: number; y: number; w: number; h: number }> = {};
                    for (const id of selectedIds) { const r = geom.nodeBounds[id]; if (r) rects[id] = r; }
                    post({ type: 'alignNodes', ids: selectedIds, mode: m, rects });
                  }}>{alignGlyph(m)}</button>
                ))}
                <button className="secondary tb" title="置于顶层" onClick={() => post({ type: 'reorderZ', ids: selectedIds, action: 'front' })}>顶层</button>
                <button className="secondary tb" title="置于底层" onClick={() => post({ type: 'reorderZ', ids: selectedIds, action: 'back' })}>底层</button>
              </>
            )}

            {mode === 'design' && selectedIds.length > 0 && doc && (() => {
              const firstSel = allNodesList(doc).find((n) => n.id === selectedIds[0]);
              if (!firstSel || alignOfNode(firstSel) === 'none') return null;
              return (
                <>
                  <span className="t-sep" />
                  <button className="secondary tb" title="同组停靠顺序前移（如 Top 组里往上排）" onClick={() => {
                    const idx = stepDockTargetIndex(nodeInfos, selectedIds, -1);
                    if (idx !== null) post({ type: 'reorderDock', ids: selectedIds, targetGroupIndex: idx });
                  }}>前移</button>
                  <button className="secondary tb" title="同组停靠顺序后移（如 Top 组里往下排）" onClick={() => {
                    const idx = stepDockTargetIndex(nodeInfos, selectedIds, 1);
                    if (idx !== null) post({ type: 'reorderDock', ids: selectedIds, targetGroupIndex: idx });
                  }}>后移</button>
                  <button className="secondary tb" title="移到同组停靠最前（如最上面的 Top）" onClick={() => post({ type: 'reorderDock', ids: selectedIds, targetGroupIndex: 0 })}>置顶序</button>
                  <button className="secondary tb" title="移到同组停靠最后" onClick={() => post({ type: 'reorderDock', ids: selectedIds, targetGroupIndex: 9999 })}>置底序</button>
                </>
              );
            })()}
          </>
        ) : (
          <span className="preview-hint">运行预览：点击、输入会直接触发 xxx.go 事件</span>
        )}
        <span className="flex-spacer" />
        <button className="secondary tb" title="切换预览亮/暗主题" onClick={() => { const next = theme === 'light' ? 'dark' : 'light'; setTheme(next); post({ type: 'previewTheme', theme: next }); }}>{theme === 'light' ? '浅色' : '深色'}</button>
        <button className="secondary tb" title="Viva 布局体检（裁切/重叠/越界）" onClick={() => post({ type: 'previewLayoutCheck' })}>体检{layoutProblems.length > 0 ? `(${layoutProblems.length})` : ''}</button>
        <button className="secondary tb" onClick={() => post({ type: 'openFile', kind: 'logic' })}>xxx.go</button>
        <button className="tb" onClick={() => post({ type: 'runVivaDev' })} title="在原生窗口中运行 viva dev">原生运行</button>
      </div>

      {parseErrors.length > 0 && (
        <div className="error-banner">
          <b>.form.json 存在解析错误（画布保留上一份有效设计，未覆盖 xxx_form.go）：</b>
          <div>{parseErrors[0]}</div>
        </div>
      )}
      {pstatus === 'error' && (
        <div className="error-banner clickable" onClick={() => post({ type: 'openOutput' })} title="点击打开 Vivav 输出日志">
          <b>预览编译/运行失败（画布保留上一帧画面，点击查看日志）：</b>
          <div className="err-first">{(pmsg.split(/\r?\n/).find((l) => l.trim()) || '').slice(0, 200)}</div>
        </div>
      )}

      {layoutPanelOpen && layoutProblems.length > 0 && (
        <div className="layout-panel">
          <div className="lp-header"><span>布局体检：{layoutProblems.length} 处可疑点</span><button className="link-btn" onClick={() => setLayoutPanelOpen(false)}>关闭</button></div>
          <div className="lp-list">
            {layoutProblems.slice(0, 30).map((p, i) => (
              <div key={i} className="lp-item" title={`${p.kind} @ ${Math.round(p.x)},${Math.round(p.y)}`}>{p.kind}: {p.text || `(${Math.round(p.x)},${Math.round(p.y)})`}</div>
            ))}
          </div>
        </div>
      )}

      <div
        ref={viewportRef}
        className={`canvas-viewport ${mode === 'preview' ? 'preview-mode' : ''}`}
        onWheel={(e) => {
          if (mode === 'preview' && doc) {
            const pt = pointInSurface(e.clientX, e.clientY); post({ type: 'previewInput', action: 'scroll', args: { x: pt.x, y: pt.y, dx: e.deltaX, dy: e.deltaY } });
          }
        }}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDropPreview(null);
        }}
      >
        {doc && win ? (
          <div className="surface-outer" style={{ width: Math.max(win.width, doc.root.layout.mode === 'absolute' ? win.width : win.width) * zoom + 80, height: win.height * zoom + 80 }}>
            <div
              ref={surfaceRef}
              className={`canvas-surface ${doc.design.showGrid && mode === 'design' ? 'with-grid' : ''}`}
              style={{
                width: win.width, height: win.height,
                transform: `scale(${zoom})`, transformOrigin: '0 0',
                backgroundSize: `${(doc.design.gridSize || 4) * 4}px ${(doc.design.gridSize || 4) * 4}px`
              }}
              onPointerDown={onPointerDownSurface}
              onPointerMove={(e) => {
                if (mode !== 'design' || localDrag) return;
                const pt = pointInSurface(e.clientX, e.clientY);
                const hit = hitTest(doc, nodeInfos, geom, pt.x, pt.y);
                const hid = hit && hit.id !== doc.root.id ? hit.id : null;
                if (hid !== hoverId) setHoverId(hid);
              }}
              onPointerLeave={() => { if (!localDrag) setHoverId(null); }}
              onDoubleClick={(e) => {
                if (mode !== 'design' || !doc) return;
                e.stopPropagation();
                const pt = pointInSurface(e.clientX, e.clientY);
                const hit = hitTest(doc, nodeInfos, geom, pt.x, pt.y);
                if (hit && hit.id !== doc.root.id) {
                  const spec = getControlSpec(hit.type);
                  if (spec?.defaultEvent) {
                    post({ type: 'triggerEvent', nodeId: hit.id, eventId: spec.defaultEvent, action: 'activate' });
                  } else {
                    showToast(`${hit.name} 暂无默认事件，可在属性面板 Events 中绑定`);
                  }
                }
              }}
              onContextMenu={(e) => {
                if (mode === 'preview') {
                  e.preventDefault();
                  const pt = pointInSurface(e.clientX, e.clientY);
                  post({ type: 'previewInput', action: 'rightclick', args: { x: pt.x, y: pt.y } });
                }
              }}
              onClick={(e) => {
                if (mode === 'preview' && doc) {
                  const pt = pointInSurface(e.clientX, e.clientY);
                  post({ type: 'previewInput', action: 'click', args: { x: pt.x, y: pt.y } });
                }
              }}
            >
              {frame?.pngBase64 ? (
                <img className="preview-bitmap" src={`data:image/png;base64,${frame.pngBase64}`} width={win.width} height={win.height} draggable={false} alt="preview" />
              ) : (
                <div className="no-preview-hint">
                  <div className="np-title">{pstatus === 'building' ? '正在首次构建预览…' : '实时预览准备中'}</div>
                  <div className="np-sub">下方轮廓为布局估算位置，预览帧就绪后自动替换为 Viva 真实渲染像素</div>
                </div>
              )}
              {!frame?.pngBase64 && doc && (
                <svg className="estimated-svg" width={win.width} height={win.height}>
                  {nodeInfos.filter((n) => !n.hidden && n.node.id !== doc.root.id && !getNodeRect(n.node)).map((ni) => {
                    const r = geom.nodeBounds[ni.node.id];
                    return r ? <rect key={ni.node.id} x={r.x} y={r.y} width={r.w} height={r.h} className="est-rect" /> : null;
                  })}
                </svg>
              )}
              <div className="overlay-layer">
                {layoutRects}
                {selectionBoxes}
                {guides.map((g, i) => g.vertical
                  ? <div key={`g-${i}`} className="guide-line v" style={{ left: g.pos, top: g.from, height: g.to - g.from }} />
                  : <div key={`g-${i}`} className="guide-line h" style={{ top: g.pos, left: g.from, width: g.to - g.from }} />)}
                {handleNodes}
                {layoutProblems.map((p, i) => <div key={`lp-${i}`} className="layout-problem-box" style={{ left: p.x, top: p.y, width: p.w, height: p.h }} />)}
              </div>
            </div>
          </div>
        ) : (
          <div className="empty-state">{parseErrors.length ? '请修复 JSON 后重试' : '加载设计文档…'}</div>
        )}
      </div>

      {statusToast && <div className="floating-toast">{statusToast}</div>}

      <div className="designer-bottombar">
        <div className="breadcrumbs">
          <span className={`crumb ${selectedIds.length === 0 ? 'current' : ''}`} onClick={() => { setSelectedIds([]); post({ type: 'selectionChange', selectedIds: [] }); }}>窗体</span>
          {doc && ancestors.filter((aid) => aid !== doc.root.id).map((aid) => {
            const n = allNodesList(doc).find((x) => x.id === aid);
            if (!n) return null;
            return (
              <React.Fragment key={aid}>
                <span className="crumb-sep">›</span>
                <span className="crumb" onClick={() => { setSelectedIds([n.id]); post({ type: 'selectionChange', selectedIds: [n.id] }); }}>{n.name}</span>
              </React.Fragment>
            );
          })}
          {selectedIds.length > 0 && doc && (
            <>
              <span className="crumb-sep">›</span>
              {selectedIds.map((sid) => {
                const n = allNodesList(doc).find((x) => x.id === sid);
                return n ? <span key={sid} className="crumb current" title="点击在 xxx_form.go 中定位生成声明" onClick={() => post({ type: 'openFile', kind: 'form' })}>{n.name}</span> : null;
              })}
            </>
          )}
        </div>
        <div className="bottom-right">
          {doc && doc.nonVisual.length > 0 && (
            <div className="nonvisual-chips" title="浮层与非可视组件托盘">
              {doc.nonVisual.map((ov) => (
                <span key={ov.id} className={`nv-chip ${selectedIds.includes(ov.id) ? 'selected' : ''}`} onClick={() => { setSelectedIds([ov.id]); post({ type: 'selectionChange', selectedIds: [ov.id] }); }}>{ov.name}</span>
              ))}
            </div>
          )}
          <span className={`pstatus-dot status-${pstatus}`}>{pstatus === 'building' ? '构建预览中…' : pstatus === 'ready' ? '预览就绪' : pstatus === 'error' ? '预览错误' : '预览待命'}</span>
        </div>
      </div>
    </div>
  );
}

const HANDLES = [
  { id: 'nw', fx: 0, fy: 0, cursor: 'nwse-resize' }, { id: 'n', fx: 0.5, fy: 0, cursor: 'ns-resize' },
  { id: 'ne', fx: 1, fy: 0, cursor: 'nesw-resize' }, { id: 'e', fx: 1, fy: 0.5, cursor: 'ew-resize' },
  { id: 'se', fx: 1, fy: 1, cursor: 'nwse-resize' }, { id: 's', fx: 0.5, fy: 1, cursor: 'ns-resize' },
  { id: 'sw', fx: 0, fy: 1, cursor: 'nesw-resize' }, { id: 'w', fx: 0, fy: 0.5, cursor: 'ew-resize' }
];

function collectNodeInfos(doc: FormDocument): NodeInfo[] {
  const out: NodeInfo[] = [];
  const lockedSet = new Set(doc.design.lockedIds);
  const walk = (n: NodeSpec, depth: number, parent: NodeSpec | null, slot: SlotInstance | null, ancestorLocked: boolean) => {
    const locked = ancestorLocked || lockedSet.has(n.id);
    out.push({ node: n, depth, parent, slot, locked, hidden: n.props.visible === false });
    for (const s of n.slots ?? []) {
      for (const c of s.children) walk(c, depth + 1, n, s, locked);
    }
  };
  walk(doc.root, 0, null, null, false);
  for (const nv of doc.nonVisual) walk(nv, 0, null, null, false);
  return out;
}

function allNodesList(doc: FormDocument): NodeSpec[] {
  return collectNodeInfos(doc).map((i) => i.node);
}

function hitTest(doc: FormDocument, infos: NodeInfo[], geom: GeometryMaps, x: number, y: number): NodeSpec | null {
  const matches = infos.filter((ni) => {
    if (ni.locked) return false;
    const r = ni.hidden ? computeEstimatedGeometry(doc).nodeBounds[ni.node.id] : geom.nodeBounds[ni.node.id];
    if (!r) return false;
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  });
  if (matches.length === 0) return null;
  // Non-root nodes preferred by depth desc, then smaller area
  const nonRoot = matches.filter((m) => m.node.id !== doc.root.id);
  const pool = nonRoot.length ? nonRoot : matches;
  pool.sort((a, b) => {
    if (b.depth !== a.depth) return b.depth - a.depth;
    const ra = geom.nodeBounds[a.node.id], rb = geom.nodeBounds[b.node.id];
    return (ra ? ra.w * ra.h : 1) - (rb ? rb.w * rb.h : 1);
  });
  return pool[0].node;
}

function collectAllRectsExcept(doc: FormDocument, excludeIds: string[], geom: GeometryMaps): Rect[] {
  const set = new Set<string>(excludeIds);
  for (const id of excludeIds) {
    const loc = findNodeLocationInDoc(doc, id);
    if (loc) {
      const stack = [loc.node];
      while (stack.length) {
        const n = stack.pop()!;
        set.add(n.id);
        for (const s of n.slots ?? []) stack.push(...s.children);
      }
    }
  }
  const rects: Rect[] = [];
  for (const [id, r] of Object.entries(geom.nodeBounds)) if (!set.has(id) && id !== doc.root.id) rects.push(r);
  return rects;
}

function ptFromDrag(_doc: FormDocument, d: MoveDrag): { x: number; y: number } {
  return { x: d.startX + d.dx, y: d.startY + d.dy };
}

function normRect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function cycleSibling(doc: FormDocument, currentId: string | undefined, dir: number): string | null {
  if (!currentId) return doc.root.id;
  const loc = findNodeLocationInDoc(doc, currentId);
  if (!loc || !loc.slot || loc.slot.children.length < 2) return currentId;
  const list = loc.slot.children;
  const next = (loc.index + dir + list.length) % list.length;
  return list[next].id;
}

function alignGlyph(mode: string): string {
  switch (mode) {
    case 'left': return '⇤';
    case 'right': return '⇥';
    case 'hcenter': return '↔';
    case 'top': return '⤒';
    case 'bottom': return '⤓';
    default: return '↕';
  }
}

function findPaletteSpecId(paletteItemId: string): { specId: string } | null {
  const item = getPaletteItem(paletteItemId);
  return item ? { specId: item.controlSpecId } : null;
}

function primaryIsDocked(_doc: FormDocument, id: string): boolean {
  const n = allNodesList(_doc).find((x) => x.id === id);
  return n ? alignOfNode(n) !== 'none' : false;
}

function alignOfNode(n: NodeSpec): string {
  const a = n.props.align;
  return a === 'top' || a === 'bottom' || a === 'left' || a === 'right' || a === 'client' ? a : 'none';
}

interface DockDragTarget {
  targetGroupIndex: number;
  origGroupIndex: number;
  line: { x: number; y: number; w: number; h: number };
  align: string;
}

function computeDockDragTarget(
  nodeInfos: { node: NodeSpec; slot?: SlotInstance | null; parent?: NodeSpec | null }[], geom: GeometryMaps, d: MoveDrag
): DockDragTarget | null {
  const primaryInfo = nodeInfos.find((n) => n.node.id === d.primaryId);
  if (!primaryInfo || !primaryInfo.slot || !primaryInfo.parent) return null;
  const align = alignOfNode(primaryInfo.node);
  if (align === 'none') return null;

  const slot = primaryInfo.slot;
  const groupItems = slot.children.filter((c) => alignOfNode(c) === align);
  const rest = groupItems.filter((c) => !d.ids.includes(c.id));
  const origGroupIndex = groupItems.filter((c) => {
    if (d.ids.includes(c.id)) return false;
    return groupItems.indexOf(c) < groupItems.findIndex((g) => g.id === d.primaryId);
  }).length;

  const horizontal = align === 'left' || align === 'right';
  const pointerCoord = horizontal
    ? d.origRect.x + d.origRect.w / 2 + d.dx
    : d.origRect.y + d.origRect.h / 2 + d.dy;

  let targetIndex = rest.length;
  for (let i = 0; i < rest.length; i++) {
    const r = geom.nodeBounds[rest[i].id];
    if (!r) continue;
    const center = horizontal ? r.x + r.w / 2 : r.y + r.h / 2;
    if (pointerCoord < center) { targetIndex = i; break; }
  }

  let line: { x: number; y: number; w: number; h: number };
  if (rest.length === 0) {
    line = { x: d.origRect.x, y: d.origRect.y - 2, w: d.origRect.w, h: 4 };
  } else if (targetIndex < rest.length) {
    const sr = geom.nodeBounds[rest[targetIndex].id] || d.origRect;
    line = horizontal
      ? { x: sr.x - 2, y: sr.y, w: 4, h: sr.h }
      : { x: sr.x, y: sr.y - 2, w: sr.w, h: 4 };
  } else {
    const lastR = geom.nodeBounds[rest[rest.length - 1].id] || d.origRect;
    line = horizontal
      ? { x: lastR.x + lastR.w - 2, y: lastR.y, w: 4, h: lastR.h }
      : { x: lastR.x, y: lastR.y + lastR.h - 2, w: lastR.w, h: 4 };
  }
  return { targetGroupIndex: targetIndex, origGroupIndex, line, align };
}

function stepDockTargetIndex(infos: { node: NodeSpec }[], ids: string[], delta: number): number | null {
  if (!ids.length) return null;
  const info = infos.find((i) => i.node.id === ids[0]) as { node: NodeSpec; slot?: SlotInstance | null } | undefined;
  if (!info || !info.slot) return null;
  const align = alignOfNode(info.node);
  if (align === 'none') return null;
  const group = info.slot.children.filter((c) => alignOfNode(c) === align);
  const idx = group.findIndex((c) => c.id === ids[0]);
  if (idx < 0) return null;
  const idSet = new Set(ids);
  const beforeRest = group.slice(0, idx).filter((c) => !idSet.has(c.id)).length;
  const target = delta === 9999 ? 9999 : delta === -9999 ? 0 : beforeRest + delta;
  return target;
}

createRoot(document.getElementById('root')!).render(<App />);
