import type { ControlSpec, FieldSpec, PropertySpec } from './types';
import { EVT, enumProp, p } from './commonProps';
import type { NodeSpec } from '../types';
import { goString, goNumber } from '../utils';
import { EXTRA_SPECS } from './extraCoreSpecs';

const uiImport = { path: 'github.com/vivaui/viva/ui' };
const gfxImport = { path: 'github.com/vivaui/viva/gfx' };
const cardImport = { path: 'github.com/vivaui/viva/ui/card' };

import { ICON_EXPRS } from './goValue';
export { ICON_EXPRS };

export function resolveHandleFieldName(n: NodeSpec): string {
  const explicit = typeof n.props.handleField === 'string' ? n.props.handleField.trim() : '';
  return explicit || n.name;
}

export function controlStubBodyPrefix(n: NodeSpec): string {
  const spec = SPEC_MAP.get(n.type);
  if (!spec) return '';
  if (n.type === 'viva.ui.TextField' || n.type === 'viva.ui.TextArea') {
    const field = resolveHandleFieldName(n);
    const alias = n.name === 'sender' ? `${n.name}Control` : n.name;
    return `${alias} := m.${field}\n_ = ${alias}`;
  }
  if (spec.programmaticHandle || spec.metaHandle) {
    const field = resolveHandleFieldName(n);
    const alias = n.name === 'sender' ? `${n.name}Handle` : n.name;
    return `${alias} := m.${field}\n_ = ${alias}`;
  }
  const hasBind = spec.props.some((p) => p.key === 'bindField');
  if (hasBind) {
    const field = bindFieldName(n);
    return `// 控件绑定值字段：m.${field}（直接修改 m.${field} 即可更新此控件）`;
  }
  if (spec.props.some((p) => p.key === 'stateField')) {
    const field = resolveStateFieldName(n);
    return `// 控件状态字段：m.${field}（修改其导出字段值即可更新此控件）`;
  }
  return '';
}

export function resolveStateFieldName(n: NodeSpec): string {
  const explicit = typeof n.props.stateField === 'string' ? n.props.stateField.trim() : '';
  if (explicit) return explicit;
  if (n.type === 'viva.ui.FormField') return `${n.name}FieldState`;
  return n.name;
}

function stateFieldName(n: NodeSpec, defaultSuffix = ''): string {
  const explicit = typeof n.props.stateField === 'string' ? n.props.stateField.trim() : '';
  if (explicit) return explicit;
  if (defaultSuffix && n.type === 'viva.ui.FormField') return `${n.name}${defaultSuffix}`;
  return resolveStateFieldName(n);
}

export function openFieldName(n: NodeSpec): string {
  const explicit = typeof n.props.openField === 'string' ? n.props.openField.trim() : '';
  return explicit || `${n.name}Open`;
}

export function bindFieldName(n: NodeSpec): string {
  const explicit = typeof n.props.bindField === 'string' ? n.props.bindField.trim() : '';
  return explicit || n.name;
}

function stateFieldOpt(): PropertySpec {
  return { key: 'stateField', label: '状态字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' };
}

function textControlFieldSpec(): FieldSpec {
  return {
    nameExpr: (n) => resolveHandleFieldName(n),
    type: '*ui.Field',
    initExpr: (n) => {
      const hf = resolveHandleFieldName(n);
      const lines = [`m.${hf} = &ui.Field{}`];
      const initText = typeof n.props.initialValue === 'string' ? n.props.initialValue : '';
      if (initText) lines.push(`m.${hf}.SetText(${goString(initText)})`);
      lines.push(`m.${hf}.Disabled = ${n.props.disabled ? 'true' : 'false'}`);
      lines.push(`m.${hf}.ReadOnly = ${n.props.readOnly ? 'true' : 'false'}`);
      if (n.props.password) lines.push(`m.${hf}.Secure = true`);
      return lines.join('\n');
    }
  };
}

function strValueInitField(): FieldSpec {
  return {
    nameExpr: (n) => bindFieldName(n),
    type: 'string',
    initExpr: (n) => {
      const v = n.props.initialValue;
      return typeof v === 'string' && v.length ? `m.${bindFieldName(n)} = ${goString(v)}` : undefined;
    }
  };
}

function boolValueInitField(): FieldSpec {
  return {
    nameExpr: (n) => bindFieldName(n),
    type: 'bool',
    initExpr: (n) => n.props.initialValue ? `m.${bindFieldName(n)} = true` : undefined
  };
}

function stringOnlyValueField(): FieldSpec {
  return { nameExpr: (n) => bindFieldName(n), type: 'string' };
}

function stringChoicesInitField(): FieldSpec {
  return {
    nameExpr: (n) => bindFieldName(n),
    type: 'string',
    initExpr: (n) => {
      if (typeof n.props.initialValue === 'string' && n.props.initialValue) {
        return `m.${bindFieldName(n)} = ${goString(n.props.initialValue)}`;
      }
      const choices = Array.isArray(n.props.choices) ? n.props.choices : [];
      if (typeof choices[0] === 'string' && choices[0]) {
        return `m.${bindFieldName(n)} = ${goString(choices[0])}`;
      }
      return undefined;
    }
  };
}

function nativeContainer(
  fn: string, titleZh: string, baseName: string, defaultSize: { width: number; height: number },
  props: PropertySpec[], slotsMode: 'flow' | 'absolute', direction: 'column' | 'row', opts: Partial<ControlSpec> = {}
): ControlSpec {
  return {
    id: `viva.ui.${fn}`, catalogIds: [], title: fn, titleZh, defaultBaseName: baseName,
    adapterKind: 'node', functionalGroup: 'layout', icon: 'container', defaultSize,
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true,
    programmaticHandle: true,
    slotEmit: { kind: 'children' }, slotSurface: 'self',
    slots: [{ id: 'content', label: '内容', defaultLayout: { mode: slotsMode, direction, gap: direction === 'column' || direction === 'row' ? 8 : 0 } }],
    ctor: `ui.${fn}()`, props, events: [],
    ...opts
  };
}

