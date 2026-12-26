import type { ControlSpec, PaletteItem, PropertySpec, SlotSpec } from './types';
import { CORE_SPECS, NON_PALETTE_SYMBOLS, SPEC_MAP, getControlSpec } from './specs';
import catalogJson from './generated/catalog116.json';
import inventoryJson from './generated/ui-inventory.json';
import type { FormDocument, NodeSpec } from '../types';
import { deepClone } from '../utils';
import { createRawNode, defaultPropsOf, makeAbsoluteLayout, makeFlowLayout, uniqueName } from './factory';
import { DEFAULT_META_FILE, registerMetaSpecs, type MetaFile } from './metaSpecs';

export interface CatalogEntry {
  id: string;
  title: string;
  titleZh: string;
  summaryZh: string;
  category: 'Basic' | 'Forms' | 'Data Display' | 'Feedback' | 'Layout' | 'Navigation' | 'Overlays';
  pageUsage: string;
  source: string;
  pageSource: string;
}

export const CATALOG_116 = catalogJson as CatalogEntry[];

export interface InventoryData {
  vivaCommit: string;
  boxFuncs: { name: string; signature: string; result: string }[];
  otherFuncs: { name: string; signature: string; result: string }[];
  subpackages: { package: string; importPath: string; catalogIds: string[]; hasVisual: boolean; entryPoints: { name: string; signature: string; result: string; recv?: string }[] }[];
  boxFuncCount: number;
  baseFuncNames: string[];
}
export const UI_INVENTORY = inventoryJson as InventoryData;

export const FUNCTIONAL_GROUPS: { id: string; title: string; titleEn: string }[] = [
  { id: 'layout', title: '布局与容器', titleEn: 'Containers' },
  { id: 'primitives', title: '基础元素与文本', titleEn: 'Primitives' },
  { id: 'buttons', title: '按钮与动作', titleEn: 'Buttons' },
  { id: 'forms', title: '表单与输入', titleEn: 'Forms & Input' },
  { id: 'base', title: '裸行为 Base', titleEn: 'Base Primitives' },
  { id: 'data', title: '数据展示', titleEn: 'Data Display' },
  { id: 'navigation', title: '导航与菜单', titleEn: 'Navigation' },
  { id: 'feedback', title: '反馈与状态', titleEn: 'Feedback' },
  { id: 'overlays', title: '浮层与弹出', titleEn: 'Overlays' },
  { id: 'advanced', title: '高级构建块', titleEn: 'Advanced' }
];

export const DOC_CATEGORIES: { id: NonNullable<PaletteItem['docCategory']>; title: string }[] = [
  { id: 'Basic', title: '基础 Basic' },
  { id: 'Forms', title: '表单 Forms' },
  { id: 'Data Display', title: '数据展示 Data Display' },
  { id: 'Feedback', title: '反馈 Feedback' },
  { id: 'Layout', title: '布局 Layout' },
  { id: 'Navigation', title: '导航 Navigation' },
  { id: 'Overlays', title: '浮层 Overlays' }
];

export { getControlSpec } from './specs';

let ACTIVE_META_IDS = new Set<string>();
export function allControlSpecs(): ControlSpec[] {
  return Array.from(SPEC_MAP.values()).filter((s) => !s.id.startsWith('viva.meta.') || ACTIVE_META_IDS.has(s.id));
}

export function findControlSpecByCatalogId(catalogId: string): ControlSpec | undefined {
  return CORE_SPECS.find((s) => s.catalogIds.includes(catalogId));
}

export function effectiveProps(spec: ControlSpec, nodeOrProps?: NodeSpec | Record<string, unknown>): Record<string, unknown> {
  const overrides = nodeOrProps
    ? ('props' in nodeOrProps && typeof (nodeOrProps as NodeSpec).type === 'string'
      ? (nodeOrProps as NodeSpec).props
      : nodeOrProps as Record<string, unknown>)
    : {};
  return { ...defaultPropsOf(spec), ...overrides };
}

export function getPropertySpec(spec: ControlSpec, key: string): PropertySpec | undefined {
  return spec.props.find((p) => p.key === key);
}

const docCatToFuncGroup: Record<string, string> = {
  Basic: 'primitives', Forms: 'forms', 'Data Display': 'data', Feedback: 'feedback',
  Layout: 'layout', Navigation: 'navigation', Overlays: 'overlays'
};

// Thin curated overrides for specific catalog entries (never per-field mappings).
export interface CatalogOverride {
  nativeSpecId?: string;
  presetProps?: Record<string, unknown>;
  badge?: PaletteItem['badge'];
}
export const CATALOG_OVERRIDES: Record<string, CatalogOverride> = {
  sheet: { nativeSpecId: 'viva.ui.Drawer', presetProps: { title: '侧边面板' } },
  'reorder-list': { nativeSpecId: 'viva.ui.List', presetProps: { enableReorder: true } },
  tooltip: { nativeSpecId: 'viva.ui.Button', presetProps: { label: '悬停查看提示', tooltip: '提示内容' } },
  dock: { nativeSpecId: 'viva.ui.Column', badge: '模板', presetProps: {} },
  graph: { nativeSpecId: 'viva.ui.Slot', badge: '模板', presetProps: {} },
  'tree-navigation': { nativeSpecId: 'viva.ui.Tree', badge: '模板', presetProps: {} }
};

