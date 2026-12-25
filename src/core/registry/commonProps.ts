import type { PropertySpec, ValueType } from './types';

const str = (): ValueType => ({ kind: 'string' });
const num = (min?: number, max?: number, step?: number): ValueType => ({ kind: 'number', min, max, step });
const bool = (): ValueType => ({ kind: 'bool' });
const color = (): ValueType => ({ kind: 'color' });
const strList = (): ValueType => ({ kind: 'stringList' });

export function enumProp(
  key: string,
  label: string,
  category: string,
  def: string,
  options: [string, string, string][],
  emitTemplate: string | ((value: unknown, props: Record<string, unknown>) => string),
  order = 43
): PropertySpec {
  return {
    key, label, category, default: def,
    type: { kind: 'enum', options: options.map(([value, l, goExpr]) => ({ value, label: l, goExpr })) },
    emitTemplate, order
  };
}

export const p = {
  text: (def = '文本'): PropertySpec => ({
    key: 'text', label: '文本', category: '文本', type: str(), default: def, target: 'ctor'
  }),
  label: (def = '标签'): PropertySpec => ({
    key: 'label', label: '标题/标签', category: '文本', type: str(), default: def, target: 'ctor'
  }),
  placeholder: (def = ''): PropertySpec => ({
    key: 'placeholder', label: '占位提示', category: '文本', type: str(), default: def, target: 'ctor'
  }),
  handleField: (): PropertySpec => ({
    key: 'handleField', label: '句柄字段名 (HandleField)', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state'
  }),
  bindField: (def: string): PropertySpec => ({
    key: 'bindField', label: '绑定字段名 (BindField)', category: '数据绑定', type: str(), default: def, target: 'state'
  }),
  initialStr: (def = ''): PropertySpec => ({
    key: 'initialValue', label: '初始值', category: '数据绑定', type: str(), default: def, target: 'state'
  }),
  initialBool: (def = false): PropertySpec => ({
    key: 'initialValue', label: '初始勾选/开启', category: '数据绑定', type: bool(), default: def, target: 'state'
  }),
  choices: (def: string[] = ['选项 A', '选项 B', '选项 C']): PropertySpec => ({
    key: 'choices', label: '选项列表 (Choices)', category: '数据绑定', type: strList(), default: def, target: 'ctor'
  }),
  fontSize: (def = 14): PropertySpec => ({
    key: 'fontSize', label: '字号', category: '外观', type: num(6, 96), default: def,
    emitTemplate: '.FontSize({value})', order: 20
  }),
  color: (): PropertySpec => ({
    key: 'color', label: '文字/前景色', category: '外观', type: color(), default: '#1f2328',
    emitTemplate: '.Color({value})', order: 21
  }),
  iconColor: (): PropertySpec => ({
    key: 'color', label: '图标颜色', category: '外观', type: color(), default: '#1f2328',
    emitTemplate: '.Color({value})', order: 21
  }),
  background: (): PropertySpec => ({
    key: 'background', label: '背景色 (Background)', category: '外观', type: color(), default: '#ffffff',
    emitTemplate: '.Background({value})', order: 30
  }),
  bold: (): PropertySpec => ({
    key: 'bold', label: '粗体', category: '外观', type: bool(), default: false,
    emitTemplate: '.Bold()', order: 22
  }),
  italic: (): PropertySpec => ({
    key: 'italic', label: '斜体（仅文本）', category: '外观', type: bool(), default: false,
    emitTemplate: '.Italic()', order: 23
  }),
  mono: (): PropertySpec => ({
    key: 'mono', label: '等宽字体', category: '外观', type: bool(), default: false,
    emitTemplate: '.Mono()', order: 24
  }),
  textAlign: (): PropertySpec => ({
    key: 'textAlign', label: '文字对齐', category: '文本',
    type: { kind: 'enum', options: [{ value: 'left', label: '左对齐' }, { value: 'center', label: '居中' }, { value: 'right', label: '右对齐' }] },
    default: 'left',
    emitTemplate: (v) => v === 'center' ? '.TextCenter()' : v === 'right' ? '.TextEnd()' : '', order: 25
  }),
  radius: (def = 6): PropertySpec => ({
    key: 'radius', label: '圆角', category: '外观', type: num(0, 100), default: def,
    emitTemplate: '.Radius({value})', order: 31
  }),
  borderWidth: (): PropertySpec => ({
    key: 'borderWidth', label: '边框宽度', category: '外观', type: num(0, 20), default: 0,
    emitTemplate: '.Border({value}, {p.borderColor})', emitIf: (props) => Number(props.borderWidth ?? 0) > 0, order: 32
  }),
  borderColor: (): PropertySpec => ({
    key: 'borderColor', label: '边框颜色', category: '外观', type: color(), default: '#d0d7de', target: 'ctor', order: 33
  }),
  pad: (def = 0): PropertySpec => ({
    key: 'pad', label: '内边距 (Pad)', category: '布局', type: num(0, 200), default: def,
    emitTemplate: '.Pad({value})', order: 40
  }),
  gap: (def = 8): PropertySpec => ({
    key: 'gap', label: '子项间距 (Gap)', category: '布局', type: num(0, 100), default: def,
    emitTemplate: '.Gap({value})', order: 41
  }),
  items: (): PropertySpec => enumProp('items', '交叉轴对齐 (Items)', '布局', 'start', [
    ['start', 'Start', 'ui.Start'],
    ['center', 'Center', 'ui.Center'],
    ['end', 'End', 'ui.End'],
    ['stretch', 'Stretch', 'ui.Stretch']
  ], '.Items({value})', 42),
  justify: (): PropertySpec => enumProp('justify', '主轴对齐 (Justify)', '布局', 'start', [
    ['start', 'Start', 'ui.Start'],
    ['center', 'Center', 'ui.Center'],
    ['end', 'End', 'ui.End'],
    ['between', 'Between 两端分布', 'ui.Between']
  ], '.Justify({value})', 43),
  disabled: (def = false): PropertySpec => ({
    key: 'disabled', label: '禁用 (Disabled)', category: '行为', type: bool(), default: def,
    emitTemplate: '.Disabled({value})', order: 70
  }),
  readOnly: (): PropertySpec => ({
    key: 'readOnly', label: '只读 (ReadOnly)', category: '行为', type: bool(), default: false,
    emitTemplate: '.ReadOnly({value})', order: 71
  }),
  visible: (): PropertySpec => ({
    key: 'visible', label: '可见 (Visible)', category: '行为', type: bool(), default: true, target: 'state'
  }),
  tooltip: (): PropertySpec => ({
    key: 'tooltip', label: '悬停提示 (Tooltip)', category: '行为', type: str(), default: '',
    emitTemplate: '.Tooltip({value})', emitIf: (props) => typeof props.tooltip === 'string' && props.tooltip.length > 0, order: 72
  }),
  opacity: (): PropertySpec => ({
    key: 'opacity', label: '不透明度', category: '外观', type: num(0, 1, 0.05), default: 1,
    emitTemplate: '.Opacity({value})', emitIf: (props) => props.opacity !== undefined && props.opacity !== 1, order: 80
  }),
  variant: (): PropertySpec => enumProp('variant', '主题变体 (Variant)', '外观', 'default', [
    ['default', 'Default', 'ui.ButtonDefault'],
    ['primary', 'Primary 主色', 'ui.ButtonPrimary'],
    ['secondary', 'Secondary 次要', 'ui.ButtonSecondary'],
    ['danger', 'Danger 危险', 'ui.ButtonDanger'],
    ['warning', 'Warning 警告', 'ui.ButtonWarning'],
    ['success', 'Success 成功', 'ui.ButtonSuccess'],
    ['info', 'Info 信息', 'ui.ButtonInfo'],
    ['ghost', 'Ghost 幽灵', 'ui.ButtonGhost'],
    ['link', 'Link 链接', 'ui.ButtonLink']
  ], '.Variant({value})', 10),
  buttonSize: (): PropertySpec => enumProp('buttonSize', '尺寸档位', '外观', 'default', [
    ['default', '默认尺寸', ''],
    ['xsmall', '极小 XSmall', 'x'],
    ['small', '小 Small', 's'],
    ['large', '大 Large', 'l']
  ], (v) => v === 'xsmall' ? '.XSmall()' : v === 'small' ? '.Small()' : v === 'large' ? '.Large()' : '', 11),
  loading: (): PropertySpec => ({
    key: 'loading', label: '加载中 (Loading)', category: '行为', type: bool(), default: false,
    emitTemplate: '.Loading({value})', order: 73
  })
};

export const EVT = {
  click: { id: 'click', label: 'OnClick', defaultSuffix: 'Click', trigger: { kind: 'boxChain', expr: 'b.Clicked()' }, description: '单击控件时触发' },
  doubleClick: { id: 'doubleClick', label: 'OnDoubleClick', defaultSuffix: 'DoubleClick', trigger: { kind: 'boxChain', expr: 'b.DoubleClicked()' }, description: '双击控件时触发' },
  change: { id: 'change', label: 'OnChange', defaultSuffix: 'Change', trigger: { kind: 'boxChain', expr: 'b.Changed()' }, description: '值改变时触发（model 绑定字段已写入新值）' },
  submit: { id: 'submit', label: 'OnSubmit', defaultSuffix: 'Submit', trigger: { kind: 'boxChain', expr: 'b.Submitted()' }, description: '回车提交时触发' }
} as const;
