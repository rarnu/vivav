export interface Anchors {
  left: boolean;
  top: boolean;
  right: boolean;
  bottom: boolean;
}

export interface AbsoluteLayout {
  mode: 'absolute';
  left: number;
  top: number;
  width: number;
  height: number;
  rightOffset: number;
  bottomOffset: number;
  anchors: Anchors;
}

export interface FlowLayout {
  mode: 'flow';
  width?: number | 'auto' | 'fill';
  height?: number | 'auto' | 'fill';
  grow?: number;
  shrink?: number;
  alignSelf?: string;
  margin?: [number, number, number, number];
  colSpan?: number;
  rowSpan?: number;
}

export type NodeLayout = AbsoluteLayout | FlowLayout;

export interface SlotLayout {
  mode: 'flow' | 'absolute';
  direction?: 'column' | 'row';
  width?: number | 'fill' | 'auto';
  height?: number | 'fill' | 'auto';
  grow?: number;
  pad?: number;
  gap?: number;
  justify?: string;
  items?: string;
  scrollable?: boolean;
}

export interface SlotInstance {
  id: string;
  label?: string;
  layout: SlotLayout;
  children: NodeSpec[];
}

export interface NodeSpec {
  id: string;
  type: string;
  catalogId?: string;
  name: string;
  props: Record<string, unknown>;
  layout: NodeLayout;
  events: Record<string, string>;
  slots?: SlotInstance[];
}

export interface WindowSpec {
  title: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  theme: 'system' | 'light' | 'dark';
  background: string | null;
}

export interface GoSpec {
  package: string;
  fileBase: string;
  structName: string;
  businessModel: string;
}

export interface FormDesign {
  gridSize: number;
  showGrid: boolean;
  snapToGrid: boolean;
  showGuides: boolean;
  lockedIds: string[];
  activeTabSlotByNode: Record<string, string>;
}

export interface FormDocument {
  schemaVersion: 1;
  kind: 'form';
  go: GoSpec;
  window: WindowSpec;
  layoutMode: 'absolute' | 'flow';
  root: NodeSpec;
  nonVisual: NodeSpec[];
  design: FormDesign;
}

export type SenderMode = 'snapshot' | 'box';