function buildDoc116Items(): PaletteItem[] {
  return CATALOG_116.map((entry) => {
    const ov = CATALOG_OVERRIDES[entry.id];
    if (ov?.nativeSpecId && getControlSpec(ov.nativeSpecId)) {
      const spec = getControlSpec(ov.nativeSpecId)!;
      return {
        id: `doc116:${entry.id}`,
        controlSpecId: spec.id,
        titleZh: entry.titleZh,
        titleEn: entry.title,
        icon: spec.icon || 'box',
        badge: ov.badge || '文档',
        origin: 'doc116',
        functionalGroup: spec.functionalGroup,
        docCategory: entry.category,
        catalogId: entry.id,
        presetProps: ov.presetProps ? deepClone(ov.presetProps) : (entry.id === 'progress-ring' ? { circle: true } : undefined),
        keywords: [entry.id, entry.title.toLowerCase(), entry.titleZh, entry.id.replace(/-/g, '')]
      };
    }
    const nativeSpec = findControlSpecByCatalogId(entry.id);
    const metaSpec = META_SPEC_BY_CATALOG.get(entry.id);
    if (nativeSpec) {
      return {
        id: `doc116:${entry.id}`,
        controlSpecId: nativeSpec.id,
        titleZh: entry.titleZh,
        titleEn: nativeSpec.title,
        icon: nativeSpec.icon || 'box',
        badge: nativeSpec.functionalGroup === 'base' ? 'Base' : '文档',
        origin: 'doc116',
        functionalGroup: nativeSpec.functionalGroup,
        docCategory: entry.category,
        catalogId: entry.id,
        presetProps: entry.id === 'progress-ring' ? { circle: true } : entry.id === 'slider-marks' ? { marks: [{ Value: 0, Label: '0' }, { Value: 50, Label: '50' }, { Value: 100, Label: '100' }] } : undefined,
        keywords: [entry.id, entry.title.toLowerCase(), entry.titleZh, entry.id.replace(/-/g, '')]
      };
    }
    if (metaSpec) {
      return {
        id: `doc116:${entry.id}`,
        controlSpecId: metaSpec.id,
        titleZh: entry.titleZh,
        titleEn: entry.title,
        icon: 'box',
        badge: '文档',
        origin: 'doc116',
        functionalGroup: metaSpec.functionalGroup,
        docCategory: entry.category,
        catalogId: entry.id,
        presetProps: ov?.presetProps ? deepClone(ov.presetProps) : undefined,
        keywords: [entry.id, entry.title.toLowerCase(), entry.titleZh, entry.id.replace(/-/g, '')]
      };
    }
    // Explicit template scaffold for non-page recipes (no silent Card fallback).
    const fallbackSpec = getControlSpec('viva.ui.Column')!;
    return {
      id: `doc116:${entry.id}`,
      controlSpecId: fallbackSpec.id,
      titleZh: entry.titleZh,
      titleEn: entry.title,
      icon: 'box',
      badge: '模板',
      origin: 'doc116',
      functionalGroup: fallbackSpec.functionalGroup,
      docCategory: entry.category,
      catalogId: entry.id,
      presetProps: { __scaffoldReason: META_REASON_BY_CATALOG.get(entry.id) || entry.summaryZh },
      keywords: [entry.id, entry.title.toLowerCase(), entry.titleZh]
    };
  });
}

let META_SPEC_BY_CATALOG = new Map<string, ControlSpec>();
let META_REASON_BY_CATALOG = new Map<string, string>();

const nativeFunctionalItems: PaletteItem[] = CORE_SPECS.map((s) => {
  const origin = s.functionalGroup === 'base' ? 'base'
    : s.adapterKind === 'slotRecipe' ? 'primitive'
    : s.catalogIds.length === 0 ? (s.functionalGroup === 'advanced' ? 'primitive' : 'subpkgExtra')
    : 'primitive';
  return {
    id: `ctl:${s.id}`,
    controlSpecId: s.id,
    titleZh: s.titleZh,
    titleEn: s.id.startsWith('viva.card') ? 'ui/card.Card' : s.ctor.startsWith('ui/card') ? s.title : (s.ctor ? `ui.${s.title}` : s.title),
    icon: s.icon,
    badge: s.functionalGroup === 'base' ? 'Base' : origin === 'primitive' ? '原语' : origin === 'subpkgExtra' ? '补充' : '文档',
    origin,
    functionalGroup: s.functionalGroup,
    keywords: [s.title.toLowerCase(), s.titleZh, s.defaultBaseName.toLowerCase()]
  };
});

