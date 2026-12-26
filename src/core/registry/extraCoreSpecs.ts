import type { ControlSpec } from './types';
import { EVT, p } from './commonProps';
import { goColor, goNumber, goString } from '../utils';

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
    adapterKind: 'node', functionalGroup: 'data', icon: 'list', defaultSize: { width: 280, height: 200 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const sf = stateFieldName(ctx.node);
      const rowsField = `${sf}Rows`;
      const itemsExpr = String(ctx.prop('itemsExpr') ?? '').trim();
      const srcExpr = itemsExpr || `m.${rowsField}`;
      const countExpr = `len(${srcExpr})`;
      const padX = Number(ctx.prop('rowPadX') ?? 8);
      const gap = Number(ctx.prop('rowGap') ?? 8);
      const rowH = Number(ctx.prop('rowHeight') ?? 32);
      const radius = Number(ctx.prop('rowRadius') ?? 4);
      const hlMode = String(ctx.prop('highlightMode') || 'selection');
      const hlCustomGo = goColor(String(ctx.prop('highlightColor') ?? '#b5d3ff'));
      const itemsAlign = String(ctx.prop('rowItems') || 'center');
      const itemsConst = itemsAlign === 'start' ? 'ui.Start' : itemsAlign === 'end' ? 'ui.End' : itemsAlign === 'stretch' ? 'ui.Stretch' : 'ui.Center';
      let rowChain = 'row.Element';
      if (rowH > 0) rowChain += `.Height(${goNumber(rowH)})`;
      rowChain += `.PadX(${goNumber(padX)}).Gap(${goNumber(gap)}).Items(${itemsConst})`;
      if (radius > 0) rowChain += `.Radius(${goNumber(radius)})`;
      const renderRowInner = () => (ctx.renderSlotRaw ? ctx.renderSlotRaw('row') : '');
      const innerRaw = ctx.withRowScope ? ctx.withRowScope('row.Index', srcExpr + '[row.Index]', renderRowInner) : '';
      const innerBody = innerRaw.trim() ? innerRaw : `ui.Text(${srcExpr}[row.Index])`;
      const rowLines: string[] = [];
      if (hlMode === 'selection' || hlMode === 'accent' || hlMode === 'muted') rowLines.push('th := ui.PageTheme()');
      rowLines.push(`re := ${rowChain}`);
      if (hlMode !== 'none') {
        const bgExpr = hlMode === 'accent' ? 'th.Accent'
          : hlMode === 'muted' ? 'th.Muted'
          : hlMode === 'custom' ? hlCustomGo
          : 'th.Selection';
        rowLines.push(`if row.Selected() {\nre = re.Background(${bgExpr})\n}`);
      }
      if (ctx.previewInstr) rowLines.push(`VivavSlotBoxes[${goString(`${ctx.node.id}/row`)}] = re`);
      rowLines.push(`re.Children(func() {\n${innerBody}\n})`);
      const rowBody = rowLines.join('\n');
      const label = String(ctx.prop('listLabel') ?? '');
      const labelChain = label ? `.Label(${goString(label)})` : '';
      return `ui.List(&m.${sf}, ${countExpr}, func(row ui.ListRow) {\n${rowBody}\n})${tail}${labelChain}`;
    },
    props: [
      { key: 'stateField', label: 'ListState 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'items', label: '行数据列表 (Items)', category: '数据绑定', type: { kind: 'stringList' }, default: ['苹果', '香蕉', '橙子'], target: 'state' },
      { key: 'itemsExpr', label: '自定义数据源表达式 (高级)', category: '高级', type: { kind: 'goExpr' }, default: '', target: 'ctor' },
      { key: 'listLabel', label: '无障碍标签 (Label)', category: '文本', type: { kind: 'string' }, default: '', target: 'box' },
      { key: 'highlightMode', label: '选中高亮方式 (Highlight)', category: '外观', type: { kind: 'enum', options: [
        { value: 'selection', label: '主题选中蓝 (Selection，清晰推荐)' },
        { value: 'accent', label: '官网同款柔灰 (Accent)' },
        { value: 'muted', label: '柔和弱底色 (Muted)' },
        { value: 'custom', label: '自定义颜色 (Custom)' },
        { value: 'none', label: '不高亮 (None)' }
      ] }, default: 'selection', target: 'ctor' },
      { key: 'highlightColor', label: '自定义高亮色 (HighlightColor)', category: '外观', type: { kind: 'color' }, default: '#b5d3ff', target: 'ctor',
        dependsOn: { key: 'highlightMode', equals: 'custom' } },
      { key: 'rowHeight', label: '行高 (RowHeight, 0 自适应)', category: '布局', type: { kind: 'number', min: 0, max: 200 }, default: 32, target: 'ctor' },
      { key: 'rowRadius', label: '高亮圆角 (RowRadius)', category: '外观', type: { kind: 'number', min: 0, max: 40 }, default: 4, target: 'ctor' },
      { key: 'rowPadX', label: '行水平内边距', category: '外观', type: { kind: 'number', min: 0, max: 80 }, default: 8, target: 'ctor' },
      { key: 'rowGap', label: '行内子控件间距', category: '布局', type: { kind: 'number', min: 0, max: 60 }, default: 8, target: 'ctor' },
      { key: 'rowItems', label: '行内交叉轴对齐', category: '布局', type: { kind: 'enum', options: [
        { value: 'center', label: '居中 (Center)' }, { value: 'start', label: '起始 (Start)' }, { value: 'end', label: '末尾 (End)' }, { value: 'stretch', label: '拉伸 (Stretch)' }
      ] }, default: 'center', target: 'ctor' },
      { key: 'noTypeahead', label: '禁用首字母定位 (NoTypeahead)', category: '行为', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'rowWidth', label: '横向滚动最小行宽 (RowWidth)', category: '布局', type: { kind: 'number', min: 0 }, default: 0, target: 'state' },
      { key: 'multiSelect', label: '多选模式 (Selection)', category: '数据绑定', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'initialSelected', label: '初始选中行 (0 起, -1 不预选)', category: '数据绑定', type: { kind: 'number', min: -1, max: 100000 }, default: -1, target: 'state' },
      { key: 'itemCount', label: '兼容旧属性: 行数', category: '高级', type: { kind: 'number', min: 0 }, default: 5, target: 'ctor' },
      { key: 'rowText', label: '兼容旧属性: 固定行文本', category: '高级', type: { kind: 'string' }, default: '列表项', target: 'ctor' },
      p.visible()
    ],
    slots: [{ id: 'row', label: '行模板 (ListRow，留空默认显示行数据)', defaultLayout: { mode: 'flow', direction: 'row', gap: 8 } }],
    stateFields: [
      {
        nameExpr: (n) => stateFieldName(n),
        type: 'ui.ListState',
        initExpr: (n) => {
          const sf = stateFieldName(n);
          const itemsExpr = String(n.props.itemsExpr ?? '').trim();
          const src = itemsExpr || `m.${sf}Rows`;
          const lines: string[] = [];
          if (n.props.noTypeahead) lines.push(`m.${sf}.NoTypeahead = true`);
          if (Number(n.props.rowWidth ?? 0) > 0) lines.push(`m.${sf}.RowWidth = ${goNumber(Number(n.props.rowWidth))}`);
          lines.push(`m.${sf}.Label = func(i int) string {\nif i < 0 || i >= len(${src}) {\nreturn ""\n}\nreturn ${src}[i]\n}`);
          if (n.props.multiSelect) lines.push(`m.${sf}.Selection = &ui.Selection{}`);
          if (Number(n.props.initialSelected ?? -1) >= 0) lines.push(`m.${sf}.Select(${Math.round(Number(n.props.initialSelected))})`);
          return lines.join('\n');
        }
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}Rows`,
        type: '[]string',
        initExpr: (n) => {
          let list: string[];
          if (Array.isArray(n.props.items)) {
            list = (n.props.items as unknown[]).map((x) => String(x));
          } else {
            const cnt = Math.max(0, Number(n.props.itemCount ?? 5));
            list = Array.from({ length: cnt }, () => String(n.props.rowText ?? '列表项'));
          }
          return `m.${stateFieldName(n)}Rows = []string{${list.map((x) => goString(x)).join(', ')}}`;
        }
      }
    ],
    events: [
      { id: 'change', label: 'OnChange', defaultSuffix: 'Change', trigger: { kind: 'stateMethod', expr: 'm.{stateField}.Changed()' }, description: '当前行变化时触发（通过 m.<state>.Selected() 获取当前行号）' },
      { id: 'submit', label: 'OnSubmit', defaultSuffix: 'Submit', trigger: { kind: 'stateMethod', expr: 'm.{stateField}.Submitted()' }, unpack: { names: ['row'], okName: 'ok' }, indexExpr: 'row', description: '回车或双击提交某行时触发，Sender.Index 为行号' },
      {
        id: 'reorder', label: 'OnReorder', defaultSuffix: 'Reorder',
        trigger: { kind: 'callbackField', expr: '' },
        callbackTpl: 'm.{stateField}.Reorder = func(rows []int, to int) { {call}(rows, to) }',
        handlerParams: { sig: 'rows []int, to int', types: ['[]int', 'int'] },
        description: '拖拽移动行时触发：参数 rows 为被移动行索引列表，to 为目标位置，请在此同步调整 m.<state>Rows 数据'
      }
    ],
    defaultEvent: 'change',
    helpText: '在「行模板」槽内拖入 Text 并开启“绑定 List 行数据”即可显示每行文本；子控件事件通过 Sender.Index 获知点击行号。'
  },
  {
    id: 'viva.ui.Table', catalogIds: ['table'], title: 'Table', titleZh: '表格 (Table)', defaultBaseName: 'Table',
    adapterKind: 'node', functionalGroup: 'data', icon: 'table', defaultSize: { width: 380, height: 220 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport, gfxImport],
    ctor: '',
    customBoxChain: (ctx, tail) => {
      const scope = hashScope(ctx.node.id);
      const sf = stateName(ctx.node);
      const colsProp = ctx.goProp('columns');
      const colsArr = Array.isArray(ctx.prop('columns')) ? (ctx.prop('columns') as unknown[]) : [];
      const lastColIdx = Math.max(0, colsArr.length - 1);
      const parts = [
        `Rows: gfx.Scope(${scope})`,
        `Header: gfx.Scope(${hashScope(ctx.node.id + ':h')})`,
        `Source: &m.${sf}Rows`,
        `Columns: ${colsProp}`,
        `Striped: ${ctx.prop('striped') ? 'true' : 'false'}`
      ];
      if (ctx.prop('fitHeadings')) parts.push('FitHeadings: true');
      if (ctx.prop('checkboxes')) parts.push('Checkboxes: true');
      if (Number(ctx.prop('rowHeight') ?? 0) > 0) parts.push(`RowHeight: ${goNumber(Number(ctx.prop('rowHeight')))}`);
      if (Number(ctx.prop('fontSize') ?? 0) > 0) parts.push(`FontSize: ${goNumber(Number(ctx.prop('fontSize')))}`);
      if (Number(ctx.prop('cellPadding') ?? 0) > 0) parts.push(`CellPadding: ${goNumber(Number(ctx.prop('cellPadding')))}`);
      if (Number(ctx.prop('frozenColumns') ?? 0) > 0) parts.push(`FrozenColumns: ${Number(ctx.prop('frozenColumns'))}`);
      let expr = `ui.Table(&m.${sf}, ui.TableSpec{\n${parts.join(',\n')},\n})${tail}`;
      const hlMode = String(ctx.prop('highlightMode') || 'selection');
      if (hlMode !== 'none') {
        const customGo = goColor(String(ctx.prop('highlightColor') ?? '#2563eb'));
        const washColor = hlMode === 'custom' ? customGo : hlMode === 'accent' ? 'th.Accent' : 'th.Selection';
        const washAlpha = hlMode === 'custom' ? '0.25' : hlMode === 'accent' ? '0.85' : '0.5';
        const barGo = hlMode === 'custom' ? customGo : 'th.Primary';
        const lines: string[] = [
          'th := d.Theme',
          'hb := float32(-1)',
          'if hr, hok := m.' + sf + '.HeaderRect(0); hok { hb = hr.Y + hr.Height }',
          `lastCol := ${lastColIdx}`,
          `for r := 0; r < len(m.${sf}Rows); r++ {`,
          `if !m.${sf}.Chosen(r) { continue }`,
          `r0, ok := m.${sf}.CellRect(r, 0)`,
          'if !ok || r0.Height <= 0 { continue }',
          'rx, rw, ry, rh := r0.X, r0.Width, r0.Y, r0.Height',
          'if lc, lok := m.' + sf + '.CellRect(r, lastCol); lok && lc.X+lc.Width > r0.X { rw = lc.X + lc.Width - r0.X }',
          'if hb >= 0 && ry < hb { cut := hb - ry; ry = hb; rh -= cut }',
          'if rh <= 0 { continue }',
          `wash := ${washColor}`,
          `wash.Alpha *= ${washAlpha} * d.Opacity`,
          'd.Canvas.Rounded(gfx.Rect{X: rx, Y: ry, Width: rw, Height: rh}, 2, wash)'
        ];
        if (hlMode !== 'accent') {
          lines.push(`bar := ${barGo}`, 'bar.Alpha *= d.Opacity', 'd.Canvas.Fill(gfx.Rect{X: rx, Y: ry, Width: 3, Height: rh}, bar)');
        }
        lines.push('}');
        expr += `.DrawOver(func(d *ui.DrawContext) {\n${lines.join('\n')}\n})`;
      }
      return expr;
    },
    props: [
      { key: 'stateField', label: 'TableState 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'columns', label: '列定义 (Columns)', category: '集合与数据', type: { kind: 'objectList', itemFields: [
        { key: 'Title', label: '列标题', category: '项字段', type: { kind: 'string' }, default: '列' },
        { key: 'Width', label: '列宽 (0 自适应)', category: '项字段', type: { kind: 'number', min: 0 }, default: 120 },
        { key: 'Alignment', label: '对齐', category: '项字段', type: { kind: 'enum', options: [
          { value: 'left', label: '左对齐', goExpr: 'ui.TableAlignLeft' },
          { value: 'center', label: '居中', goExpr: 'ui.TableAlignCenter' },
          { value: 'right', label: '右对齐', goExpr: 'ui.TableAlignRight' }
        ] }, default: 'left' },
        { key: 'Sortable', label: '可排序', category: '项字段', type: { kind: 'bool' }, default: false },
        { key: 'Filterable', label: '可过滤', category: '项字段', type: { kind: 'bool' }, default: false }
      ] }, goTypeStr: '[]ui.TableColumn', default: [
        { Title: '名称', Width: 140, Alignment: 'left', Sortable: false, Filterable: false },
        { Title: '状态', Width: 100, Alignment: 'left', Sortable: false, Filterable: false },
        { Title: '数量', Width: 64, Alignment: 'left', Sortable: true, Filterable: false }
      ], target: 'ctor' },
      { key: 'highlightMode', label: '选中行高亮方式 (Highlight)', category: '外观', type: { kind: 'enum', options: [
        { value: 'selection', label: '选中蓝带 + 左侧指示条 (推荐)' },
        { value: 'accent', label: '柔和浅底色 (Accent)' },
        { value: 'custom', label: '自定义颜色 (Custom)' },
        { value: 'none', label: '仅 Viva 默认浅灰样式 (None)' }
      ] }, default: 'selection', target: 'ctor' },
      { key: 'highlightColor', label: '自定义高亮色 (HighlightColor)', category: '外观', type: { kind: 'color' }, default: '#2563eb', target: 'ctor',
        dependsOn: { key: 'highlightMode', equals: 'custom' } },
      { key: 'multiSelect', label: '多选模式 (Selection)', category: '数据绑定', type: { kind: 'bool' }, default: false, target: 'state' },
      { key: 'initialSelected', label: '初始选中行 (0 起, -1 不预选)', category: '数据绑定', type: { kind: 'number', min: -1, max: 100000 }, default: -1, target: 'state' },
      { key: 'striped', label: '斑马纹行 (Striped)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'fitHeadings', label: '自适应表头 (FitHeadings)', category: '外观', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'checkboxes', label: '勾选列 (Checkboxes)', category: '行为', type: { kind: 'bool' }, default: false, target: 'ctor' },
      { key: 'frozenColumns', label: '冻结列数 (FrozenColumns)', category: '布局', type: { kind: 'number', min: 0, max: 10 }, default: 0, target: 'ctor' },
      { key: 'rowHeight', label: '行高 (0 默认)', category: '布局', type: { kind: 'number', min: 0 }, default: 0, target: 'ctor' },
      { key: 'fontSize', label: '字号 (0 默认)', category: '外观', type: { kind: 'number', min: 0 }, default: 0, target: 'ctor' },
      { key: 'cellPadding', label: '单元格内边距 (0 默认)', category: '布局', type: { kind: 'number', min: 0 }, default: 0, target: 'ctor' },
      p.visible()
    ],
    stateFields: [
      {
        nameExpr: (n) => stateFieldName(n), type: 'ui.TableState',
        initExpr: (n) => {
          const sf = stateFieldName(n);
          const lines: string[] = [];
          if (n.props.multiSelect || n.props.checkboxes) lines.push(`m.${sf}.Selection = &ui.Selection{}`);
          if (Number(n.props.initialSelected ?? -1) >= 0) lines.push(`m.${sf}.Select(${Math.round(Number(n.props.initialSelected))})`);
          return lines.length ? lines.join('\n') : undefined;
        }
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}Rows`, type: 'ui.TableRows',
        initExpr: (n) => {
          const cols = Array.isArray(n.props.columns) ? n.props.columns.length : 3;
          const makeRow = (base: string[]) => Array.from({ length: Math.max(cols, 1) }, (_, i) => base[i % base.length]);
          const r1 = makeRow(['示例项目 A', '已完成', '12']).map((s) => goString(s)).join(', ');
          const r2 = makeRow(['示例项目 B', '进行中', '5']).map((s) => goString(s)).join(', ');
          return `m.${stateFieldName(n)}Rows = ui.TableRows{{${r1}}, {${r2}}}`;
        }
      }
    ],
    events: [
      { id: 'rowClick', label: 'OnRowClick', defaultSuffix: 'RowClick', trigger: { kind: 'boxChain', expr: 'b.RowClicked()' }, unpack: { names: ['row'], okName: 'ok' }, indexExpr: 'row', description: '点击数据行时触发，Sender.Index 为行号' },
      { id: 'headerClick', label: 'OnHeaderClick', defaultSuffix: 'HeaderClick', trigger: { kind: 'boxChain', expr: 'b.HeaderClicked()' }, unpack: { names: ['col'], okName: 'ok' }, indexExpr: 'col', description: '点击列头时触发，Sender.Index 为列索引（可用于排序）' },
      { id: 'change', label: 'OnChange', defaultSuffix: 'Change', trigger: { kind: 'stateMethod', expr: 'm.{stateField}.Changed()' }, description: '选中行集合变化时触发（通过 m.<state>.Selected() 或 Selection 读取）' }
    ],
    defaultEvent: 'rowClick'
  },
  {
    id: 'viva.ui.Tree', catalogIds: ['tree'], title: 'Tree', titleZh: '树形控件 (Tree)', defaultBaseName: 'Tree',
    adapterKind: 'node', functionalGroup: 'data', icon: 'tree', defaultSize: { width: 260, height: 220 },
    placement: 'child', previewFidelity: 'full', imports: [uiImport],
    ctor: '',
    customBlockBoxVar: true,
    customBlock: (ctx, tail) => {
      const sf = stateFieldName(ctx.node);
      const hlMode = String(ctx.prop('highlightMode') || 'selection');
      const customGo = goColor(String(ctx.prop('highlightColor') ?? '#b5d3ff'));
      const labelsField = `m.${sf}Labels`;
      const labelFn = `func(i int) string {\nif i < 0 || i >= len(m.${sf}VisMap) {\nreturn ""\n}\nreturn ${labelsField}[m.${sf}VisMap[i]]\n}`;
      const renderNodeChildren = () => (ctx.renderSlotRaw ? ctx.renderSlotRaw('content') : '');
      const innerRaw = ctx.withRowScope ? ctx.withRowScope('i', `${labelsField}[m.${sf}VisMap[i]]`, renderNodeChildren) : renderNodeChildren();
      const innerBody = innerRaw.trim() ? innerRaw : `ui.Text(${labelsField}[m.${sf}VisMap[i]])`;
      const lines: string[] = [`m.${sf}VisMap = vivavTreeVisibleIndices(m.${sf}Depths, m.${sf}Expanded, m.${sf}VisMap)`];
      if (hlMode !== 'none') {
        lines.push('th := ui.PageTheme()');
        const bgExpr = hlMode === 'accent' ? 'th.Accent' : hlMode === 'muted' ? 'th.Muted' : hlMode === 'custom' ? customGo : 'th.Selection';
        lines.push(`m.${sf}.SelectedColor = ${bgExpr}`);
        lines.push(`m.${sf}.SelectedForeground = th.Foreground`);
      }
      lines.push(`b := ui.Tree(&m.${sf}, len(m.${sf}VisMap), ${labelFn}, func(i int) {\n${innerBody}\n})${tail}`);
      lines.push(`if ti, ok := m.${sf}.Toggled(); ok && ti >= 0 && ti < len(m.${sf}VisMap) {\nm.${sf}Expanded[m.${sf}VisMap[ti]] = !m.${sf}Expanded[m.${sf}VisMap[ti]]\n}`);
      const evCode = ctx.eventBlock('b');
      if (evCode) lines.push(evCode);
      return lines.join('\n');
    },
    props: [
      { key: 'stateField', label: 'TreeState 字段名', category: '数据绑定', type: { kind: 'string' }, default: '', target: 'state' },
      { key: 'nodes', label: '节点列表 (Nodes)', category: '集合与数据', type: { kind: 'objectList', itemFields: [
        { key: 'label', label: '节点文字', category: '项字段', type: { kind: 'string' }, default: '节点' },
        { key: 'depth', label: '缩进层级 (0 起)', category: '项字段', type: { kind: 'number', min: 0, max: 12 }, default: 0 },
        { key: 'branch', label: '强制分支节点', category: '项字段', type: { kind: 'bool' }, default: false },
        { key: 'expanded', label: '默认展开', category: '项字段', type: { kind: 'bool' }, default: true }
      ] }, default: [
        { label: '根节点 A', depth: 0, branch: true, expanded: true },
        { label: '子节点 A1', depth: 1, branch: false, expanded: true },
        { label: '子节点 A2', depth: 1, branch: false, expanded: true },
        { label: '根节点 B', depth: 0, branch: false, expanded: true }
      ], target: 'state' },
      { key: 'highlightMode', label: '选中行高亮颜色 (Highlight)', category: '外观', type: { kind: 'enum', options: [
        { value: 'selection', label: '主题选中蓝 (Selection，清晰推荐)' },
        { value: 'accent', label: '主题柔灰 (Accent)' },
        { value: 'muted', label: '柔和弱底色 (Muted)' },
        { value: 'custom', label: '自定义颜色 (Custom)' },
        { value: 'none', label: '不高亮 (None)' }
      ] }, default: 'selection', target: 'ctor' },
      { key: 'highlightColor', label: '自定义高亮色 (HighlightColor)', category: '外观', type: { kind: 'color' }, default: '#b5d3ff', target: 'ctor',
        dependsOn: { key: 'highlightMode', equals: 'custom' } },
      { key: 'initialSelected', label: '初始选中可见行 (0 起, -1 不预选)', category: '数据绑定', type: { kind: 'number', min: -1, max: 100000 }, default: -1, target: 'state' },
      { key: 'rowHeight', label: '行高 (RowHeight, 0 默认)', category: '布局', type: { kind: 'number', min: 0 }, default: 0, target: 'state' },
      { key: 'indent', label: '每级缩进宽 (Indent, 0 默认)', category: '布局', type: { kind: 'number', min: 0 }, default: 0, target: 'state' },
      p.visible()
    ],
    slots: [{ id: 'content', label: '节点内容模板 (留空默认显示节点文字)', defaultLayout: { mode: 'flow', direction: 'row', gap: 6 } }],
    stateFields: [
      {
        nameExpr: (n) => stateFieldName(n), type: 'ui.TreeState',
        initExpr: (n) => {
          const sf = stateFieldName(n);
          const lines: string[] = [];
          lines.push(`m.${sf}.Node = func(i int) ui.TreeNode {\nif i < 0 || i >= len(m.${sf}VisMap) {\nreturn ui.TreeNode{}\n}\norig := m.${sf}VisMap[i]\nreturn ui.TreeNode{Depth: m.${sf}Depths[orig], Branch: m.${sf}Branches[orig], Expanded: m.${sf}Expanded[orig], Selected: m.${sf}.ListState.Chosen(i)}\n}`);
          if (Number(n.props.rowHeight ?? 0) > 0) lines.push(`m.${sf}.RowHeight = ${goNumber(Number(n.props.rowHeight))}`);
          if (Number(n.props.indent ?? 0) > 0) lines.push(`m.${sf}.Indent = ${goNumber(Number(n.props.indent))}`);
          if (Number(n.props.initialSelected ?? -1) >= 0) lines.push(`m.${sf}.Select(${Math.round(Number(n.props.initialSelected))})`);
          return lines.join('\n');
        }
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}Labels`, type: '[]string',
        initExpr: (n) => `m.${stateFieldName(n)}Labels = []string{${treeNodeDefaults(n).map((it) => goString(String(it.label ?? '节点'))).join(', ')}}`
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}Depths`, type: '[]int',
        initExpr: (n) => `m.${stateFieldName(n)}Depths = []int{${treeNodeDefaults(n).map((it) => Math.max(0, Math.round(Number(it.depth ?? 0)))).join(', ')}}`
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}Branches`, type: '[]bool',
        initExpr: (n) => {
          const arr = treeNodeDefaults(n);
          const flags = arr.map((it, i) => {
            const d = Math.max(0, Math.round(Number(it.depth ?? 0)));
            const nd = i + 1 < arr.length ? Math.max(0, Math.round(Number(arr[i + 1].depth ?? 0))) : 0;
            return (Boolean(it.branch) || nd > d) ? 'true' : 'false';
          });
          return `m.${stateFieldName(n)}Branches = []bool{${flags.join(', ')}}`;
        }
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}Expanded`, type: '[]bool',
        initExpr: (n) => `m.${stateFieldName(n)}Expanded = []bool{${treeNodeDefaults(n).map((it) => (it.expanded !== false ? 'true' : 'false')).join(', ')}}`
      },
      {
        nameExpr: (n) => `${stateFieldName(n)}VisMap`, type: '[]int',
        initExpr: (n) => `m.${stateFieldName(n)}VisMap = make([]int, ${treeNodeDefaults(n).length})`
      }
    ],
    events: [
      { id: 'chosen', label: 'OnChosen', defaultSuffix: 'Chosen', trigger: { kind: 'stateMethod', expr: 'm.{stateField}.Chosen()' }, unpack: { names: ['idx'], okName: 'ok' }, indexExpr: 'idx', description: '点击某个树节点行时触发，Sender.Index 为可见节点索引' },
      { id: 'change', label: 'OnChange', defaultSuffix: 'Change', trigger: { kind: 'stateMethod', expr: 'm.{stateField}.Changed()' }, description: '树选中集合变化时触发（用 m.<state>.ListState.Chosen(i) 判断第 i 个可见行是否选中）' },
      { id: 'toggled', label: 'OnToggled', defaultSuffix: 'Toggled', trigger: { kind: 'stateMethod', expr: 'm.{stateField}.Toggled()' }, unpack: { names: ['idx'], okName: 'ok' }, indexExpr: 'idx', description: '展开/折叠分支箭头被点击时触发，Sender.Index 为可见节点索引（vivav 已自动切换对应分支的 Expanded 状态）' }
    ],
    defaultEvent: 'chosen'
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

function ctxPropTableCols(ctx: { goProp: (k: string) => string; prop: (k: string) => unknown }): string {
  void ctx;
  return ctx.goProp('columns');
}

function goStringSliceLiteral(items: string[]): string {
  return `[]string{${items.map((x) => goString(x)).join(', ')}}`;
}

const DEFAULT_TREE_NODES: Record<string, unknown>[] = [
  { label: '根节点 A', depth: 0, branch: true, expanded: true },
  { label: '子节点 A1', depth: 1, branch: false, expanded: true },
  { label: '子节点 A2', depth: 1, branch: false, expanded: true },
  { label: '根节点 B', depth: 0, branch: false, expanded: true }
];

function treeNodeDefaults(n: { props: Record<string, unknown> }): Record<string, unknown>[] {
  return Array.isArray(n.props.nodes) ? (n.props.nodes as Record<string, unknown>[]) : DEFAULT_TREE_NODES;
}
