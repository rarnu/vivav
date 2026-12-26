import type { FormDocument, NodeLayout, SenderMode, SlotLayout, WindowSpec } from '../core/types';
import type { ValueType } from '../core/registry/types';
import type { PreviewFrame } from '../core/preview/previewEngine';
import type { PaletteItem } from '../core/registry/types';

export const PALETTE_DRAG_MIME = 'application/x-vivav-palette-item';

export type PaletteViewMode = 'functional' | 'doc';

export interface PaletteItemView {
  id: string;
  controlSpecId: string;
  titleZh: string;
  titleEn: string;
  icon: string;
  badge?: PaletteItem['badge'];
  origin: PaletteItem['origin'];
  functionalGroup?: string;
  docCategory?: PaletteItem['docCategory'];
  catalogId?: string;
  presetProps?: Record<string, unknown>;
  keywords?: string[];
  isContainer: boolean;
}

export interface PropertyViewSpec {
  key: string;
  label: string;
  category: string;
  type: ValueType;
  default: unknown;
  description?: string;
  dependsOn?: { key: string; truthy?: boolean; equals?: unknown };
}

export interface EventViewSpec {
  id: string;
  label: string;
  description: string;
  bound: string;
  defaultMethodName: string;
}

export interface SelectedNodePayload {
  id: string;
  name: string;
  type: string;
  titleZh: string;
  isContainer: boolean;
  placement: string;
  parentId?: string;
  layout: NodeLayout;
  properties: PropertyViewSpec[];
  values: Record<string, unknown>;
  events: EventViewSpec[];
  slots: { id: string; label: string; layout: SlotLayout; childCount: number }[];
}

export interface InspectorStatePayload {
  docUri: string;
  formWindow: WindowSpec;
  nodes: SelectedNodePayload[];
  compatibleMethods: string[];
  nodeOptions: { id: string; label: string }[];
  senderMode: SenderMode;
}

export interface DesignerStateMessage {
  type: 'designerState';
  docUri: string;
  doc: FormDocument | null;
  parseErrors: string[];
  selectedIds: string[];
  autoSyncPreview: boolean;
}

export type DesignerToHostMessage =
  | { type: 'ready' }
  | { type: 'selectionChange'; selectedIds: string[] }
  | { type: 'insertPaletteItem'; paletteItemId: string; targetParentId?: string; targetSlotId?: string; index?: number; localPoint?: { left: number; top: number }; slotWidth?: number; slotHeight?: number }
  | { type: 'moveNodes'; ids: string[]; dx: number; dy: number; snap?: boolean }
  | { type: 'resizeNode'; nodeId: string; patch: { left?: number; top?: number; width?: number; height?: number; anchors?: Record<string, boolean> } }
  | { type: 'updateNodeLayoutFlow'; nodeIds: string[]; patch: Record<string, unknown> }
  | { type: 'reparentNodes'; ids: string[]; targetParentId: string; targetSlotId: string; index?: number; dropLocals?: Record<string, { left: number; top: number }>; slotWidth?: number; slotHeight?: number }
  | { type: 'updateProps'; nodeIds: string[]; patch: Record<string, unknown>; continuous?: boolean }
  | { type: 'updateWindow'; patch: Record<string, unknown>; continuous?: boolean }
  | { type: 'updateSlotLayout'; nodeId: string; slotId: string; patch: Record<string, unknown> }
  | { type: 'removeNodes'; ids: string[] }
  | { type: 'toggleLock'; ids: string[] }
  | { type: 'setDesignFlag'; patch: Record<string, unknown> }
  | { type: 'alignNodes'; ids: string[]; mode: 'left' | 'right' | 'hcenter' | 'top' | 'bottom' | 'vcenter'; rects: Record<string, { x: number; y: number; w: number; h: number }> }
  | { type: 'reorderZ'; ids: string[]; action: 'front' | 'back' }
  | { type: 'reorderDock'; ids: string[]; targetGroupIndex: number }
  | { type: 'copyNodes'; ids: string[] }
  | { type: 'pasteNodes' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'duplicateNodes'; ids: string[] }
  | { type: 'openOutput' }
  | { type: 'triggerEvent'; nodeId: string; eventId: string; action: 'activate' | 'clear'; methodName?: string }
  | { type: 'bindEventName'; nodeId: string; eventId: string; methodName: string }
  | { type: 'openFile'; kind: 'logic' | 'form' }
  | { type: 'runVivaDev' }
  | { type: 'regenerate' }
  | { type: 'previewInput'; action: string; args: Record<string, unknown> }
  | { type: 'previewResize'; width: number; height: number }
  | { type: 'previewTheme'; theme: 'light' | 'dark' }
  | { type: 'previewLayoutCheck' }
  | { type: 'showOverlayEditChanged'; show: boolean };

export type HostToDesignerMessage =
  | DesignerStateMessage
  | { type: 'previewFrame'; frame: PreviewFrame }
  | { type: 'previewStatus'; status: 'idle' | 'building' | 'ready' | 'error'; message?: string }
  | { type: 'paletteDrag'; paletteItemId: string | null }
  | { type: 'layoutCheckResult'; problems: NonNullable<PreviewFrame['layoutProblems']> }
  | { type: 'toast'; message: string };

export type InspectorToHostMessage =
  | { type: 'ready' }
  | { type: 'updateProps'; nodeIds: string[]; patch: Record<string, unknown>; continuous?: boolean }
  | { type: 'updateWindow'; patch: Record<string, unknown>; continuous?: boolean }
  | { type: 'resizeNode'; nodeId: string; patch: Record<string, unknown> }
  | { type: 'updateNodeLayoutFlow'; nodeIds: string[]; patch: Record<string, unknown> }
  | { type: 'updateSlotLayout'; nodeId: string; slotId: string; patch: Record<string, unknown> }
  | { type: 'triggerEvent'; nodeId: string; eventId: string; action: 'activate' | 'clear' }
  | { type: 'bindEventName'; nodeId: string; eventId: string; methodName: string }
  | { type: 'focusDesignerNode'; nodeId: string };

export type HostToInspectorMessage =
  | { type: 'inspectorState'; state: InspectorStatePayload };

export type PaletteToHostMessage =
  | { type: 'ready' }
  | { type: 'paletteDragStart'; paletteItemId: string }
  | { type: 'paletteDragEnd' }
  | { type: 'palettePlaceAt'; paletteItemId: string }
  | { type: 'setActiveDesignerHint'; active: boolean };

export type HostToPaletteMessage =
  | {
      type: 'paletteInit';
      functionalItems: PaletteItemView[];
      docItems: PaletteItemView[];
      groups: { id: string; title: string; titleEn: string }[];
      docCategories: { id: string; title: string }[];
      hasActiveForm: boolean;
    };