export const CORE_SPECS: ControlSpec[] = [
  // ---- Layout containers ----
  nativeContainer('Column', '纵向布局', 'Column', { width: 280, height: 180 },
    [p.pad(), p.gap(8), p.items(), p.justify(), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.visible()], 'flow', 'column',
    { catalogIds: ['item'] }),
  nativeContainer('Row', '横向布局', 'Row', { width: 280, height: 64 },
    [p.pad(), p.gap(8), p.items(), p.justify(), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.visible()], 'flow', 'row'),
  nativeContainer('Stack', '层叠布局', 'Stack', { width: 280, height: 180 },
    [p.pad(), p.items(), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.visible()], 'absolute', 'column'),
  nativeContainer('Flow', '流式换行布局', 'Flow', { width: 280, height: 120 },
    [p.pad(), p.gap(8), p.items(), p.justify(), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.visible()], 'flow', 'row'),
  nativeContainer('Grid', '网格布局', 'Grid', { width: 300, height: 200 },
    [
      { key: 'minCell', label: '最小单元格宽 (minCell)', category: '布局', type: { kind: 'number', min: 20 }, default: 120, target: 'ctor' },
      p.pad(), p.gap(8), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.visible()
    ], 'flow', 'row', { ctor: 'ui.Grid({p.minCell})' }),
  nativeContainer('Container', '响应式断点容器', 'Container', { width: 300, height: 180 },
    [p.pad(), p.gap(8), p.items(), p.justify(), p.background(), p.visible()], 'flow', 'column'),
  nativeContainer('Scroll', '滚动容器', 'Scroll', { width: 280, height: 180 },
    [
      p.pad(),
      { key: 'scrollbars', label: '显示滚动条 (Scrollbars)', category: '布局', type: { kind: 'bool' }, default: false, emitTemplate: '.Scrollbars()', order: 50 },
      p.background(), p.visible()
    ], 'flow', 'column', { catalogIds: ['scroll-area'] }),
  {
    ...nativeContainer('Overlay', '浮动覆盖层容器', 'Overlay', { width: 280, height: 160 },
      [p.pad(), p.gap(8), p.items(), p.background(), p.radius(), p.visible()], 'flow', 'column',
      { placement: 'formOverlay', slots: [{ id: 'content', label: '覆盖层内容', defaultLayout: { mode: 'flow', direction: 'column', gap: 8 } }] }),
    ctor: 'ui.Overlay(ui.OverlaySpec{Band: ui.LayerPaneChrome})'
  },
  {
    id: 'viva.ui.Spacer', catalogIds: [], title: 'Spacer', titleZh: '弹性占位', defaultBaseName: 'Spacer',
    adapterKind: 'node', functionalGroup: 'layout', icon: 'spacer', defaultSize: { width: 40, height: 20 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Spacer()',
    props: [p.visible()], events: []
  },
  {
    id: 'viva.ui.Splitter', catalogIds: ['resizable'], title: 'Splitter', titleZh: '分隔器', defaultBaseName: 'Splitter',
    adapterKind: 'node', functionalGroup: 'layout', icon: 'splitter', defaultSize: { width: 200, height: 12 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Splitter(&m.{stateField})',
    stateFields: [{ nameExpr: (n) => stateFieldName(n), type: 'ui.SplitterState' }],
    props: [stateFieldOpt(), p.visible()], events: []
  },
  {
    id: 'viva.ui.TextSelectionArea', catalogIds: [], title: 'TextSelectionArea', titleZh: '可选文本容器', defaultBaseName: 'SelectableText',
    adapterKind: 'node', functionalGroup: 'layout', icon: 'container', defaultSize: { width: 280, height: 120 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true,
    slotEmit: { kind: 'children' }, slotSurface: 'self',
    slots: [{ id: 'content', label: '文本内容', defaultLayout: { mode: 'flow', direction: 'column', gap: 6 } }],
    ctor: 'ui.TextSelectionArea(&m.{stateField})',
    stateFields: [{ nameExpr: (n) => stateFieldName(n), type: 'ui.TextSelectionState' }],
    props: [stateFieldOpt(), p.pad(), p.visible()], events: []
  },
  {
    id: 'viva.card.Card', catalogIds: ['card'], title: 'Card', titleZh: '卡片容器', defaultBaseName: 'Card',
    adapterKind: 'node', functionalGroup: 'layout', icon: 'card', defaultSize: { width: 320, height: 200 },
    placement: 'child', previewFidelity: 'full', imports: [cardImport], isContainer: true,
    slotSurface: 'wrapper',
    slots: [
      { id: 'headerExtra', label: '头部右侧 Extra', optional: true, defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } },
      { id: 'content', label: '卡片内容 body', defaultLayout: { mode: 'flow', direction: 'column', gap: 8 } },
      { id: 'footer', label: '卡片底部 footer', optional: true, defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } }
    ],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const specParts: string[] = [];
      const title = String(ctx.prop('title') ?? '');
      const desc = String(ctx.prop('description') ?? '');
      if (title) specParts.push(`Title: ${ctx.goProp('title')}`);
      if (desc) specParts.push(`Description: ${goString(desc)}`);
      if (ctx.prop('small')) specParts.push('Size: card.Small');
      if (ctx.prop('flat')) specParts.push('Flat: true');
      if (ctx.prop('headerBorder')) specParts.push('HeaderBorder: true');
      if (ctx.prop('footerBorder')) specParts.push('FooterBorder: true');
      const extraClosure = ctx.nullableClosureForSlot('headerExtra');
      if (extraClosure !== 'nil') specParts.push(`Extra: ${extraClosure}`);
      const footerClosure = ctx.prop('hasFooter') || ctx.hasSlotChildren('footer')
        ? ctx.nullableClosureForSlot('footer') : 'nil';
      if (footerClosure !== 'nil') specParts.push(`Footer: ${footerClosure}`);
      const bodyClosure = ctx.closureForSlot('content');
      return `card.View(card.Spec{${specParts.join(', ')}}, ${bodyClosure})${tail}`;
    },
    props: [
      { key: 'title', label: '卡片标题', category: '文本', type: { kind: 'string' }, default: '卡片标题', target: 'ctor' },
      { key: 'description', label: '卡片描述', category: '文本', type: { kind: 'string' }, default: '', target: 'ctor' },
      { key: 'small', label: '紧凑内边距 (Small)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'flat', label: '无阴影 (Flat)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'headerBorder', label: '头部下方分割线', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'footerBorder', label: '底部上方分割线', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'hasFooter', label: '显示底部区域 (Footer)', category: '布局', type: { kind: 'bool' }, default: false, target: 'ctor' },
      p.visible()
    ],
    events: []
  },

  // ---- Primitives & text ----
  {
    id: 'viva.ui.Text', catalogIds: ['typography'], title: 'Text', titleZh: '文本', defaultBaseName: 'Label',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'text', defaultSize: { width: 160, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Text({p.text})',
    customBoxChain: (ctx, tail) => {
      const txt = (ctx.prop('bindRowData') && ctx.rowDataExpr) ? ctx.rowDataExpr : ctx.goProp('text');
      return `ui.Text(${txt})${tail}`;
    },
    props: [
      p.text('文本'),
      { key: 'bindRowData', label: '绑定 List 行数据文本', category: '数据绑定', type: { kind: 'bool' }, default: false, target: 'ctor' },
      p.fontSize(14), p.color(), p.bold(), p.italic(), p.textAlign(), p.visible()
    ],
    events: [EVT.click], defaultEvent: 'click'
  },
  {
    id: 'viva.ui.Wrap', catalogIds: [], title: 'Wrap', titleZh: '自动换行文本', defaultBaseName: 'WrapText',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'text', defaultSize: { width: 240, height: 48 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Wrap({p.text})',
    props: [p.text('自动换行文本，内容较长时会按宽度折行。'), p.fontSize(14), p.color(), p.bold(), p.italic(), p.visible()],
    events: []
  },
  {
    id: 'viva.ui.Paragraph', catalogIds: [], title: 'Paragraph', titleZh: '段落文本', defaultBaseName: 'Paragraph',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'text', defaultSize: { width: 260, height: 56 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Paragraph({p.text}, {p.maxLines})',
    props: [
      p.text('段落文本，支持多行换行显示。'), p.fontSize(14), p.color(),
      { key: 'maxLines', label: '最大行数 (0 为不限)', category: '文本', type: { kind: 'number', min: 0, max: 100 }, default: 0, target: 'ctor' },
      p.bold(), p.italic(), p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.Label', catalogIds: ['label'], title: 'Label', titleZh: '字段标签', defaultBaseName: 'Label',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'label', defaultSize: { width: 120, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Label({p.label})',
    props: [p.label('字段标签'), p.fontSize(14), p.color(), p.bold(), p.textAlign(), p.visible()],
    events: [EVT.click]
  },
  {
    id: 'viva.ui.Icon', catalogIds: [], title: 'Icon', titleZh: '图标', defaultBaseName: 'Icon',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'icon', defaultSize: { width: 24, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport, gfxImport],
    ctor: 'ui.Icon({p.iconExpr})',
    props: [
      {
        key: 'iconExpr', label: '内置图标', category: '外观',
        type: { kind: 'enum', options: Object.entries(ICON_EXPRS).map(([value, goExpr]) => ({ value, label: value, goExpr })) },
        default: 'menu', target: 'ctor'
      },
      p.iconColor(), p.visible()
    ],
    events: [EVT.click]
  },
  {
    id: 'viva.ui.Image', catalogIds: [], title: 'Image', titleZh: '位图图像', defaultBaseName: 'Image',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'image', defaultSize: { width: 160, height: 100 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport, gfxImport],
    ctor: 'ui.Image({p.bitmapExpr})',
    props: [
      {
        key: 'bitmapExpr', label: '位图表达式', category: '高级',
        type: { kind: 'goExpr' }, default: 'vivavPlaceholderBitmap()', target: 'ctor'
      },
      p.visible()
    ],
    events: [EVT.click]
  },
  {
    id: 'viva.ui.Badge', catalogIds: ['badge'], title: 'Badge', titleZh: '徽章', defaultBaseName: 'Badge',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'badge', defaultSize: { width: 64, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Badge({p.label})',
    props: [p.label('徽章'), p.visible()], events: []
  },
  {
    id: 'viva.ui.Kbd', catalogIds: ['kbd'], title: 'Kbd', titleZh: '键帽', defaultBaseName: 'Kbd',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'kbd', defaultSize: { width: 64, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Kbd({args.keys})',
    props: [{ key: 'keys', label: '按键序列', category: '文本', type: { kind: 'stringList' }, default: ['⌘', 'K'], target: 'ctor' }],
    events: []
  },
  {
    id: 'viva.ui.Divider', catalogIds: ['separator'], title: 'Divider', titleZh: '分隔线', defaultBaseName: 'Divider',
    adapterKind: 'node', functionalGroup: 'primitives', icon: 'divider', defaultSize: { width: 200, height: 12 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Divider()',
    props: [p.visible()], events: []
  },

  // ---- Buttons ----
  {
    id: 'viva.ui.Button', catalogIds: ['button'], title: 'Button', titleZh: '按钮', defaultBaseName: 'Button',
    adapterKind: 'node', functionalGroup: 'buttons', icon: 'button', defaultSize: { width: 96, height: 32 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Button({p.label})',
    props: [p.label('按钮'), p.variant(), p.buttonSize(), p.fontSize(14), p.loading(), p.disabled(), p.visible(), p.tooltip()],
    events: [EVT.click, EVT.doubleClick], defaultEvent: 'click'
  },
  {
    id: 'viva.ui.SplitButton', catalogIds: ['split-button'], title: 'SplitButton', titleZh: '分离按钮', defaultBaseName: 'SplitButton',
    adapterKind: 'node', functionalGroup: 'buttons', icon: 'button', defaultSize: { width: 140, height: 34 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.SplitButton(ui.SplitButtonSpec{Label: {p.label}})',
    props: [p.label('执行'), p.variant(), p.disabled(), p.visible()], events: []
  },
  {
    id: 'viva.ui.ActionButton', catalogIds: [], title: 'ActionButton', titleZh: '动作按钮', defaultBaseName: 'ActionButton',
    adapterKind: 'node', functionalGroup: 'buttons', icon: 'button', defaultSize: { width: 110, height: 34 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.ActionButton({m.stateField})',
    stateFields: [{
      nameExpr: (n) => stateFieldName(n, 'Action'),
      type: 'ui.Action',
      initExpr: (n) => `m.${stateFieldName(n, 'Action')} = ui.Action{Label: ${goString(String(n.props.label ?? '执行'))}, Run: func() {}}`
    }],
    props: [{ key: 'stateField', label: 'Action 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' }, { key: 'label', label: '初始文字', category: '文本', type: { kind: 'string' }, default: '执行', target: 'state' }, p.visible()],
    events: [], helpText: 'Action 结构存于 model 字段（Run 仅构造一次）；可在代码中将 m.<ActionField>.Run 指向具体处理方法。'
  },

  // ---- Form & input ----
  {
    id: 'viva.ui.TextField', catalogIds: ['input'], title: 'TextField', titleZh: '输入框', defaultBaseName: 'Edit',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'input', defaultSize: { width: 220, height: 34 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.TextField({m.handleField}, {p.label}, {p.placeholder})',
    customBoxChain: (ctx, tail) => {
      const hf = `m.${resolveHandleFieldName(ctx.node)}`;
      const opts: string[] = [];
      const maxLen = Number(ctx.prop('maxLength') ?? 0);
      if (maxLen > 0) opts.push(`ui.MaxLength(${Math.round(maxLen)})`);
      if (ctx.prop('selectAllOnFocus')) opts.push('ui.SelectAllOnFocus()');
      if (ctx.prop('showCount')) opts.push('ui.ShowCount()');
      const optStr = opts.length ? ', ' + opts.join(', ') : '';
      return `ui.TextField(${hf}, ${ctx.goProp('label')}, ${ctx.goProp('placeholder')}${optStr})${tail}`;
    },
    stateFields: [textControlFieldSpec()],
    props: [
      { ...p.handleField(), label: '控件变量名 (*ui.Field)' },
      p.initialStr(''), p.label(''), p.placeholder('请输入'), p.fontSize(14), p.mono(), p.textAlign(),
      { key: 'maxLength', label: '最大字符数 (MaxLength)', category: '行为', type: { kind: 'number', min: 0, max: 100000 }, default: 0, target: 'ctor' },
      { key: 'selectAllOnFocus', label: '聚焦时全选 (SelectAllOnFocus)', category: '行为', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'showCount', label: '显示字数统计 (ShowCount)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { ...p.disabled(), target: 'state' }, { ...p.readOnly(), target: 'state' },
      { key: 'password', label: '密码掩码 (Secure)', category: '数据绑定', type: { kind: 'bool' }, default: false, target: 'state' },
      p.visible(), p.tooltip()
    ],
    events: [
      { ...EVT.change, textExpr: 'm.{handleField}.Text()' },
      { ...EVT.submit, textExpr: 'm.{handleField}.Text()' }
    ], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.TextArea', catalogIds: ['textarea'], title: 'TextArea', titleZh: '多行文本框', defaultBaseName: 'TextArea',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'textarea', defaultSize: { width: 260, height: 96 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.TextArea({m.handleField}, {p.label}, {p.placeholder})',
    customBoxChain: (ctx, tail) => {
      const hf = `m.${resolveHandleFieldName(ctx.node)}`;
      const opts: string[] = [];
      const maxLen = Number(ctx.prop('maxLength') ?? 0);
      if (maxLen > 0) opts.push(`ui.MaxLength(${Math.round(maxLen)})`);
      if (ctx.prop('showCount')) opts.push('ui.ShowCount()');
      const optStr = opts.length ? ', ' + opts.join(', ') : '';
      return `ui.TextArea(${hf}, ${ctx.goProp('label')}, ${ctx.goProp('placeholder')}${optStr})${tail}`;
    },
    stateFields: [textControlFieldSpec()],
    props: [
      { ...p.handleField(), label: '控件变量名 (*ui.Field)' },
      p.initialStr(''), p.label(''), p.placeholder('请输入多行内容'), p.fontSize(14), p.mono(),
      { key: 'maxLength', label: '最大字符数 (MaxLength)', category: '行为', type: { kind: 'number', min: 0, max: 100000 }, default: 0, target: 'ctor' },
      { key: 'showCount', label: '显示字数统计 (ShowCount)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { ...p.disabled(), target: 'state' }, { ...p.readOnly(), target: 'state' },
      p.visible()
    ],
    events: [{ ...EVT.change, textExpr: 'm.{handleField}.Text()' }], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Checkbox', catalogIds: ['checkbox'], title: 'Checkbox', titleZh: '复选框', defaultBaseName: 'CheckBox',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'checkbox', defaultSize: { width: 120, height: 26 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Checkbox({&m.bindField}, {p.label})', stateFields: [boolValueInitField()],
    props: [p.bindField(''), p.label('勾选我'), p.initialBool(false), p.disabled(), p.visible(), p.tooltip()],
    events: [EVT.change, EVT.click], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Switch', catalogIds: ['switch'], title: 'Switch', titleZh: '开关', defaultBaseName: 'Switch',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'switch', defaultSize: { width: 120, height: 28 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Switch({&m.bindField}, {p.label})', stateFields: [boolValueInitField()],
    props: [p.bindField(''), p.label('启用'), p.initialBool(true), p.disabled(), p.visible()],
    events: [EVT.change, EVT.click], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Toggle', catalogIds: ['toggle'], title: 'Toggle', titleZh: '切换按钮', defaultBaseName: 'Toggle',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'toggle', defaultSize: { width: 96, height: 32 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Toggle({&m.bindField}, {p.label})', stateFields: [boolValueInitField()],
    props: [p.bindField(''), p.label('切换'), p.initialBool(false), p.variant(), p.disabled(), p.visible()],
    events: [EVT.change, EVT.click], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Select', catalogIds: ['select', 'select-groups', 'native-select', 'single-select'], title: 'Select', titleZh: '下拉选择框', defaultBaseName: 'Select',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'select', defaultSize: { width: 200, height: 34 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Select({&m.bindField}, {p.choices}, vivavStringLabel)', stateFields: [stringChoicesInitField()],
    props: [p.bindField(''), p.choices(), p.initialStr(''), p.disabled(), p.visible()],
    events: [
      EVT.change,
      { id: 'picked', label: 'OnPick', defaultSuffix: 'Pick', trigger: { kind: 'boxChain', expr: 'b.Picked()' }, unpack: { names: ['idx'], okName: 'ok' }, indexExpr: 'idx', description: '用户点选下拉选项时触发，Sender.Index 为选项下标' }
    ], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Combobox', catalogIds: ['combobox'], title: 'Combobox', titleZh: '组合框', defaultBaseName: 'Combobox',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'select', defaultSize: { width: 200, height: 34 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Combobox({&m.bindField}, {p.choices}, vivavStringLabel, {p.label})', stateFields: [stringChoicesInitField()],
    props: [p.bindField(''), p.choices(), p.initialStr(''), p.label('选择或输入'), p.disabled(), p.visible()],
    events: [
      EVT.change,
      { id: 'created', label: 'OnCreate', defaultSuffix: 'Create', trigger: { kind: 'boxChain', expr: 'b.Created()' }, unpack: { names: ['v'], okName: 'ok' }, textExpr: 'v', description: '用户输入并创建新选项时触发，Sender.Text 为新选项文本' }
    ], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Choice', catalogIds: ['choice', 'segmented-control'], title: 'Choice', titleZh: '选项组', defaultBaseName: 'Choice',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'select', defaultSize: { width: 240, height: 36 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Choice({&m.bindField}, {p.choices}, vivavStringLabel)', stateFields: [stringChoicesInitField()],
    props: [p.bindField(''), p.choices(), p.initialStr(''), p.disabled(), p.visible()],
    events: [EVT.change], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Radio', catalogIds: [], title: 'Radio', titleZh: '单选项', defaultBaseName: 'Radio',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'radio', defaultSize: { width: 120, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Radio({&m.bindField}, {p.option}, {p.label})', stateFields: [stringChoicesInitField()],
    props: [
      p.bindField(''),
      { key: 'option', label: '选项值 (Option)', category: '数据绑定', type: { kind: 'string' }, default: 'A', target: 'ctor' },
      { key: 'initialValue', label: '初始选中值', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      p.label('选项 A'), p.disabled(), p.visible()
    ],
    events: [EVT.change], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.RadioGroup', catalogIds: ['radio-group'], title: 'RadioGroup', titleZh: '单选分组容器', defaultBaseName: 'RadioGroup',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'radio', defaultSize: { width: 200, height: 96 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true,
    slotEmit: { kind: 'children' }, slotSurface: 'self',
    slots: [{ id: 'content', label: '单选项', defaultLayout: { mode: 'flow', direction: 'column', gap: 12 } }],
    ctor: 'ui.RadioGroup()', props: [p.visible()], events: []
  },
  {
    id: 'viva.ui.FormField', catalogIds: ['form', 'field'], title: 'FormField', titleZh: '表单字段容器', defaultBaseName: 'FormField',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'form', defaultSize: { width: 280, height: 64 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true,
    slotEmit: { kind: 'children' }, slotSurface: 'self',
    slots: [{ id: 'content', label: '字段控件', defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } }],
    ctor: 'ui.FormField(&m.{stateField}, {p.label})',
    stateFields: [{ nameExpr: (n) => stateFieldName(n, 'FieldState'), type: 'ui.FormFieldState' }],
    props: [stateFieldOpt(), p.label('字段'), p.visible()], events: []
  },
  {
    id: 'viva.ui.Slider', catalogIds: ['slider', 'slider-marks'], title: 'Slider', titleZh: '滑块', defaultBaseName: 'Slider',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'slider', defaultSize: { width: 200, height: 32 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Slider({&m.stateField})',
    stateFields: [{
      nameExpr: (n) => stateFieldName(n),
      type: 'ui.SliderState',
      initExpr: (n) => `m.${stateFieldName(n)}.Value = ${num(n.props.initialValue, 50)}`
    }],
    props: [
      stateFieldOpt(),
      { key: 'min', label: '最小值 (Min)', category: '数据绑定', type: { kind: 'number' }, default: 0, emitTemplate: '', target: 'ctor' },
      { key: 'max', label: '最大值 (Max)', category: '数据绑定', type: { kind: 'number' }, default: 100, target: 'ctor' },
      { key: 'step', label: '步长 (Step)', category: '数据绑定', type: { kind: 'number' }, default: 1, target: 'ctor' },
      { key: 'marks', label: '刻度标记 (Marks)', category: '外观', type: { kind: 'objectList', itemFields: [
        { key: 'Value', label: '刻度值', category: '项字段', type: { kind: 'number' }, default: 0 },
        { key: 'Label', label: '刻度文字', category: '项字段', type: { kind: 'string' }, default: '' }
      ] }, goTypeStr: '[]ui.SliderMark', default: [], target: 'ctor' },
      { key: 'initialValue', label: '初始值', category: '数据绑定', type: { kind: 'number' }, default: 50, target: 'state' },
      p.disabled(), p.visible()
    ],
    events: [EVT.change], defaultEvent: 'change',
    customBoxChain: (ctx, tail) => {
      const min = num(ctx.prop('min'), 0), max = num(ctx.prop('max'), 100), step = num(ctx.prop('step'), 1);
      const marksArr = Array.isArray(ctx.prop('marks')) ? (ctx.prop('marks') as Record<string, unknown>[]) : [];
      const marksChain = marksArr.length ? '.Marks([]ui.SliderMark{' + marksArr.map((m) => `{Value: ${goNumber(Number(m.Value ?? 0))}, Label: ${goString(String(m.Label ?? ''))}}`).join(', ') + '})' : '';
      return `${expandCtor('ui.Slider({&m.stateField})', ctx)}${tail}.Range(${min}, ${max}).Step(${step})${marksChain}`;
    }
  },
  {
    id: 'viva.ui.RangeSlider', catalogIds: [], title: 'RangeSlider', titleZh: '范围滑块', defaultBaseName: 'RangeSlider',
    adapterKind: 'node', functionalGroup: 'forms', icon: 'slider', defaultSize: { width: 200, height: 36 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.RangeSlider({m.stateField})',
    stateFields: [{
      nameExpr: (n) => stateFieldName(n, 'RangeState'),
      type: '*ui.RangeSliderState',
      initExpr: (n) => `m.${stateFieldName(n, 'RangeState')} = ui.NewRangeSliderState(${num(n.props.low, 20)}, ${num(n.props.high, 80)})`
    }],
    props: [
      stateFieldOpt(),
      { key: 'low', label: '初始低值', category: '数据绑定', type: { kind: 'number' }, default: 20, target: 'state' },
      { key: 'high', label: '初始高值', category: '数据绑定', type: { kind: 'number' }, default: 80, target: 'state' },
      p.visible()
    ],
    events: []
  },

  // ---- Base (10 exact exported) ----
  ...buildBaseSpecs(),

  // ---- Data & feedback ----
  {
    id: 'viva.ui.Progress', catalogIds: ['progress', 'progress-ring'], title: 'Progress', titleZh: '进度条', defaultBaseName: 'Progress',
    adapterKind: 'node', functionalGroup: 'feedback', icon: 'progress', defaultSize: { width: 200, height: 10 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Progress({p.fraction})',
    props: [
      { key: 'fraction', label: '进度 (0-1)', category: '数据绑定', type: { kind: 'number', min: 0, max: 1, step: 0.05 }, default: 0.4, target: 'ctor' },
      { key: 'circle', label: '环形进度 (Circle)', category: '外观', type: { kind: 'bool' }, default: false, emitTemplate: '.Circle()', order: 12 },
      p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.Spinner', catalogIds: ['spinner'], title: 'Spinner', titleZh: '加载指示器', defaultBaseName: 'Spinner',
    adapterKind: 'node', functionalGroup: 'feedback', icon: 'spinner', defaultSize: { width: 24, height: 24 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Spinner()',
    props: [p.visible()], events: []
  },
  {
    id: 'viva.ui.Bubble', catalogIds: ['bubble'], title: 'Bubble', titleZh: '消息气泡', defaultBaseName: 'Bubble',
    adapterKind: 'node', functionalGroup: 'data', icon: 'bubble', defaultSize: { width: 180, height: 36 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Bubble({p.text}, {p.variant})',
    props: [
      p.text('收到，马上处理'),
      { key: 'variant', label: '气泡样式', category: '外观', type: { kind: 'enum', options: [{ value: 'primary', label: '主色', goExpr: 'ui.BubblePrimary' }, { value: 'muted', label: '柔和', goExpr: 'ui.BubbleMuted' }] }, default: 'muted', target: 'ctor' },
      p.visible()
    ],
    events: []
  },
  {
    id: 'viva.ui.Accordion', catalogIds: ['accordion'], title: 'Accordion', titleZh: '折叠组', defaultBaseName: 'Accordion',
    adapterKind: 'node', functionalGroup: 'data', icon: 'accordion', defaultSize: { width: 300, height: 160 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true, slotSurface: 'wrapper',
    choiceDrivenSlots: { choicesProp: 'accordionItems', itemKeyField: '_key', slotPrefix: 'item' },
    slots: [{ id: 'item:init', label: '折叠面板 1', dynamicGroup: 'accordionItem', defaultLayout: { mode: 'flow', direction: 'column', gap: 8 } }],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const items = Array.isArray(ctx.prop('accordionItems')) ? (ctx.prop('accordionItems') as Record<string, unknown>[]) : [];
      const itemExprs = items.map((it, i) => {
        const key = typeof it._key === 'string' ? it._key : String(i);
        const slotId = `item:${key}`;
        const content = ctx.renderSlotStatements(slotId);
        const contentArg = ctx.hasSlotChildren(slotId) ? `func() {\n${content}\n}` : 'nil';
        const parts = [`Title: ${goString(String(it.title ?? it.label ?? `折叠面板 ${i + 1}`))}`];
        if (it.extra && String(it.extra).trim()) parts.push(`Extra: ${goString(String(it.extra))}`);
        if (it.disabled) parts.push('Disabled: true');
        parts.push(`Content: ${contentArg}`);
        return `ui.AccordionItem{${parts.join(', ')}}`;
      });
      const base = `ui.Accordion(m.${stateFieldName(ctx.node)}, []ui.AccordionItem{${itemExprs.join(', ')}})`;
      return `${base}${tail}`;
    },
    props: [
      stateFieldOpt(),
      { key: 'accordionItems', label: '折叠面板项 (Items)', category: '集合与数据', type: { kind: 'objectList', itemFields: [
        { key: 'title', label: '标题', category: '项字段', type: { kind: 'string' }, default: '折叠面板' },
        { key: 'extra', label: '右侧附加文字', category: '项字段', type: { kind: 'string' }, default: '' },
        { key: 'disabled', label: '禁用', category: '项字段', type: { kind: 'bool' }, default: false },
        { key: 'open', label: '初始展开', category: '项字段', type: { kind: 'bool' }, default: false }
      ] }, default: [{ title: '折叠面板 1', extra: '', disabled: false, open: false }], target: 'state' },
      { key: 'multiple', label: '允许多个同时展开 (Multiple)', category: '行为', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'borderless', label: '无边框 (Borderless)', category: '外观', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'iconRight', label: '箭头在右侧 (IconRight)', category: '外观', type: { kind: 'bool' }, default: false, target: 'state' },
      p.visible()
    ],
    stateFields: [{
      nameExpr: (n) => stateFieldName(n, 'AccordionState'),
      type: '*ui.AccordionState',
      initExpr: (n) => {
        const items = Array.isArray(n.props.accordionItems) ? (n.props.accordionItems as Record<string, unknown>[]) : [];
        const sf = stateFieldName(n, 'AccordionState');
        const lines: string[] = [`m.${sf} = ui.NewAccordionState(${Math.max(items.length, 1)})`];
        items.forEach((it, i) => {
          if (it && typeof it === 'object' && it.open) lines.push(`m.${sf}.Open[${i}] = true`);
        });
        if (n.props.multiple) lines.push(`m.${sf}.Multiple = true`);
        if (n.props.borderless) lines.push(`m.${sf}.Borderless = true`);
        if (n.props.iconRight) lines.push(`m.${sf}.IconRight = true`);
        return lines.join('\n');
      }
    }],
    events: []
  },
  {
    id: 'viva.ui.Collapsible', catalogIds: ['collapsible'], title: 'Collapsible', titleZh: '折叠面板', defaultBaseName: 'Collapsible',
    adapterKind: 'node', functionalGroup: 'data', icon: 'collapsible', defaultSize: { width: 280, height: 100 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true, slotSurface: 'wrapper',
    slots: [{ id: 'content', label: '折叠内容', defaultLayout: { mode: 'flow', direction: 'column', gap: 8 } }],
    ctor: '',
    customBoxChain: (ctx, tail) => `${expandCtor('ui.Collapsible(&m.{stateField}, {p.title}, ' + ctx.nullableClosureForSlot('content') + ')', ctx)}${tail}`,
    props: [
      stateFieldOpt(),
      { key: 'title', label: '折叠标题', category: '文本', type: { kind: 'string' }, default: '展开查看详情', target: 'ctor' }
    ],
    stateFields: [{ nameExpr: (n) => stateFieldName(n), type: 'ui.CollapsibleState' }],
    events: []
  },

  // ---- Navigation ----
  {
    id: 'viva.ui.Tabs', catalogIds: ['tabs'], title: 'Tabs', titleZh: '标签页', defaultBaseName: 'Tabs',
    adapterKind: 'node', functionalGroup: 'navigation', icon: 'tabs', defaultSize: { width: 360, height: 200 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], isContainer: true, slotSurface: 'wrapper',
    choiceDrivenSlots: { choicesProp: 'choices' },
    slots: [{ id: 'tab:0', label: '标签 1', dynamicGroup: 'tab', defaultLayout: { mode: 'absolute' } }],
    ctor: '',
    customStatements: (ctx, tail) => {
      const choices = Array.isArray(ctx.prop('choices')) ? (ctx.prop('choices') as string[]) : [];
      const stripExpr = `${expandCtor('ui.Tabs(&m.{bindField}, {p.choices}, vivavStringLabel)', ctx)}${ctx.prop('iconOnly') ? '.TabIconOnly()' : ''}${tail}`;
      const lines: string[] = [];
      lines.push(`b := ${stripExpr}`);
      lines.push(ctx.eventBlock('b'));
      lines.push('ui.Column().FillWidth().Children(func() {');
      lines.push(`switch m.${bindFieldName(ctx.node)} {`);
      choices.forEach((choice, i) => {
        const body = ctx.renderSlotStatements(`tab:${i}`);
        lines.push(`case ${goString(choice)}:`);
        lines.push(body.trim() ? body : '// 空标签页');
      });
      lines.push('}\n})');
      return lines.join('\n');
    },
    stateFields: [stringChoicesInitField()],
    props: [
      p.bindField(''), { key: 'choices', label: '标签标题列表', category: '数据绑定', type: { kind: 'stringList' }, default: ['标签 1', '标签 2'], target: 'ctor' },
      { key: 'iconOnly', label: '纯图标标签 (TabIconOnly)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      p.initialStr(''), p.visible()
    ],
    events: [
      EVT.change,
      { id: 'tabClick', label: 'OnTabClick', defaultSuffix: 'TabClick', trigger: { kind: 'boxChain', expr: 'b.TabClicked()' }, unpack: { names: ['idx'], okName: 'ok' }, indexExpr: 'idx', description: '点击标签页标题时触发（即使点已选中标签也触发），Sender.Index 为标签下标' }
    ], defaultEvent: 'change'
  },
  {
    id: 'viva.ui.Pagination', catalogIds: ['pagination'], title: 'Pagination', titleZh: '分页条', defaultBaseName: 'Pagination',
    adapterKind: 'node', functionalGroup: 'navigation', icon: 'pagination', defaultSize: { width: 280, height: 36 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: 'ui.Pagination([]ui.PaginationItem{})',
    props: [p.visible()], events: [],
    helpText: '分页数据项可在代码中通过表达式扩展，或改用 ui/pagination 状态分页预设。'
  },

  // ---- Overlay ----
  {
    id: 'viva.ui.Modal', catalogIds: [], title: 'Modal', titleZh: '模态弹窗', defaultBaseName: 'Modal',
    adapterKind: 'node', functionalGroup: 'overlays', icon: 'modal', defaultSize: { width: 440, height: 240 },
    placement: 'formOverlay', previewFidelity: 'full', imports: [uiImport], isContainer: true, slotSurface: 'wrapper',
    slots: [
      { id: 'body', label: '正文 body', defaultLayout: { mode: 'flow', direction: 'column', gap: 12 } },
      { id: 'footer', label: '底部按钮 footer', defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } }
    ],
    ctor: '',
    props: [
      { key: 'openField', label: '开关字段名 (OpenField)', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'title', label: '弹窗标题', category: '文本', type: { kind: 'string' }, default: '提示标题', target: 'ctor' },
      { key: 'initialOpen', label: '初始打开 (InitialOpen)', category: '数据绑定', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'width', label: '弹窗宽度 (0 自适应)', category: '位置与尺寸', type: { kind: 'number', min: 0 }, default: 440, target: 'ctor' },
      { key: 'height', label: '弹窗高度 (0 自适应)', category: '位置与尺寸', type: { kind: 'number', min: 0 }, default: 0, target: 'ctor' }
    ],
    stateFields: [{
      nameExpr: (n) => openFieldName(n), type: 'bool',
      initExpr: (n) => n.props.initialOpen ? `m.${openFieldName(n)} = true` : undefined
    }],
    events: []
  },
  {
    id: 'viva.ui.Drawer', catalogIds: ['drawer'], title: 'Drawer', titleZh: '侧边抽屉', defaultBaseName: 'Drawer',
    adapterKind: 'node', functionalGroup: 'overlays', icon: 'drawer', defaultSize: { width: 360, height: 400 },
    placement: 'formOverlay', previewFidelity: 'full', imports: [uiImport], isContainer: true, slotSurface: 'wrapper',
    slots: [
      { id: 'body', label: '正文 body', defaultLayout: { mode: 'flow', direction: 'column', gap: 12 } },
      { id: 'footer', label: '底部按钮 footer', defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } }
    ],
    ctor: '',
    props: [
      { key: 'openField', label: '开关字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'title', label: '抽屉标题', category: '文本', type: { kind: 'string' }, default: '详情', target: 'ctor' },
      { key: 'initialOpen', label: '初始打开', category: '数据绑定', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'side', label: '滑出方向 (Side)', category: '外观', type: { kind: 'enum', options: [
        { value: 'right', label: '右侧 (Right)', goExpr: 'ui.DrawerRight' },
        { value: 'left', label: '左侧 (Left)', goExpr: 'ui.DrawerLeft' },
        { value: 'top', label: '顶部 (Top)', goExpr: 'ui.DrawerTop' },
        { value: 'bottom', label: '底部 (Bottom)', goExpr: 'ui.DrawerBottom' }
      ] }, default: 'right', target: 'ctor' },
      { key: 'size', label: '抽屉宽度/高度 (Size, 0 默认)', category: '位置与尺寸', type: { kind: 'number', min: 0 }, default: 0, target: 'ctor' },
      { key: 'noClose', label: '隐藏关闭按钮 (NoClose)', category: '行为', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'nonModal', label: '非模态 (NonModal)', category: '行为', type: { kind: 'bool' }, default: false, target: 'ctor' }
    ],
    stateFields: [{
      nameExpr: (n) => openFieldName(n), type: 'bool',
      initExpr: (n) => n.props.initialOpen ? `m.${openFieldName(n)} = true` : undefined
    }],
    events: []
  },

  // ---- Advanced ----
  {
    id: 'viva.ui.Slot', catalogIds: [], title: 'Slot', titleZh: '预留绘制槽 (Slot)', defaultBaseName: 'CanvasSlot',
    adapterKind: 'slotRecipe', functionalGroup: 'advanced', icon: 'slot', defaultSize: { width: 200, height: 120 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor: 'ui.Slot()',
    props: [p.background(), p.visible()], events: []
  }
];


const HANDLE_LABEL_PROPS: Record<string, string> = { "viva.card.Card": "title","viva.ui.Text": "text","viva.ui.Wrap": "text","viva.ui.Paragraph": "text","viva.ui.Label": "label","viva.ui.Badge": "label","viva.ui.Button": "label","viva.ui.SplitButton": "label","viva.ui.Bubble": "text" };
for (const s of CORE_SPECS) {
  if (s.placement === 'formOverlay') continue;
  const lp = HANDLE_LABEL_PROPS[s.id];
  const extraIds = new Set(['viva.ui.Icon', 'viva.ui.Image', 'viva.ui.Kbd', 'viva.ui.Divider', 'viva.ui.Progress', 'viva.ui.Spinner', 'viva.ui.Spacer']);
  if (lp !== undefined || extraIds.has(s.id) || s.programmaticHandle) {
    s.programmaticHandle = true;
    if (lp !== undefined) s.handleLabelProp = lp;
    if (!s.props.some((pr) => pr.key === 'handleField')) s.props.unshift(p.handleField());
  }
}

CORE_SPECS.push(...EXTRA_SPECS);
for (const s of EXTRA_SPECS) {
  if (s.id === "viva.ui.ScrollAt" && !s.props.some((pr) => pr.key === "handleField")) { s.programmaticHandle = true; s.props.unshift(p.handleField()); }
  if (s.id === "viva.ui.Textf") { s.programmaticHandle = true; s.handleLabelProp = 'format'; s.props.unshift(p.handleField()); }
  if (s.id === "viva.ui.Dialog") { s.programmaticHandle = true; s.handleLabelProp = 'title'; s.props.unshift(p.handleField()); }
}
export const SPEC_MAP = new Map<string, ControlSpec>(CORE_SPECS.map((s) => [s.id, s]));

export function getControlSpec(id: string): ControlSpec | undefined {
  return SPEC_MAP.get(id);
}

export const NON_PALETTE_SYMBOLS: Record<string, string> = {
  CustomLayout: '需要用户提供 Go Layout 接口实现（结构体方法），不作为开箱拖拽项',
  FocusBind: '需要把已构造的 Box 句柄包进参数，属于代码组合细节而非独立节点',
  Memo: '性能优化包裹器，适合作为容器属性开关而非手工拖拽节点',
  MemoOn: '条件缓存包裹器，需绑定 comparable 条件表达式，不作为独立拖拽控件'
};

function num(v: unknown, def: number): string {
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : String(def);
}

function expandCtor(template: string, ctx: NodeBuildContextLike): string {
  return template
    .replace(/\{p\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => ctx.goProp(k))
    .replace(/\{args\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => {
      const v = ctx.goProp(k);
      return v.replace(/^\[\]string\{/, '').replace(/\}$/, '');
    })
    .replace(/\{&m\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => `&m.${fieldFromKey(ctx, k)}`)
    .replace(/\{m\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => `m.${fieldFromKey(ctx, k)}`)
    .replace(/\{([A-Za-z][A-Za-z0-9]*Field)\}/g, (_m, k: string) => fieldFromKey(ctx, k));
}

interface NodeBuildContextLike {
  node: NodeSpec;
  goProp(k: string): string;
}

function fieldFromKey(ctx: NodeBuildContextLike, propKey: string): string {
  if (propKey === 'handleField') return resolveHandleFieldName(ctx.node);
  if (propKey === 'bindField') return bindFieldName(ctx.node);
  if (propKey === 'stateField') return stateFieldName(ctx.node);
  const v = ctx.node.props[propKey];
  return typeof v === 'string' && v.trim() ? v.trim() : propKey;
}

function buildBaseSpecs(): ControlSpec[] {
  const base = (id: string, zh: string, ctor: string, props: PropertySpec[], fields: FieldSpec[], extra: Partial<ControlSpec> = {}): ControlSpec => ({
    id: `viva.ui.${id}`, catalogIds: [], title: id, titleZh: `${zh} (Base)`, defaultBaseName: id,
    adapterKind: 'node', functionalGroup: 'base', icon: 'base', defaultSize: { width: 140, height: 32 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport], ctor, props, stateFields: fields,
    events: [EVT.change], defaultEvent: 'change', ...extra
  });
  return [
    base('ButtonBase', '裸按钮', 'ui.ButtonBase({p.label})', [
      p.label('裸按钮'), p.fontSize(14), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.disabled(), p.visible()
    ], [], { events: [EVT.click], defaultEvent: 'click' }),
    base('CheckboxBase', '裸复选框', 'ui.CheckboxBase({&m.bindField}, {p.label})', [
      p.bindField(''), p.label('复选'), p.initialBool(false), p.visible()
    ], [boolValueInitField()]),
    base('SwitchBase', '裸开关', 'ui.SwitchBase({&m.bindField}, {p.label})', [
      p.bindField(''), p.label('开关'), p.initialBool(true), p.visible()
    ], [boolValueInitField()]),
    base('ToggleBase', '裸切换', 'ui.ToggleBase({&m.bindField}, {p.label})', [
      p.bindField(''), p.label('切换'), p.initialBool(false), p.background(), p.visible()
    ], [boolValueInitField()]),
    base('DisclosureBase', '裸展开', 'ui.DisclosureBase({&m.bindField}, {p.label})', [
      p.bindField(''), p.label('展开'), p.initialBool(false), p.visible()
    ], [boolValueInitField()]),
    {
      ...base('SliderBase', '裸滑块', 'ui.SliderBase({&m.stateField})', [
        stateFieldOpt(), p.disabled(), p.visible()
      ], [{ nameExpr: (n) => stateFieldName(n), type: 'ui.SliderState' }]),
      defaultSize: { width: 180, height: 32 }
    },
    base('SelectBase', '裸选择', 'ui.SelectBase({&m.bindField}, {p.choices}, vivavStringLabel)', [
      p.bindField(''), p.choices(), p.background(), p.borderWidth(), p.borderColor(), p.disabled(), p.visible()
    ], [stringChoicesInitField()], { defaultSize: { width: 180, height: 34 } }),
    base('TextFieldBase', '裸输入框', 'ui.TextFieldBase({&m.bindField}, {p.label}, {p.placeholder})', [
      p.bindField(''), p.initialStr(''), p.label(''), p.placeholder('输入…'), p.fontSize(14), p.background(), p.radius(), p.borderWidth(), p.borderColor(), p.disabled(), p.visible()
    ], [strValueInitField()], { defaultSize: { width: 200, height: 32 } }),
    {
      ...base('TabBase', '裸标签项', 'ui.TabBase({&m.bindField}, {p.option}, {p.label})', [
        p.bindField(''), { key: 'option', label: '标签值', category: '数据绑定', type: { kind: 'string' }, default: 'tab1', target: 'ctor' }, p.label('标签 1'), p.background(), p.visible()
      ], [stringChoicesInitField()]),
      defaultSize: { width: 84, height: 30 }
    },
    {
      ...base('RadioBase', '裸单选', 'ui.RadioBase({&m.bindField}, {p.option}, {p.label})', [
        p.bindField(''), { key: 'option', label: '选项值', category: '数据绑定', type: { kind: 'string' }, default: 'r1', target: 'ctor' }, p.label('单选'), p.visible()
      ], [stringChoicesInitField()]),
      defaultSize: { width: 100, height: 24 }
    }
  ];
}

import { registerMetaSpecs } from './metaSpecs';
registerMetaSpecs(SPEC_MAP);

export function registerControlSpec(spec: ControlSpec): void {
  SPEC_MAP.set(spec.id, spec);
}

export function resolveFieldTokens(tpl: string, node: NodeSpec): string {
  return tpl
    .replace(/\{handleField\}/g, resolveHandleFieldName(node))
    .replace(/\{stateField\}/g, resolveStateFieldName(node))
    .replace(/\{bindField\}/g, bindFieldName(node))
    .replace(/\{openField\}/g, openFieldName(node));
}
