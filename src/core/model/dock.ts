import type { NodeSpec } from '../types';

export type DelphiAlign = 'none' | 'top' | 'bottom' | 'left' | 'right' | 'client';

export function getNodeAlign(node: NodeSpec): DelphiAlign {
  const v = node.props.align;
  if (v === 'top' || v === 'bottom' || v === 'left' || v === 'right' || v === 'client') return v;
  return 'none';
}

export interface DockPartition {
  hasDock: boolean;
  top: NodeSpec[];
  bottom: NodeSpec[];
  left: NodeSpec[];
  right: NodeSpec[];
  client: NodeSpec[];
  free: NodeSpec[];
}

export function partitionDockChildren(children: NodeSpec[]): DockPartition {
  const out: DockPartition = {
    hasDock: false, top: [], bottom: [], left: [], right: [], client: [], free: []
  };
  for (const c of children) {
    switch (getNodeAlign(c)) {
      case 'top': out.top.push(c); break;
      case 'bottom': out.bottom.push(c); break;
      case 'left': out.left.push(c); break;
      case 'right': out.right.push(c); break;
      case 'client': out.client.push(c); break;
      default: out.free.push(c); break;
    }
  }
  out.hasDock = out.top.length + out.bottom.length + out.left.length + out.right.length + out.client.length > 0;
  return out;
}

export function dockSizeOf(node: NodeSpec, axis: 'width' | 'height', fallback: number): number {
  if (node.layout.mode === 'absolute') return Math.max(1, Math.round(node.layout[axis]));
  const v = node.layout[axis];
  return typeof v === 'number' && v > 0 ? Math.round(v) : fallback;
}
