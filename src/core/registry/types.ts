import type { NodeLayout, NodeSpec, SlotLayout } from '../types';

export type { NodeLayout, SlotLayout };
export type SlotLayoutSpec = SlotLayout;

export type ValueType =
  | { kind: 'string'; multiline?: boolean }
  | { kind: 'number'; min?: number; max?: number; step?: number }
  | { kind: 'bool' }
  | { kind: 'enum'; options: { label: string; value: string; goExpr?: string }[] }
  | { kind: 'color' }
  | { kind: 'stringList' }
  | { kind: 'objectList'; itemFields: PropertySpec[] }
  | { kind: 'icon' }
  | { kind: 'nodeRef' }
  | { kind: 'goExpr' };

export interface PropertySpec {
  key: string;
  label: string;
  category: string;
  type: ValueType;
  default: unknown;
  description?: string;
  target?: 'ctor' | 'box' | 'state' | 'spec';
  boxMethod?: string;
  emitTemplate?: string | ((value: unknown, props: Record<string, unknown>) => string);
  emitIf?: (props: Record<string, unknown>) => boolean;
  dependsOn?: { key: string; truthy?: boolean; equals?: unknown };
  goKind?: 'rune';
  fieldName?: boolean;
  goTypeStr?: string;
  goFieldName?: string;
  order?: number;
}

export interface EventSpec {
  id: string;
  label: string;
  defaultSuffix: string;
  trigger:
    | { kind: 'boxChain'; expr: string }
    | { kind: 'stateMethod'; expr: string }
    | { kind: 'callbackField'; expr: string };
  indexExpr?: string;
  textExpr?: string;
  valueExpr?: string;
  unpack?: { names: string[]; okName?: string };
  customOnly?: boolean;
  handlerParams?: { sig: string; types: string[] };
  callbackTpl?: string;
  description: string;
}

export interface SlotSpec {
  id: string;
  label: string;
  defaultLayout: SlotLayout;
  optional?: boolean;
  dynamicGroup?: string;
}

export interface FieldSpec {
  nameExpr: (node: NodeSpec) => string;
  type: string;
  initExpr?: (node: NodeSpec) => string | undefined;
  initAfterOthers?: boolean;
}

export interface NodeBuildContext {
  node: NodeSpec;
  prop(key: string): unknown;
  goProp(key: string): string;
  fieldIdent(propKey?: string): string;
  fieldExpr(propKey?: string): string;
  refFieldExpr(propKey?: string): string;
  bindRef(propKey?: string): string;
  choiceLabelFunc(): string;
  closureForSlot(slotId: string): string;
  nullableClosureForSlot(slotId: string): string;
  renderSlotStatements(slotId: string): string;
  renderSlotRaw?(slotId: string): string;
  withRowScope?(indexExpr: string, dataExpr: string, render: () => string): string;
  rowDataExpr?: string;
  previewInstr?: boolean;
  anchorExpr?(): string;
  openExpr?: string;
  hasSlotChildren(slotId: string): boolean;
  eventBlock(bVar: string): string;
}

export interface ImportSpec {
  path: string;
  alias?: string;
}

export interface SlotEmitSpec {
  kind: 'children' | 'custom';
}

export interface ControlSpec {
  id: string;
  catalogIds: string[];
  title: string;
  titleZh: string;
  defaultBaseName: string;
  adapterKind: 'node' | 'preset' | 'slotRecipe' | 'template';
  presetProps?: Record<string, unknown>;
  functionalGroup: string;
  icon: string;
  defaultSize: { width: number; height: number };
  defaultFlowLayout?: Partial<NodeLayout> & { mode?: 'flow' };
  minSize?: { width: number; height: number };
  slots?: SlotSpec[];
  choiceDrivenSlots?: { choicesProp: string; itemKeyField?: string; slotPrefix?: string };
  programmaticHandle?: boolean;
  metaHandle?: boolean;
  resultBoxVar?: string;
  handleLabelProp?: string;
  accepts?: string[];
  rejects?: string[];
  placement?: 'child' | 'formOverlay' | 'nonVisual';
  isContainer?: boolean;
  previewFidelity: 'full' | 'partial' | 'placeholder';
  imports?: ImportSpec[];
  stateFields?: FieldSpec[];
  ctor: string;
  customBoxChain?: (ctx: NodeBuildContext, tailChain: string) => string;
  customStatements?: (ctx: NodeBuildContext, tailChain: string) => string;
  customBlock?: (ctx: NodeBuildContext, tailChain: string) => string;
  customBlockBoxVar?: boolean;
  slotEmit?: SlotEmitSpec;
  slotSurface?: 'self' | 'wrapper';
  props: PropertySpec[];
  events: EventSpec[];
  defaultEvent?: string;
  helpText?: string;
}

export interface PaletteItem {
  id: string;
  controlSpecId: string;
  titleZh: string;
  titleEn: string;
  icon: string;
  badge?: '文档' | '原语' | 'Base' | '补充' | '预设' | '模板' | '配方';
  origin: 'doc116' | 'primitive' | 'base' | 'subpkgExtra' | 'preset' | 'helper';
  functionalGroup?: string;
  docCategory?: 'Basic' | 'Forms' | 'Data Display' | 'Feedback' | 'Layout' | 'Navigation' | 'Overlays';
  catalogId?: string;
  presetProps?: Record<string, unknown>;
  templateNodes?: (deps: TemplateFactory) => NodeSpec[];
  keywords?: string[];
  inDefaultFunctionalView?: boolean;
}

export interface TemplateFactory {
  createNode(controlSpecId: string, overrides?: { props?: Record<string, unknown>; layout?: NodeLayout }): NodeSpec;
}
