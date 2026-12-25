import type { ControlSpec } from './types';
import { EVT, p } from './commonProps';
import { goNumber } from '../utils';

const uiImport = { path: 'github.com/vivaui/viva/ui' };
const gfxImport = { path: 'github.com/vivaui/viva/gfx' };

function hashScope(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (Math.abs(h) % 1000000) + 2;
}

export const EXTRA_SPECS: ControlSpec[] = [
  {
    id: 'viva.ui.ScrollAt', catalogIds: [], title: 'ScrollAt', titleZh: '带初始偏移的滚动容器', defaultBaseName: 'Scroll',
    adapterKind: 'node', functionalGroup: 'layout', icon: 'container', defaultSize: { width: 280, height: 180 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true,
    slotEmit: { kind: 'children' }, slotSurface: 'self',
    slots: [{ id: 'content', label: '内容', defaultLayout: { mode: 'flow', direction: 'column', gap: 8 } }],
    ctor: 'ui.ScrollAt({p.initialOffset})',
    props: [
      { key: 'initialOffset', label: '初始滚动偏移', category: '布局', type: { kind: 'number', min: 0 }, default: 40, target: 'ctor' },
      p.pad(), { key: 'scrollbars', label: '显示滚动条', category: '布局', type: { kind: 'bool' }, default: false, emitTemplate: '.Scrollbars()', order: 50 },
      p.background(), p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.Textf', catalogIds: [], title: 'Textf', titleZh: '格式化文本 (Textf)', defaultBaseName: 'FormatText',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'text', defaultSize: { width: 200, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Textf({p.format}, {args.args})',
    props: [
      { key: 'format', label: '格式字符串 (format)', category: '文本', type: { kind: 'string' }, default: '计数: %s', target: 'ctor' },
      { key: 'args', label: '参数列表 (字符串)', category: '文本', type: { kind: 'stringList' }, default: ['42'], target: 'ctor' },
      p.fontSize(14), p.color(), p.bold(), p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.ColorPicker', catalogIds: ['color-picker'], title: 'ColorPicker', titleZh: '颜色选择器', defaultBaseName: 'ColorPicker',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'color', defaultSize: { width: 200, height: 36 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.ColorPicker(&m.{stateField}, &m.{colorField}, {p.label})',
    stateFields: [
      { nameExpr: (n) => stateFieldName(n), type: 'ui.ColorPickerState' },
      { nameExpr: (n) => colorFieldName(n), type: 'ui.Color', initExpr: (n) => `m.${colorFieldName(n)} = ${pColorGo(n.props.initialColor)}` }
    ],
    props: [
      { key: 'stateField', label: '状态字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'colorField', label: '颜色字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'label', label: '标签', category: '文本', type: { kind: 'string' }, default: '主题色', target: 'ctor' },
      { key: 'initialColor', label: '初始颜色', category: '数据绑定', type: { kind: 'color' }, default: '#508cf0', target: 'state' },
      p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.ColorSwatch', catalogIds: ['color-swatch'], title: 'ColorSwatch', titleZh: '颜色块', defaultBaseName: 'ColorSwatch',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'color', defaultSize: { width: 36, height: 36 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.ColorSwatch({p.color}, {p.selected}, {p.label})',
    props: [
      { key: 'color', label: '色块颜色', category: '外观', type: { kind: 'color' }, default: '#1e90ff', target: 'ctor' },
      { key: 'selected', label: '选中态', category: '外观', type: { kind: 'bool' }, default: true, target: 'ctor' },
      { key: 'label', label: '辅助标签', category: '文本', type: { kind: 'string' }, default: '蓝色', target: 'ctor' },
      p.visible()
    ],
    events: [EVT.click]
  },
  {
    id: 'viva.ui.Control', catalogIds: [], title: 'Control', titleZh: '自定义交互控件 (Control)', defaultBaseName: 'CustomControl',
    adapterKind: 'node', functionalGroup: 'advanced', icon: 'control', defaultSize: { width: 160, height: 60 },
    defaultFlowLayout: { mode: 'flow', width: 160, height: 60 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Control({p.label}, &m.{stateField})',
    stateFields: [{ nameExpr: (n) => stateFieldName(n), type: 'ui.Handlers' }],
    props: [
      { key: 'stateField', label: 'Handlers 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'label', label: '可访问标签', category: '文本', type: { kind: 'string' }, default: '自定义控件', target: 'ctor' },
      p.background(), p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.Dialog', catalogIds: ['dialog'], title: 'Dialog', titleZh: '对话框容器 (Dialog)', defaultBaseName: 'Dialog',
    adapterKind: 'node', functionalGroup: 'overlays', icon: 'modal', defaultSize: { width: 448, height: 240 },
    placement: 'formOverlay', previewFidelity: 'full', imports: [uiImport], isContainer: true, slotSurface: 'wrapper',
    slots: [
      { id: 'body', label: '正文 Body', defaultLayout: { mode: 'flow', direction: 'column', gap: 12 } },
      { id: 'footer', label: '按钮 Footer', optional: true, defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } }
    ],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const titleExpr = ctx.goProp('title');
      const w = Number(ctx.prop('width') ?? 448) || 448;
      const hasFooter = ctx.hasSlotChildren('footer');
      let expr = `ui.Dialog(ui.DialogSpec{Title: ${titleExpr}, Width: ${goNumber(w)}})`;
      expr += `.Body(func() {\n${ctx.renderSlotStatements('body')}\n})`;
      if (hasFooter) expr += `.Footer(func() {\n${ctx.renderSlotStatements('footer')}\n})`;
      return expr + tail;
    },
    props: [
      { key: 'title', label: '标题', category: '文本', type: { kind: 'string' }, default: '对话框', target: 'ctor' },
      { key: 'width', label: '宽度', category: '位置与尺寸', type: { kind: 'number', min: 0 }, default: 448, target: 'ctor' }
    ],
    events: [{ id: 'dismiss', label: 'OnDismiss', defaultSuffix: 'Dismiss', trigger: { kind: 'boxChain', expr: 'b.Dismissed()' }, description: '对话框关闭时触发' }]
  },
  {
    id: 'viva.ui.List', catalogIds: ['list'], title: 'List', titleZh: '列表 (List)', defaultBaseName: 'List',
    adapterKind: 'node', functionalGroup: 'data', icon: 'list', defaultSize: { width: 260, height: 200 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const count = Math.max(0, Number(ctx.prop('itemCount') ?? 5));
      const text = goStringSafe(String(ctx.prop('rowText') ?? '列表项'));
      const labelFn = `func(row ui.ListRow) {\nrow.Element.Children(func() {\nui.Text(${text})\n})\n}`;
      return `ui.List(&m.${stateName(ctx.node)}, ${count}, ${labelFn})${tail}`;
    },
    props: [
      { key: 'stateField', label: 'ListState 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'itemCount', label: '列表项数量', category: '数据绑定', type: { kind: 'number', min: 0 }, default: 5, target: 'ctor' },
      { key: 'rowText', label: '行文本', category: '文本', type: { kind: 'string' }, default: '列表项', target: 'ctor' },
      p.visible()
    ],
    stateFields: [{ nameExpr: (n) => stateFieldName(n), type: 'ui.ListState' }],
    events: []
  },
  {
    id: 'viva.ui.Table', catalogIds: ['table'], title: 'Table', titleZh: '表格 (Table)', defaultBaseName: 'Table',
    adapterKind: 'node', functionalGroup: 'data', icon: 'table', defaultSize: { width: 360, height: 200 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport, gfxImport],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const scope = hashScope(ctx.node.id);
      const sf = stateName(ctx.node);
      return `ui.Table(&m.${sf}, ui.TableSpec{\nRows: gfx.Scope(${scope}),\nSource: &m.${sf}Rows,\nColumns: []ui.TableColumn{{Title: "名称", Width: 140}, {Title: "状态"}, {Title: "数量", Width: 64}},\nStriped: ${ctx.prop('striped') ? 'true' : 'false'},\n})${tail}`;
    },
    props: [
      { key: 'stateField', label: 'TableState 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'striped', label: '斑马纹行', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      p.visible()
    ],
    stateFields: [
      { nameExpr: (n) => stateFieldName(n), type: 'ui.TableState' },
      { nameExpr: (n) => `${stateFieldName(n)}Rows`, type: 'ui.TableRows', initExpr: (n) => `m.${stateFieldName(n)}Rows = ui.TableRows{{"示例项目 A", "已完成", "12"}, {"示例项目 B", "进行中", "5"}}` }
    ],
    events: []
  },
  {
    id: 'viva.ui.Tree', catalogIds: ['tree'], title: 'Tree', titleZh: '树形控件 (Tree)', defaultBaseName: 'Tree',
    adapterKind: 'node', functionalGroup: 'data', icon: 'tree', defaultSize: { width: 240, height: 200 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const n = Math.max(0, Number(ctx.prop('itemCount') ?? 6));
      const label = goStringSafe(String(ctx.prop('itemLabel') ?? '树节点'));
      return `ui.Tree(&m.${stateName(ctx.node)}, ${n}, func(i int) string {\nreturn ${label}\n}, func(i int) {\nui.Text(${label})\n})${tail}`;
    },
    props: [
      { key: 'stateField', label: 'TreeState 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'itemCount', label: '可见节点数量', category: '数据绑定', type: { kind: 'number', min: 0 }, default: 6, target: 'ctor' },
      { key: 'itemLabel', label: '节点文本', category: '文本', type: { kind: 'string' }, default: '树节点', target: 'ctor' },
      p.visible()
    ],
    stateFields: [{
      nameExpr: (n) => stateFieldName(n), type: 'ui.TreeState',
      initExpr: (n) => `m.${stateFieldName(n)}.Node = func(i int) ui.TreeNode { return ui.TreeNode{Depth: 0} }`
    }],
    events: []
  }
];

function stateFieldName(n: { props: Record<string, unknown>; name: string }): string {
  const v = typeof n.props.stateField === 'string' ? n.props.stateField.trim() : '';
  return v || n.name;
}
function stateName(n: { props: Record<string, unknown>; name: string }): string {
  return stateFieldName(n);
}
function colorFieldName(n: { props: Record<string, unknown>; name: string }): string {
  const v = typeof n.props.colorField === 'string' ? n.props.colorField.trim() : '';
  return v || `${n.name}Color`;
}
function pColorGo(hex: unknown): string {
  const s = typeof hex === 'string' ? hex.replace('#', '') : '508cf0';
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `ui.RGB(${r}, ${g}, ${b})`;
}
function goStringSafe(s: string): string {
  let out = '"';
  for (const ch of s) {
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else out += ch;
  }
  return out + '"';
}
