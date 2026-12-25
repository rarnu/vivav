import * as vscode from 'vscode';
import type { FormDocument, NodeSpec } from '../core/types';
import { getControlSpec } from '../core/registry/specs';
import type { SessionCoordinator } from './sessionCoordinator';

interface StructureItem {
  kind: 'node' | 'slot' | 'overlayGroup';
  id: string;
  label: string;
  description?: string;
  node?: NodeSpec;
  slotId?: string;
  icon: string;
  childrenCount: number;
}

export class StructureTreeProvider implements vscode.TreeDataProvider<StructureItem> {
  private emitter = new vscode.EventEmitter<StructureItem | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private coordinator: SessionCoordinator) {
    coordinator.onStructureChanged = () => this.emitter.fire();
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: StructureItem): vscode.TreeItem {
    const collapsible = element.childrenCount > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None;
    const item = new vscode.TreeItem(element.label, collapsible);
    item.id = element.id;
    item.description = element.description;
    item.iconPath = new vscode.ThemeIcon(element.icon);
    if (element.kind === 'node' && element.node) {
      item.tooltip = `${element.node.name} (${element.description || element.node.type})`;
      item.command = {
        command: 'vivav.structureSelect',
        title: 'Select Node',
        arguments: [element.node.id]
      };
      item.contextValue = 'vivavNode';
    } else if (element.kind === 'slot') {
      item.tooltip = `槽位: ${element.label}（选中可编辑槽位布局）`;
    }
    return item;
  }

  getChildren(element?: StructureItem): StructureItem[] {
    const entry = this.coordinator.getActiveEntry();
    if (!entry || !entry.doc) return [];
    if (!element) {
      const rootItem = this.nodeToItem(entry.doc.root);
      const out: StructureItem[] = [rootItem];
      if (entry.doc.nonVisual.length > 0) {
        out.push({
          kind: 'overlayGroup', id: '__nonvisual_group__', label: '浮层与非可视',
          icon: 'layers', childrenCount: entry.doc.nonVisual.length,
          description: `${entry.doc.nonVisual.length}`
        });
      }
      return out;
    }
    if (element.kind === 'overlayGroup') {
      return entry.doc.nonVisual.map((n) => this.nodeToItem(n));
    }
    if (element.kind === 'slot' && element.slotId) {
      // Find parent node by prefix encoded in id "slot:<parentId>:<slotId>"? Use lookup via recursive search matching slot object id.
      const found = findSlotByCompositeKey(entry.doc, element.id);
      if (!found) return [];
      return found.slot.children.map((c) => this.nodeToItem(c));
    }
    if (element.kind === 'node' && element.node) {
      const current = findNodeById(entry.doc, element.node.id) ?? element.node;
      const items: StructureItem[] = [];
      for (const slot of current.slots ?? []) {
        items.push({
          kind: 'slot', id: `slot:${current.id}:${slot.id}:${hashShort(slot.id)}`,
          label: `${slot.label || slot.id}`, description: slot.layout.mode === 'absolute' ? '自由' : '流式',
          icon: 'symbol-namespace', slotId: slot.id, childrenCount: slot.children.length
        });
      }
      return items;
    }
    return [];
  }

  private nodeToItem(node: NodeSpec): StructureItem {
    const spec = getControlSpec(node.type);
    const locked = this.coordinator.getActiveEntry()?.doc?.design.lockedIds.includes(node.id);
    return {
      kind: 'node', id: node.id, label: node.name,
      description: `${spec?.titleZh || spec?.title || node.type}${locked ? ' 🔒' : ''}`,
      node, icon: iconForSpec(spec?.functionalGroup || 'data'), childrenCount: countChildrenSlots(node)
    };
  }
}

function countChildrenSlots(node: NodeSpec): number {
  return (node.slots ?? []).length;
}

function iconForSpec(group: string): string {
  switch (group) {
    case 'layout': return 'layout';
    case 'primitives': return 'symbol-string';
    case 'buttons': return 'circle-large-outline';
    case 'forms': return 'edit';
    case 'base': return 'symbol-misc';
    case 'overlays': return 'window';
    default: return 'symbol-field';
  }
}

function findNodeById(doc: FormDocument, id: string): NodeSpec | undefined {
  let found: NodeSpec | undefined;
  const walk = (n: NodeSpec) => {
    if (n.id === id) found = n;
    for (const s of n.slots ?? []) s.children.forEach(walk);
  };
  walk(doc.root);
  for (const nv of doc.nonVisual) walk(nv);
  return found;
}

function findSlotByCompositeKey(doc: FormDocument, compositeId: string): { node: NodeSpec; slot: NonNullable<NodeSpec['slots']>[number] } | undefined {
  let found: { node: NodeSpec; slot: NonNullable<NodeSpec['slots']>[number] } | undefined;
  const walk = (n: NodeSpec) => {
    for (const s of n.slots ?? []) {
      if (compositeId === `slot:${n.id}:${s.id}:${hashShort(s.id)}`) found = { node: n, slot: s };
      for (const c of s.children) walk(c);
    }
  };
  walk(doc.root);
  for (const nv of doc.nonVisual) walk(nv);
  return found;
}

function hashShort(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(Math.abs(h));
}