const PRESET_ITEMS: PaletteItem[] = [
  {
    id: 'preset:button-primary', controlSpecId: 'viva.ui.Button', titleZh: '主按钮', titleEn: 'Primary Button',
    icon: 'button', badge: '预设', origin: 'preset', functionalGroup: 'buttons', presetProps: { variant: 'primary', label: '主要操作' }
  },
  {
    id: 'preset:button-danger', controlSpecId: 'viva.ui.Button', titleZh: '危险按钮', titleEn: 'Danger Button',
    icon: 'button', badge: '预设', origin: 'preset', functionalGroup: 'buttons', presetProps: { variant: 'danger', label: '删除' }
  },
  {
    id: 'preset:button-link', controlSpecId: 'viva.ui.Button', titleZh: '链接按钮', titleEn: 'Link Button',
    icon: 'button', badge: '预设', origin: 'preset', functionalGroup: 'buttons', presetProps: { variant: 'link', label: '查看详情' }
  },
  {
    id: 'preset:progress-ring', controlSpecId: 'viva.ui.Progress', titleZh: '环形进度', titleEn: 'Progress Ring',
    icon: 'progress', badge: '预设', origin: 'preset', functionalGroup: 'feedback', presetProps: { circle: true, fraction: 0.65 }
  },
  {
    id: 'preset:scroll-column', controlSpecId: 'viva.ui.Scroll', titleZh: '纵向滚动面板', titleEn: 'Scroll Panel',
    icon: 'container', badge: '预设', origin: 'preset', functionalGroup: 'layout', presetProps: { scrollbars: true }
  }
];

export const DOC_PALETTE_ITEMS: PaletteItem[] = [];
export const FUNCTIONAL_PALETTE_ITEMS = [...nativeFunctionalItems, ...PRESET_ITEMS];
export const ALL_PALETTE_ITEMS: PaletteItem[] = [];
rebuildPaletteArrays(DEFAULT_META_FILE);

function rebuildPaletteArrays(meta: MetaFile): void {
  META_SPEC_BY_CATALOG = new Map();
  META_REASON_BY_CATALOG = new Map();
  for (const e of meta.entries) {
    if (e.reason) META_REASON_BY_CATALOG.set(e.catalogId, e.reason);
  }
  const registered = registerMetaSpecs(SPEC_MAP, meta);
  for (const [k, v] of registered) META_SPEC_BY_CATALOG.set(k, v);
  const docItems = buildDoc116Items();
  ACTIVE_META_IDS = new Set(docItems.filter((d) => d.controlSpecId.startsWith('viva.meta.')).map((d) => d.controlSpecId));
  for (const k of [...SPEC_MAP.keys()]) {
    if (k.startsWith('viva.meta.') && !ACTIVE_META_IDS.has(k)) SPEC_MAP.delete(k);
  }
  DOC_PALETTE_ITEMS.splice(0, DOC_PALETTE_ITEMS.length, ...docItems);
  const all = [...docItems, ...nativeFunctionalItems, ...PRESET_ITEMS];
  ALL_PALETTE_ITEMS.splice(0, ALL_PALETTE_ITEMS.length, ...all);
}

export function applyMetaFile(meta: MetaFile): number {
  rebuildPaletteArrays(meta);
  return META_SPEC_BY_CATALOG.size;
}

export function getPaletteItem(id: string): PaletteItem | undefined {
  return ALL_PALETTE_ITEMS.find((p) => p.id === id);
}

export function itemsForFunctionalView(groupId: string): PaletteItem[] {
  return FUNCTIONAL_PALETTE_ITEMS.filter((item) => {
    if (item.functionalGroup !== groupId) return false;
    return true;
  });
}

export function itemsForDocCategory(cat: PaletteItem['docCategory']): PaletteItem[] {
  return DOC_PALETTE_ITEMS.filter((item) => item.docCategory === cat);
}

export const NON_PALETTE_SYMBOLS_FULL: Record<string, string> = {
  ...NON_PALETTE_SYMBOLS
};

// Non-Box page declaration symbols not implemented as native node adapters yet, with explicit reasons.
export const NON_PALETTE_OTHER_FUNCS: Record<string, string> = {
  Popover: '需要引用外部锚点 Box；其入口通过模板组合插入（M2 提供完整锚点闭包适配）',
  Menu: '需要锚点 Box 与 MenuItems 回调结构，通过模板卡片组合插入',
  MenuAt: '坐标菜单变体，通过模板组合插入',
  ContextMenu: '需绑定目标控件 Box，通过模板组合插入',
  ContextMenuAt: '坐标右键菜单变体，通过模板组合插入',
  AlertDialog: '确认弹窗参数组合由模板展开为 Modal + 按钮布局，后续提供原生 Spec 适配',
  Toasts: '需要搭配 ui.Toaster 业务调用方式，作为模板挂载项提供'
};
