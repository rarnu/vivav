# Viva 全量组件精细化属性与事件调研报告

> **实施状态（2026-12-27）**：本设计中的 AST 元数据自动提取架构（第 4 节）已落地实现。提取器位于 `tools/extract-meta/`，产出 `src/core/registry/generated/viva-meta.json` 并由 `src/core/registry/metaSpecs.ts` 通用实例化；116 项目录已做到 **0 项回退 Card**（113 项原生真实控件规格 + 3 项官方画布配方的显式「模板」标注）；`objectList` 编辑器、`dependsOn`、多返回/回调事件、`Sender.Text/Value`、键控动态槽、List 行模板与 `reorder-list` 预设、`Table` 列编辑、`Tree` 层级节点、锚点 `nodeRef` 以及 VS Code 重同步命令均已实现并通过全量编译（含 `viva vet` 与 `-tags dev` 的 `attrcheck`）和真实预览/VS Code 集成测试。第 6 节表格作为后续逐项能力精修（如 `menu` 子菜单闭包、部分复杂画布配方的专用组合模板）的对照基准保留。

> 调研对象：本地 Viva 源码 `/Users/rarnu/Code/github/viva`（commit `6b28f1f`，模块 `github.com/vivaui/viva`）与官网 116 个组件目录（`https://vivaui.dev/zh/components/`）。
> 调研方式：用 Go AST 静态提取全部 `ui` 门面函数、`base` 状态/Spec 结构体、子包 `Spec`/`Item` 结构体、句柄链式方法及事件方法签名，并逐项核对 Viva 注释约定；对照 vivav 现有 `ControlSpec`、代码生成器与面板映射。
> 本轮仅出报告，不修改功能代码。文中涉及的 Go 类型、字段、方法均已在源码中核实存在；标注为“建议新增”的均属 vivav 侧扩展。

---

## 0. 核心结论摘要

1. **组件面板“有 116 项”不等于“有 116 个控件实现”。**
   当前 `src/core/registry/index.ts:83` 生成文档 116 面板项时，用 `findControlSpecByCatalogId(entry.id)` 查找原生规格，找不到就回退到 `'viva.card.Card'`（徽标显示「模板」）。实测结果：
   - **仅 42 / 116 项目录映射到了真实 `ControlSpec`**，且多个目录项共用同一个简化规格（如 `select`、`select-groups`、`native-select`、`single-select` 全部映射到 `viva.ui.Select`）。
   - **其余 74 项在「按文档分组」面板中拖出来是 Card 卡片，而不是对应控件**。Forms 缺 16 项、Data Display 缺 24 项、Overlays 缺 12 项中的 10 项（Popover/Menu/Tooltip/AlertDialog 等都还是卡片模板）。
2. **已映射的组件大多只有“粗粒度壳属性”。** 例如：
   - `List`（`src/core/registry/extraCoreSpecs.ts:114`）目前只暴露 `itemCount` 和固定字符串 `rowText`，行内永远只画一句固定文本，`events: []`（一个事件都不能配），`ListRow` 的行容器样式、`ListState` 的 10 个字段和 `Selected/Submitted/Changed/Reorder` 完全没接。
   - `Table` 列写死 3 列示例、`Tree` 所有节点同一句文本且 `Depth` 恒为 0、`SplitButton` 菜单项无法配置、`Slider` 的 `Range/Step/Marks` 与 `Changed()` 事件未接全。
3. **当前 `ControlSpec` 表达能力不足是根因**，具体卡在四处（详见第 1 节）：
   - 属性值类型 `ValueType` 只有标量、`stringList`（逗号/换行字符串数组）和 `goExpr`，**没有结构化对象数组**（列定义、菜单项、步骤、时间线条目、穿梭框条目等全都无法编辑）。
   - 事件触发器 `EventSpec.trigger` 只支持 `boxChain`（`b.XXX()`）和 `stateMethod`，生成器固定写 `if <cond> { m.Handler(Sender{...}) }`，**无法处理多返回值事件**（`Submitted() (int, bool)`、`Chosen() (string, bool)`、`TabClicked() (int, bool)`）、**句柄方法事件**（`m.Rate1.Changed()`）和**回调闭包事件**（`ListState.Reorder`）。
   - 子闭包槽只支持固定槽或按 `choices` 下标派生的 `item:0`/`tab:0` 槽，**不支持“列表共享行模板”**（`ListRow`）和**带内容闭包的数组项**（`AccordionItem.Content`、菜单 `Sub(label, body)`）。
   - 缺少属性条件显隐（如 `Closable` 打开后才显示 `CloseLabel`），Inspector 也没有结构化行编辑器。

> **架构原则修正（根据评审意见）**：以上精细属性的落地方式**不能靠人工给 116 个控件逐个手写 `ControlSpec` 字段映射**——那样 Viva 每次新增控件或字段都要改 TS 代码重新映射。本报告第 4 节给出完整方案：以 Go AST + `go/types` 直接解析 Viva 源码与官方示例工程自动生成全部控件元数据，人工只维护极薄的例外覆盖表（overrides）。第 5 节表格描述的是各控件期望呈现的能力基准，作为自动提取结果的对照验收清单，而非手写映射任务列表。

---

## 1. 现状代码诊断

| 位置 | 现状 | 限制 |
| --- | --- | --- |
| `src/core/registry/types.ts` `ValueType` | `string / number / bool / enum / color / stringList / nodeRef / goExpr` | 无对象数组、无图标选择、无键值/数值数组 |
| `src/core/registry/types.ts` `PropertySpec` | `target: ctor/box/state/spec`，支持 `emitTemplate` | 无 `dependsOn` 条件显隐；无“在构造函数中一次性初始化”的明确生命周期标记（链式句柄方法若每帧执行虽可叠加，但带内部状态的句柄应只在 `NewXxxForm` 配置一次） |
| `src/core/registry/types.ts` `EventSpec` | `trigger: { kind: 'boxChain' \| 'stateMethod'; expr }` + `indexExpr` | 只生成 `if cond { handler(Sender{...}) }`，不支持 `if v, ok := expr; ok` 或回调桥接 |
| `src/core/codegen/generate.ts:193` `Sender` | 字段为 `Name, ID, Label, Bounds, Mods, Index int` | 缺少文本/数值类事件的直接载荷（如自动补全选中的字符串、输入框当前文本、评分值），需要保持 `xxx.go` 零 import 的扩展字段 |
| `src/core/codegen/generate.ts:495` 嵌套子节点事件 | 在子控件闭包中生成 `if b.Clicked() { ... }` | 不支持行模板内把 `row.Index` 同时传给子控件事件的 `Sender.Index`（目前 `indexExpr` 可写 `row.Index`，只要事件块在行闭包作用域内生成即可复用） |
| `src/core/registry/factory.ts:20` `createSlotsForNode` | `choiceDrivenSlots` 生成 `tab:<i>` / `item:<i>` | 纯下标 id 在中间插入/删除项时会导致后续槽内的子控件树错位（槽 `item:2` 还是原来 `item:2` 的孩子，但对应标题已变）；需要稳定 key |
| `src/webview` Inspector | 标量输入框 + `stringList` 文本域 | 无表格化对象数组编辑、无拖拽/上下移排序、无“选中某行跳到对应内容槽”联动 |

---

## 2. Viva 属性与事件的真实形态（设计依据）

对 116 项及子包 AST 扫描后，Viva 控件的配置入口归为 **5 类属性落点** 和 **4 类事件形态**。

### 2.1 五类属性落点

| 落点 | Viva 示例 | vivav 生成位置建议 |
| --- | --- | --- |
| ① 构造函数位置参数 / `opts ...Option` | `ui.TextField(&m.Edit1, label, placeholder, ui.MaxLength(20))`、`ui.List(state, n, row)` | `xxx_form.go` 视图函数内联表达式（`opts` 支持多选枚举生成 `ui.Opt1(), ui.Opt2()`） |
| ② `Box` 链式修饰方法 | `.Variant(ui.ButtonPrimary).Loading(true).Tooltip("hi")`、`.Range(0, 100).Step(5)`（Slider）、`.TabIcons(...)`（Tabs）、`.TooltipOn(ui.TooltipBottom)` | `xxx_form.go` 链尾（必须全部通过 `attrcheck` 与全量编译契约测试） |
| ③ `Spec` 结构体字段 | `card.Spec{Title, Description, Flat}`、`TableSpec{Columns, Striped, RowHeight}`、`alert.Spec{Status, Action, Closable}` | `xxx_form.go` 字面量；嵌套子项数组如 `Columns: []ui.TableColumn{...}` 也由字面量展开（字段值可引用 model 字段或常量） |
| ④ model 状态字段 + 句柄链式方法 | `*ui.Field`（`Disabled/ReadOnly/Secure` 字段）、`ui.ListState`（`NoTypeahead/RowWidth` 字段 + `Label/Key/Header/Reorder` 回调）、`rate.New()` 返回的 `*rate.Rate` 句柄方法 `.Count(5).AllowHalf()` | 普通标量字段与句柄链式配置在 `NewXxxForm` 构造函数中初始化一次；依赖动态数据的回调（`Label` 等）在构造函数赋值一次，闭包只捕获 `m`，运行时读取最新切片/字段 |
| ⑤ 结构化子项集合与子闭包槽 | `AccordionItem{Title, Content func(), Disabled}`、`MenuItems.Item(...)/Sub(...)`、`ListRow.Element.Children(...)`、`Empty`/`Result`/`Card` 的 `body/actions` 闭包 | 标量子项字段生成在切片字面量或 `View` 的 `Spec` 中；含子控件树的闭包项关联到节点 `slots` 中的槽，槽内子控件按现有递归机制生成 |

**关于“每帧生成 vs 构造函数初始化”的重要区分：**
- `ui.Button`、`ui.List(&m.List1, ...)` 这类返回 `ui.Box` 的声明式调用本来就在每帧视图函数中执行，每帧生成字面量属性是正确的。
- 但子包句柄（`*rate.Rate`、`*alert.Alert`、`*autocomplete.Autocomplete` 等）通过 `xxx.New()` 创建并保存在 model 字段中（如 `List1Handle`），其链式方法如 `.Count(5).AllowHalf()` 在**构造函数 `NewXxxForm` 里执行一次**即可，既符合 Viva 用法又避免每帧重复设置。
- 回调闭包（`Label: func(i int) string { return m.List1Rows[i] }`）只捕获 `m`（model 指针），不捕获帧内 `Box`/`Context`，因此符合 `viva vet` 的生命周期检查规则。

### 2.2 四类事件形态

| 形态 | Viva 真实例子 | 建议生成的 Go 代码模式 |
| --- | --- | --- |
| A. `bool` 返回（现有已支持） | `b.Clicked()`、`b.Changed()`、`b.Submitted()`、`m.Rate1.Changed()`、`m.Alert1.Closed()` | `if <cond> { m.XxxHandler(Sender{...}) }` |
| B. `(T, bool)` 多返回 | `m.List1.Submitted() (int, bool)`、`m.List1.Chosen(row)` 的变体、`b.TabClicked() (int, bool)`、`b.Picked() (int, bool)`、`b.RowClicked() (int, bool)`、`m.Anchor1.Clicked() (int, bool)`、`(*Group).Clicked() (index int, id gfx.ID, ok bool)`、`b.Chosen() (gfx.ID, bool)` | 拆包后填 `Sender` 基本字段，保持 handler 签名不变：`if v, ok := b.TabClicked(); ok { m.Tabs1Change(Sender{..., Index: v}) }`；三返回 `(index, id, ok)` 取 `index` 填 `Index`，不引入 `gfx` 类型到 `xxx.go` |
| C. 句柄/状态方法返回（非 `b.` 开头） | `m.Rate1.Changed()`、`m.List1.Changed()`、`m.Tree1.Toggled()`、`m.Alert1.ActionClicked()` | 复用 A/B，表达式根对象写 `m.<stateField>` 而非 `b.`（现有 `stateMethod` kind 生成的是替换 `b.` 后的表达式，需扩展真正的句柄表达式模板） |
| D. 回调闭包注入 | `ListState.Reorder func(rows []int, to int)`、`pagination`/`sidebar.OnSelect`、`command.Filter/Select/Choose`、`reordergrid.Move` | 在构造函数给状态字段赋闭包，桥接到 model 方法：`m.List1.Reorder = func(rows []int, to int) { m.List1Reorder(rows, to) }`，handler 参数全为内建类型（`[]int`、`int`、`string`），`xxx.go` 依然零 import |

> **关于 `xxx.go` 零 import 原则**：事件 handler 签名继续保持 `func (m *XxxForm) NameClick(s Sender)`（或少量内建类型参数）。对于 `time.Time`（datepicker）、`mentions.Option`、`gfx.ID` 等外部类型，统一转换为基本类型放进 `Sender`（如给 `Sender` 增加 `Text string`、`Value float64` 字段：日期格式化为 `"2006-01-02"` 字符串放进 `Text`，评分放进 `Value`），避免 `xxx.go` 被迫 import 子包或时间库。

---

## 3. `List` 专项精细化方案（用户点名案例）

### 3.1 Viva `List` 已核实的完整能力

- 入口：`ui.List(state *ListState, n int, row func(ListRow)) Box`
- `ListRow`：
  - 字段：`Index int`、`Key int`、`ID gfx.ID`、`Element Box`（行容器，可链式调 `.Background/.PadX/.PadY/.Gap/.Items/.Border...`，并可继续挂 `.ContextMenu` 或行内子控件）、`Header bool`
  - 方法：`Selected() bool`、`Current() bool`、`Focused() bool`
- `ListState` 导出字段（10 个）：
  - 标量/简单值：`NoTypeahead bool`、`RowWidth float32`（横向滚动最小行宽）、`Glide gfx.Motion`
  - 回调：`Label func(i int) string`（首字母定位与无障碍标签）、`Name func(i int) string`、`Key func(i int) int`（行唯一键，范围 `0..2^31-1`）、`Header func(i int) bool`（吸顶分组头标记）、`Reorder func(rows []int, to int)`（拖拽排序回调，数据移动由业务代码完成）
  - 多选：`Selection *Selection`（方法 `Has/Add/Remove/Clear/All/Len`）
- `ListState` 事件/查询方法：`Selected() int`、`Select(row int)`、`Chosen(row int) bool`、`Changed() bool`、`Submitted() (int, bool)`（Enter 或双击提交行）、`HasFocus() bool`、`ScrollTo(row, align)`（`ui.ListStart/ListCenter/ListEnd`）、`ScrollIntoView`、`ScrollToEnd`、`Visible()`、`AtEnd()`、`RowID(i)`。
- 官方标准写法（`base/list.go:792` 注释）：

```go
ui.List(&m.fileList, len(m.files), func(row ui.ListRow) {
	row.Element.PadX(8).Gap(8).Items(ui.Center).Children(func() {
		ui.Icon(...); ui.Text(m.files[row.Index].Name)
	})
}).Label("Files").Grow(1)
```

### 3.2 JSON 存储结构建议

沿用现有 `props` + `slots` 机制，**行内控件树存放在单个共享槽 `row`（行模板）中**，不随数据行数复制 N 份控件树：

```json
{
  "type": "viva.ui.List",
  "name": "List1",
  "props": {
    "stateField": "List1",
    "items": ["苹果", "香蕉", "橙子"],
    "itemsExpr": "",
    "label": "水果列表",
    "rowTextProp": "text",
    "NoTypeahead": false,
    "RowWidth": 0,
    "rowPadX": 8,
    "rowGap": 8,
    "rowHeight": 0,
    "multiSelect": false,
    "enableReorder": false,
    "enableHeaders": false
  },
  "slots": [
    {
      "id": "row",
      "label": "行模板 (ListRow)",
      "layout": { "mode": "flow", "direction": "row", "gap": 8, "items": "center" },
      "children": [
        { "type": "viva.ui.Text", "name": "RowLabel", "props": { "text": "苹果", "bindRowData": true } }
      ]
    }
  ],
  "events": {
    "change": "List1Change",
    "submit": "List1Submit"
  }
}
```

属性说明：
- **属性键命名约定**：元数据驱动的通用属性 `key` 直接使用 Viva 的真实字段名/参数名/方法名（如 `NoTypeahead`、`RowWidth`、`Title`），JSON 自描述且与生成代码一一对应；只有合成本数据源的绑定键（`items`、`itemsExpr`、`bindRowData` 等）由覆盖表显式声明。
- `items`：行数据字符串数组。Inspector 中既可用“行集合编辑器”逐行编辑文本、增删、上下移，也可切到“绑定表达式”模式。
- `itemsExpr`（高级，Go 表达式，如 `m.fileNames`）：非空时替代 `m.List1Rows` 作为数据源切片（元素类型为 `string`，或为自定义结构体切片配合 `rowTextExpr` 如 `m.files[row.Index].Name`）。
- 行模板内文本类控件的 `bindRowData`（建议新增通用 bool 属性，仅对 List 行模板槽内的子控件显示）：为 `true` 时，该行内 `Text` 的内容参数生成 `m.List1Rows[row.Index]`（或 `itemsExpr[row.Index]`）而不是固定字符串；设计器画布/预览中用 `items[0]` 或示例文本渲染。

### 3.3 生成的 `xxx_form.go` 与 `xxx.go` 代码示例

`NewXxxForm` 构造函数内（状态与回调只初始化一次）：

```go
m.List1Rows = []string{"苹果", "香蕉", "橙子"}
m.List1.NoTypeahead = false
m.List1.Label = func(i int) string {
	if i >= 0 && i < len(m.List1Rows) {
		return m.List1Rows[i]
	}
	return ""
}
// 仅当开启拖拽排序时：
m.List1.Reorder = func(rows []int, to int) {
	m.List1Reorder(rows, to)
}
```

视图函数内（每帧执行）：

```go
ui.List(&m.List1, len(m.List1Rows), func(row ui.ListRow) {
	row.Element.PadX(8).Gap(8).Items(ui.Center).Children(func() {
		b := ui.Text(m.List1Rows[row.Index])
		if b.Clicked() {
			m.List1RowLabelClick(Sender{
				Name: "RowLabel", ID: b.N().ID, Label: b.N().Label, Bounds: b.Rect(), Mods: b.ClickModifiers(), Index: row.Index,
			})
		}
	})
}).Label("水果列表")
```

配套事件面板与 `xxx.go` 骨架：
- List 自身事件（在 `Events` 标签页可双击生成）：
  - `change`：`m.List1.Changed()`（当前行变化；当前行号 `m.List1.Selected()`）
  - `submit`：多返回 `m.List1.Submitted()` → 生成 `if row, ok := m.List1.Submitted(); ok { m.List1Submit(Sender{ ..., Index: row }) }`，用户直接在 `s.Index` 拿到回车/双击的行号
  - `chosen`：`m.List1.Chosen(row)` 的 Delphi 式双击事件对应（Viva 中 `Submitted` 已覆盖双击，`Chosen(row)` 可用于自定义条件判断，报告建议主推 `submit` 和 `change`）
  - `reorder`：回调桥接 → 生成 `func (m *MainForm) List1Reorder(rows []int, to int)` 骨架，函数体内预置注释说明把 `m.List1Rows` 中 `rows` 指定的行移动到位置 `to` 后调用 `m.Redraw()`（或对应刷新方式），并附带安全操作示例片段注释。
- 行模板内子控件事件：点击第 3 行的删除按钮，`Sender.Name` 是按钮名、`Sender.Index` 是 `row.Index`（第 3 行索引），用户在 `xxx.go` 中通过一个 handler 即可处理所有行。这与 Delphi `TListView` / 现代列表虚拟化的 `Sender + ItemIndex` 模式一致，且不会为 N 行生成 N 份重复方法。
- 多选支持：开启 `multiSelect` 时在构造函数执行 `m.List1.Selection = &ui.Selection{}`，事件里用户通过 `for row := range m.List1.Selection.All() { ... }` 遍历选中行号（`Selection.All()` 返回 Go 迭代器 `iter.Seq[int]`，`base/selection.go:61` 已核实；还可用 `Len()`、`Has(k)`）。

### 3.4 设计器画布与预览策略

- 设计画布（Webview 模拟渲染）：List 按 `items` 长度渲染行占位，每行内部套用 `row` 槽的子控件树渲染预览（`bindRowData` 的文本替换为对应 `items[i]`），支持点击行模板中的子控件直接选中编辑属性；`row` 槽在 Structure 树中显示为「行模板 (ListRow)」节点。
- 实时预览（运行真实 Go 代码的预览桥）：直接运行生成的真实 `ui.List`，行模板与事件绑定与运行时完全一致，无额外桥协议改动。

---

## 4. 元数据自动提取架构（AST + `go/types` 驱动，新控件零手写映射）

针对评审指出的“后续有新控件难道要重新手写映射属性？”问题，答案是**不该手写映射**。vivav 应把组件元数据的来源从「手写 TS 注册表」改为「**从 Viva 源码与官方示例工程自动提取 + 按类型规则通用发射 + 极薄覆盖表兜底例外**」。Viva 升级或新增控件时，只需重新运行提取器，不修改任何 TypeScript 业务代码。

### 4.1 可自动提取的权威数据源（已在本地 Viva 仓库核实）

除了 `ui`/`base`/各子包的 Go 库源码，Viva 仓库里还有一整套**官方可编译示例包 `internal/componentdemo/`**，它几乎把所有“机器看不懂的语义”都写在了明面上：

| 数据源 | 已核实的结构 | 能给自动提取提供什么 |
| --- | --- | --- |
| `internal/componentdemo/state.go:27` `Component` 结构体 | `ID, Title, Category, Summary string`、`PageUsage string`、`PageSource string`、`Source string`、`Examples []Example` | ① 官方目录 ID、中文名、**中文简介 `Summary`**（如 rate 的 `"星级评分：点击选择，可半星、可清除，只读时仅展示。"`）；② 精确实现文件相对路径 `Source`（注释明确说明）与 `PageSource`；③ 官方注释定义的标准：`PageUsage` 非空 = 页面级控件调用点，**`PageUsage` 为空 = 画布配方（canvas recipe）**，自动区分可拖控件与配方模板，不再靠人肉猜 |
| `internal/componentdemo/page_usage.go` 的 `pageUsage` map | `map[string]string`，值为官方页面首选 Go 调用代码 | 每个目录项的**精确入口表达式**。例如 `"card"` 是 `card.View(card.Spec{...}, func(){...})`、`"rate"` 是 `m.rate.View("Rating", &m.score)`、`"slider-marks"` 是 `ui.Slider(&m.quality).Range(0, 100).Step(25).Marks(m.marks)`。彻底杜绝此前 AST 模糊匹配把 `card` 抓成 `ui.Text`、`tooltip` 抓成 `ui.Button` 的错误 |
| `internal/componentdemo/<id>.go` 中的 `Examples` | `Example{ID, Title, Description, Snippet, PageSnippet, PageSnippetZh, Height}` | 每个控件的官方典型用法代码片段（含中文说明 `PageSnippetZh`）。事件表达式（如 `if m.rate.Changed()`）和常用 `Spec` 组合可直接从片段里得到印证与默认初值 |
| 同一文件内的 demo model 结构体与初始化函数 | 如 `type rateDemo struct { basic, half, readOnly *rate.Rate; a, b, c float32 }` 与构造处 `rate.New()`、`rate.New().AllowHalf().Size(28)`；`listDemo` 中的 `ui.ListState` 及 `d.list.Key = ...`、`d.list.Label = ...`、`d.list.Header = ...`、`d.list.Selection = ...`、`d.list.Reorder = d.reorder` | **句柄真实类型与创建方式**（`*rate.Rate` 由 `rate.New()` 创建，而非每帧字面量）、**model 绑定字段类型**（评分是 `float32`）、**状态回调的标准赋值模式**，直接由 `go/types` 类型检查读取，不用猜 |

### 4.2 提取器技术选型：用 Go 写（`go/parser` + `go/types`），扩展 `tools/extract-catalog`

- 不采用 TypeScript 正则解析 Go。扩展现有 `tools/extract-catalog/main.go`（当前已用 `go/parser` 扫描结构体/函数），引入 **`go/types` 做完整类型检查**，解决以下 AST 纯语法解决不了的问题：
  - 类型别名穿透：`ui.ListState` 实际是 `type ListState = base.ListState`（`ui/engine.go:65`），`go/types` 直接拿到底层 `base.ListState` 结构体定义；
  - 嵌入字段提升：`TreeState` 内嵌 `ListState` 的 10 个字段，`types.Struct` 与 `types.NewMethodSet` 自动展开；
  - 泛型函数签名：`ui.Select[T comparable](...)`、`ui.TextField[T TextValue](...)` 的参数类型与约束由 `types.Signature.TypeParams` 精确给出，绑定值默认取 `string` 实例化（如 `T=string`），避免生成无法编译的裸 `T`；
  - 常量所属类型识别：扫描各包 `const (...)` 声明中每个常量的 `types.Info.Defs` 类型，凡 `const` 类型等于字段类型的常量自动归入该枚举下拉（含 `iota` 推导与 doc 注释）；
  - 方法签名求值：句柄方法 `(*Rate).View(label string, score *float32) ui.Box` 的第一个参数 `label string` 是字符串文本，而 `(*MenuItems).Item(Label string)` 返回 `MenuItem`（非链式句柄自身）→ 通过 `types.Identical(sig.Results().At(0).Type(), recvType)` 精确判定哪些方法是“fluent 链式配置”、哪些只是普通返回值调用。

### 4.3 入口与返回类型的自动解析流程

对每个目录项 `id`：
1. 取 `Component.PageUsage`；若为空 → 标记 `kind: 'canvasRecipe'`，放进配方面板并写明官方说明（如 `dock`、`graph`），不伪装成普通子控件。
2. 把 `PageUsage` 包装成函数体并用 `go/types` 求值（其中 `m` 的类型从该目录 demo 文件中提取的 model 结构推导，或构造同类型模拟接收者）：
   - 顺链尾找最外层调用：像 `ui.Button("Hover").Hit(...).Tooltip("Hint")` 这种，链尾的 `.Tooltip` 是 `Box` 通用修饰而非控件构造器——回溯到根构造调用 `ui.Button("Hover")` 作为控件入口，其余链式调用自动拆为 `box` 属性默认值（`tooltip: "Hint"`）！
   - 根调用若是包级函数（`ui.List`、`card.View`、`tag.View`）→ 取 `types.Signature` 全部参数；若是方法调用（`m.rate.View(...)`）→ 接收者表达式 `m.rate` 的类型 `*rate.Rate` 作为 `handleType`，并在同文件 AST 中找到 `rate.New()` 赋值/初始化表达式作为默认构造器（找不到时回退为 `&pkg.Type{}` 字面量）。
3. 检查入口返回类型（`go/types`）：
   - 返回 `ui.Box`：标准控件，`tail` 链式属性直接作用在返回的 Box 上；
   - 返回结构体如 `tag.Result`：用 `go/types` 读该结构体字段——字段类型恰为 `ui.Box` 的那个字段（`Box`）作为容器 Box；其余 `bool` 导出字段（`Closed`、`Toggled`）**自动注册为 bool 事件**（条件表达式 `r.Closed`、`r.Toggled`），无需手写特殊适配；
   - 返回 `bool`（如 `ui.Drawer`/`ui.AlertDialog`/`ui.Popover`）或返回多个值：提取器在元数据中写入 `returnKind`（`box` / `structWithBox` / `boolReturn` 等），由通用代码生成器按 `returnKind` 分支输出（`_ =` 或保存局部变量）。

### 4.4 属性自动分类与递归映射（覆盖五类落点，字段 0 手写）

对入口参数、`Spec` 结构体字段、`State` 导出字段、句柄 fluent 方法、`opts ...Option` 统一用**类型 → `ValueType` + 发射模板**规则自动转换：

| 源元素（来自 AST/types） | 自动判定的 `ValueType` / 控件属性类型 | 自动发射位置与代码形式 | 标签与说明来源 |
| --- | --- | --- | --- |
| 标量 `string` 参数/字段 | `{kind:'string'}`（多行自动检测或 override） | 按所属位置：`ctor` 位置参数、`spec` 字段字面量 `Title: "..."`、`state` 构造函数 `m.X.F = ...` 或 `handle` 构造链 | 参数名 / 字段名；label 先查通用中文词典（`Title→标题` 等），再退回英文字段名；`description` 取 Go doc comment |
| `bool` | `{kind:'bool'}` | 同上（false 为默认零值时可省略生成，减少噪音；枚举默认非零的字段总是显式生成） | 字段 doc comment |
| `int/int64/float32/float64` | `{kind:'number'}` | 字面量；`float32` 加类型后缀或放入 typed 字段字面量 | 字段名/doc |
| `rune`（`int32` 别名） | `{kind:'string'}` 限 1 字符 | 生成 rune 字面量 `'@'`（转义单引号与反斜杠） | 字段名/doc |
| `gfx.Color` / `ui.Color` | `{kind:'color'}` | `ui.RGB(r, g, b)`（提取器从默认字面量解析 RGBA 初值） | 字段名/doc |
| 命名枚举类型（包内存在同类型 `const` 块） | `{kind:'enum', options:[...]}` | `options` 自动列出该类型的全部已定义常量（label 为常量名，`goExpr` 为 `包名.常量名`），代码直接写常量标识符 | 常量 doc 注释翻译/附在 label 括号里 |
| `[]string` | `{kind:'stringList'}` | `[]string{"a", "b"}`（位置参数在 Go 推断元素类型时省略 `[]string` 也可按签名决定） | 参数名/doc |
| `[]Struct`（如 `[]TableColumn`、`[]Step`、`[]Item`） | `{kind:'objectList', itemFields:[...递归生成...]}` | `[]pkg.T{ {Field: val, ...}, ... }`：递归对 `Struct` 的每个导出字段跑本表规则生成子字段 schema，子项内嵌 `func()` 闭包字段自动关联到该项的键控子槽 | 字段名/doc |
| `gfx.Icon` | `{kind:'icon'}`（内置常用图标 key 或 `goExpr`） | 内置图标表达式映射或原始表达式 | 字段名/doc |
| `func()`（字段或参数，名为 `Content/body/Footer/...`） | 内容子闭包槽 `SlotSpec` | 生成 `func() { ...槽内子控件代码... }`（空槽按签名规则传 `nil` 或空函数，取默认值参考 `pageUsage` 是否传 `nil`！） | 参数名/字段名映射槽中文名（通用词典：content/body→内容、footer→底部、headerExtra→头部右侧等） |
| `func(*MenuItems)`（菜单 body 闭包） | **菜单项集合属性 + 子菜单键控槽**（由 `MenuItems` 的 AST 方法自动派生子项编辑器） | 生成 `func(items *ui.MenuItems) { ... items.Item(...)... }` | 固定识别签名类型名 |
| 入口 `row func(ListRow)`（参数类型为 `ListRow` 结构体且含 `Box` 类型字段 `Element`） | **共享行模板槽 `row`** + 自动派生的行容器属性组 | 生成 `func(row ui.ListRow) { row.Element...; row.Element.Children(func(){ ...槽内子控件... }) }`（实际按 `ListRow` AST 确认容器调用方式） | 自动模式规则 |
| 状态上的回调字段（如 `Reorder func(rows []int, to int)`） | 若参数全为 `int/[]int/string/float64` 等内建类型 → **自动注册为 `callbackField` 事件**；否则为高级 `goExpr` | 构造函数赋一次闭包桥接到 model handler（不捕获 Box） | 字段 doc comment |
| `opts ...Option` 可变参数 | 自动扫描全包 `func Xxx(...) Option` 函数，生成多选/子参数属性 | 展开为 `ui.OptA(...), ui.OptB(...)` | Option 函数名与 doc |
| 句柄 fluent 方法（返回类型 == 接收者类型 `*T`，参数个数 ≤ 2 且无回调/复杂 IO） | 普通类型走 `target: 'handle'`（参数为单个标量时扁平化为一个布尔开关/数值/字符串属性；无参方法如 `AllowHalf()` 自动映射为 `bool` 开关！） | `NewXxxForm` 构造函数中链式拼到 `m.Handle = pkg.New().Method1(v).Method2(...)` | 方法名 + 方法 doc comment |
| 内部标识字段（类型 `gfx.ID` 或 `*gfx.Canvas` 绘制回调等） | `{kind:'goExpr'}` 且默认折叠在「高级」分类、不默认显示在首屏 | 原样 Go 表达式 | 字段名/doc |

> **关键收益**：`TableColumn` 新增字段、`PopoverSpec` 新增字段、`AlertDialogSpec` 改枚举、Viva 新加一个 `New()` + fluent 方法的子包控件——全部在上述类型规则内自动变成 Inspector 属性，TS 代码一行不改。

### 4.5 `Box` 通用属性白名单的自动校准（不靠猜，也不硬编码）

前面核实过 `base/attrcheck_dev.go`（556 行）是用命令式 `if n.Kind == kindSwitch ...` 写的检查规则，而不是静态白名单表；在 dev 构建下违规属性会触发 `panic("ui: ... does not support ...")`（`attrcheck_dev.go:506-513`），同时支持 `VIVA_ATTR_CHECK=warn` 环境变量改为只打印不中断。

利用这个特性，提取器可以**自动算出每个控件可用的 `Box` 链式属性子集**：
1. 用 AST 扫描 `base/box.go`、`base/field.go` 等文件中所有 `(b Box) Method(...) Box` 的单参数 fluent 方法，作为候选通用 Box 属性池（约百来个方法，一次提取全部得到，Viva 新增 Box 方法自动入池）。
2. 提取器附带一个 Go 子命令 `attrprobe`：为每种控件生成调用“入口 + 候选 `.Method(零值)`”的代码，在 `-tags dev` 且 `VIVA_ATTR_CHECK=warn` 下无头运行一帧，收集 stderr 中的 `VIVA_ATTR_CHECK:` 警告行，正则解析出被拒绝的属性名集合。
3. 把 `候选池 - 被拒绝集合` 写进该控件的 `meta.json` 的 `boxProps` 中。这样既做到**全量自动发现新 Box 属性**，又**100% 符合 Viva `attrcheck` 规则**，后续 Viva 改规则只需重跑提取器。所有上册属性仍会进入第 8.3 节的全量编译 + dev 运行契约测试双保险。

### 4.6 事件全自动发现（无需逐控件写 `EventSpec`）

从三处自动收集事件候选：
1. **官方示例代码印证（最高优先级、语义最准）**：解析 `Examples[].PageSnippet` / 控件源码 doc 注释代码块中的 `if <expr>` 语句——例如 rate 的 `if m.rate.Changed()`、List 示例中的 `if row, ok := m.list.Submitted(); ok`。能直接还原官方推荐的“在什么条件下响应事件”。
2. **句柄/状态方法集扫描**：`types.NewMethodSet` 中返回签名为 `bool` 或 `(..., bool)`、方法名匹配通用事件命名规则（`Clicked|DoubleClicked|Changed|Submitted|Chosen|Picked|Created|TabClicked|RowClicked|HeaderClicked|FilterClicked|LinkClicked|ActionClicked|Dismissed|Closed|Cancelled|Confirmed|Toggled|Dropped` 等通用词表，非逐控件清单）的方法自动收录为事件。
3. **返回值结构体布尔字段**：如 `tag.Result` 的 `Closed`、`Toggled`（见 4.3）。

根据方法 `types.Signature` 的返回元组自动生成 `unpack`（无需手写）：
- `() bool` → 直接 `if <expr>`；
- `(T, bool)` 且 `T` 为 `int` → `if v, ok := expr; ok`，`Sender.Index = v`；`T` 为 `string` → `Sender.Text = v`；`T` 为其他类型（如 `float64` 评分值、`mentions.Option`）→ 基本类型化转换（数值转 `float64` 填 `Value`，结构体取其主要字符串字段填 `Text`）；
- `(int, gfx.ID, bool)` → `if v, _, ok := expr; ok`，`Sender.Index = v`。
`description` 直接取方法 doc comment 的第一句。新增事件方法只要符合上述签名和命名，就会自动出现在 Events 面板里。

### 4.7 覆盖层 `metadata-overrides.json`：只写“例外补丁”，不写“全集映射”

完全无人干预的提取仍有少量机器难以判断的**业务偏好**（例如中文字段名润色、某控件默认显示哪些高级属性、List 行模板里 `m.List1Rows[row.Index]` 与 UI 属性的联动约定）。这些收敛到一个独立的覆盖文件（或少量 `.ts` 覆盖字典），**键是稳定符号 ID，值是可选补丁字段**：

```json
{
  "symbols": {
    "ui.List": {
      "titleZh": "列表",
      "syntheticProps": ["items", "itemsExpr"],
      "rowDataExprHint": "{items}[{rowIndex}]"
    },
    "ui.Button": { "propLabels": { "Label": "文本" } }
  },
  "paletteOnly": {
    "dock": { "kind": "template", "reason": "纯布局计算函数，使用 Align 停靠布局或模板落地" },
    "graph": { "kind": "template", "reason": "画布绘制配方，使用 Slot 自绘模板" }
  }
}
```

规则约束：
- 覆盖表里**只覆盖差异**：若 `overrides` 没写某字段，该字段照常由提取器生成并显示（标签用英文原名 + doc 注释提示），绝不因“没写覆盖”而丢失新属性。
- 每个覆盖项在加载时做**存在性校验**：若 Viva 升级后字段被改名或删除，扩展启动时在输出面板警告一条过时的 override key，方便及时清理，避免静默失效。

### 4.8 生成产物、缓存与在 VS Code 中的同步机制

1. **构建期产物**：提取器输出 `src/core/registry/generated/viva-meta.json`（已存在 `generated/` 目录约定），顶层包含 `vivaCommit`、源码文件 hash 列表、`entries`（116 目录项 + 自动扫描到的其他 `ui` Box 函数/子包 `New()+View` 控件）、`sharedBoxProps` 池。
2. **运行时动态实例化 `ControlSpec`**：`src/core/registry/index.ts` 不再靠手写的 `CORE_SPECS` 一一映射 `catalogIds`，而是遍历 `viva-meta.json` 的 `entries`，将每条 entry 元数据转换成现有 `ControlSpec` 结构（含 `props`、`events`、`slots`、`stateFields`）注册进内存 Map；节点 JSON 里的 `type` 用稳定符号 ID（如 `"ui.List"`、`"pkg:github.com/vivaui/viva/ui/rate.Rate"`），跨版本重提取后依然指向同一控件。
3. **离线生成、按需重跑，不在每次打开编辑器时解析 Go 源码**：正常启动/打开 webview 直接读本地 JSON，毫秒级零延迟。当用户在 VS Code 设置中配置了 Viva 本地源码路径、或执行命令 **“vivav: 重新同步 Viva 组件元数据”** 时，扩展宿主调用 Go 提取器二进制（预编译随 vsix 分发，或本地 `go run`）重新生成 JSON，完成后：
   - 若 commit/hash 未变则跳过；
   - 若变化则热刷新 `ControlSpec` 注册表与组件面板（并触发 webview 刷新元数据），弹出摘要：“检测到 Viva `6b28f1f → xxxx`：新增 2 个控件、12 个新属性、3 个废弃属性”。

---

## 5. 通用基础设施升级建议

### 5.1 扩展 `ValueType`（`src/core/registry/types.ts`）

| 新类型 | 用途 | Inspector 控件 | JSON 存储形态 |
| --- | --- | --- | --- |
| `{ kind: 'objectList'; itemFields: PropertySpec[]; labelField?: string }` | 列定义、选项对象、菜单项、步骤、时间线、标签、上传文件项等 | 可折叠行卡片 / 紧凑表格：行内编辑子字段、新增/删除/复制、上移/下移（或拖拽手柄）、勾选启用 | 对象数组，如 `[{ "title": "名称", "width": 140, "sortable": true, "align": "left" }]` |
| `{ kind: 'icon' }` | 按钮/菜单/标签/树节点图标（`gfx.Icon`） | 内置常用图标下拉（复用现有 `ICON_EXPRS`）+ 自定义 Go 表达式输入 | 字符串 key（映射 `ICON_EXPRS`）或 `{ "expr": "..." }` |
| `{ kind: 'stringPairList' }`（可并入 `objectList`） | `SplitButton` 菜单项、`TableSpec` 简单列等双字段集合 | 双列行编辑器 | `[{ "label": "...", "value": "..." }]` |

代码生成器需新增 `goLiteralOf(type, value)` 递归把 `objectList` 编码为 `[]ui.TableColumn{ {Title: "...", Width: 140, Alignment: ui.TableLeft, Sortable: true}, ... }`。枚举子字段复用现有 `enum` 的 `goExpr` 机制，因此 `Alignment` 等强类型字段可直接生成对应常量而不需要额外 import。

### 5.2 键控动态子槽（解决删除错位）

现状：`choiceDrivenSlots` 生成 `item:0`、`item:1`、`tab:0` 下标槽。一旦用户在 `objectList` 中删除第 1 项，原 `item:1` 的子控件仍挂在 `item:1` 下，但新第 1 项已经变成原来的第 2 项标题——子控件树与标题串位。

建议：
- 每个结构化子项对象带内部稳定键 `_key`（如 `"k3f9"`，序列化保留或写入 props 数组对象中）。
- 动态槽 id 改为 `item:<_key>`、`tab:<_key>`、`panel:<_key>`；删除某项时同步删除对应槽，插入新项时新建唯一槽 id。
- `choiceDrivenSlots` 扩展配置：`{ listProp: 'items', slotPrefix: 'item', labelKey: 'title', titleProp?: 'title' }`，将“集合数组长度/顺序”与“槽实例列表”做增量同步（保留仍存在 key 的槽 `layout` 与 `children`），替代目前按长度重建槽的逻辑。
- 兼容迁移：加载旧 JSON 时若无 `_key`，按当前顺序为每个已有槽补发 `_key` 并改写槽 id（仅一次性迁移，之后稳定）。

**两种多槽模式要区分清楚：**
- 每项独立内容：`Tabs`（`tab:<key>`）、`Accordion`（`item:<key>`，`AccordionItem.Content` 闭包）、`Descriptions` 自定义 `Content`、菜单 `Sub` 子菜单。使用键控动态槽。
- 所有行共享模板：`List`（`row` 槽）、`Tree`（`node` 槽）、`Table` 自定义单元格（可选增强）。只存 1 个槽，通过 `row.Index`/`i` 绑定数据。

### 5.3 `PropertySpec.dependsOn` 条件显隐

新增可选字段 `dependsOn?: { key: string; equals?: unknown; truthy?: boolean }`（支持数组以表达 AND）。例如：
- `CloseLabel` 仅在 `closable === true` 时显示；
- `minRows`/`emptyLabel` 仅在相关开关打开时显示；
- `rowWidth` 仅在横向滚动开关打开时显示。
同时 Inspector 分类顺序建议统一为：`数据绑定 → 内容/集合 → 外观 → 布局 → 行为 → 高级(Go 表达式)`，避免高级选项淹没常用项。

### 5.4 `EventSpec` 扩展与 `Sender` 增强

现有 `generate.ts:302/495` 中 `boxChain` 与 `stateMethod` 最终都是把 `expr` 原样放进 `if <expr> { ... }`（嵌套时把 `b.` 换成当前子控件变量名 `bVar`）。因此表达式写 `m.Rate1.Changed()` 本身可以工作，**真正的瓶颈是生成模板写死了单返回值布尔判断和固定 `Sender` 字段，且不支持闭包回调型事件**。

建议将 `EventSpec` 扩展为：

```ts
// trigger 保持 boxChain / stateMethod（表达式原样求值），新增 callbackField 表示闭包回调注入
trigger:
  | { kind: 'boxChain' | 'stateMethod'; expr: string }                       // b.Clicked() 或 m.Rate1.Changed()
  | { kind: 'callbackField'; expr: string };                                 // m.List1.Reorder = func(...) { ... }

// EventSpec 新增可选字段：
unpack?: {
  names: string[];      // 多返回变量名，如 ['row']、['idx', '_']；2 返回值时第 1 个为值，okName 为 ok
  okName?: string;      // 最后一个 bool 变量名，如 'ok'；有 okName 则生成 if <names>, ok := expr; ok { ... }
};
condExpr?: string;      // 替代默认 expr 的布尔条件（例如 tag.Result 生成变量 r 后用 r.Closed）
indexExpr?: string;     // Sender.Index 表达式（现有，支持引用拆包变量如 row）
textExpr?: string;      // 新增：Sender.Text 表达式（如 v 或 m.Edit1.Text()）
valueExpr?: string;     // 新增：Sender.Value 表达式（如 m.Score1Value）
```

规则示例：
- `List` 的 `submit`：`trigger: { kind: 'stateMethod', expr: 'm.List1.Submitted()' }`，`unpack: { names: ['row'], okName: 'ok' }`，`indexExpr: 'row'` → 生成 `if row, ok := m.List1.Submitted(); ok { m.List1Submit(Sender{..., Index: row}) }`。
- 三返回 `(index, id, ok)`（`buttongroup.Clicked`）：`unpack: { names: ['idx', '_'], okName: 'ok' }`，`indexExpr: 'idx'` → `if idx, _, ok := ...; ok { ... }`。
- `tag` 的 `closed`：`condExpr: 'r.Closed'`（由 `ControlSpec` 的非 Box 返回值解包逻辑定义结果变量名 `r`）。
- `List` 的 `reorder`：`trigger: { kind: 'callbackField', expr: 'm.List1.Reorder = func(rows []int, to int) { m.List1Reorder(rows, to) }' }`，在 `NewXxxForm` 中输出，并在 `xxx.go` 生成 `func (m *MainForm) List1Reorder(rows []int, to int)` 骨架。

`Sender` 结构体向后兼容地新增两个字段（现有 `buildSenderCall` 使用字段名键值初始化，旧代码完全兼容；`xxx.go` 的方法签名不变）：

```go
type Sender struct {
	Name   string
	ID     ui.Identity
	Label  string
	Bounds ui.Rect
	Mods   ui.Modifiers
	Index  int
	Text   string  // 文本类事件载荷（如 Autocomplete 选中项、输入框当前文本 m.Edit1.Text()）
	Value  float64 // 数值类事件载荷（如评分值、数字输入框值）
}
```
```

文本输入框事件增强：`TextField` 的 `change`/`submit` 支持把 `m.<handleField>.Text()` 填进 `Sender.Text`（用户不用再自己查字段名），同时在 handler 顶部保留已有别名代码 `Edit1 := m.Edit1`（现有 `controlStubBodyPrefix` 逻辑）。

### 5.5 `Box` 通用链式属性扩充候选（白名单内）

以下 `Box` 方法已在 Viva `base/box.go` 等源码中确认存在，可作为全控件共享属性补充；但 Viva 的 `attrcheck` 对“哪些控件允许哪些链式属性”有严格限制（例如文本控件与容器的可用属性集不同），**任何新增 Box 属性必须加入全量 116 契约编译测试并跑 `viva vet` / `attrcheck` dev 构建验证后才允许上架**：

- 尺寸约束：`MinWidth/MaxWidth/MinHeight/MaxHeight`（已有 MinWidth 方法确认，`base/box.go:163-166`）
- 外边距细分：`MarginTop/MarginBottom/MarginLeft/MarginRight`（需先核对 `box.go` 具体方法名与 attrcheck 规则，或用现有 `Margin`/`PadSides` 系列）
- 阴影与层级：`Shadow`、鼠标光标 `Cursor`、键盘焦点 `TabStop(bool)`（`base/color.go:54` 已确认 `TabStop`）
- 提示方向：`TooltipOn(ui.TooltipTop | TooltipBottom | TooltipLeft | TooltipRight)`（配合已有 `Tooltip`）

---

## 6. 官网 116 组件逐项精细化清单

说明：
- **本表性质**：表中“建议精细属性 / 建议事件”列描述的是各控件应当呈现给用户的**目标能力基准**。实现时它们绝大多数由第 4 节提取器从 Viva 源码与 `internal/componentdemo` 自动产出；表中的业务描述用于①核对自动提取是否齐全（作为契约测试断言参考），②提炼少数需要写进 `metadata-overrides.json` 的合成属性/语义提示，**不用于逐行手写 `ControlSpec`**。
- **当前状态**：`真适配` = 拖出来就是对应控件且核心绑定可用；`桩/简化` = 映射到对应 Go 函数但内容写死或关键参数/事件缺失；`回退Card` = 在「按文档分组」面板里目前拖出的是 Card 卡片模板（`index.ts:89` fallback），优先消除。
- 所有 Go 字段名、方法名、包构造器均从本地 Viva 源码 AST 与源码注释逐项核实；枚举的 `goExpr` 值使用带包名的常量（如 `ui.StatusDanger`、`steps.Process`），由 `_form.go` 的 `ImportSpec` 自动导入对应子包。
- **优先级**：P0 = 第一批核心补齐（主力数据/表单控件 + 关键交互属性）；P1 = 第二批高频子包与弹层控件（同时消除大多数回退 Card）；P2 = 复杂状态/画布配方/非独立控件的模板化方案。

### 6.1 Basic（基础，9 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `button` | 按钮 | 真适配 | `ui.Button(Label)` + `.Variant`（9 种主题色）、尺寸档位、`.Loading`、`.Disabled`、`FontSize` 均已支持；可补通用 `Tooltip` 与快捷方式说明 | 已有 Click（`b.Clicked()`）、DoubleClick（`b.DoubleClicked()`） | 已完成 |
| `button-group` | 按钮组 | 回退Card | `buttongroup.New()` 存 model 句柄字段（已核实 `buttongroup.go:79`），构造函数一次性链式 `Item(id, label)`（用 `objectList` 管理按钮项：label、id 序号、disabled）、`Horizontal()/Vertical()`、`Outline()/Ghost()/Link()/Secondary()/Danger()`、`Variant(...)`、`Selected(index)`、`Disabled()`；`.View(label)` | 句柄事件 `(*Group).Clicked() (index int, id gfx.ID, ok bool)` → 解包 `index` 填 `Sender.Index`（`xxx.go` 不引入 gfx） | P1 |
| `expandable-text` | 可展开文本 | 回退Card | `ui/typography` 句柄 `.View(value, typography.Spec{Rows int, Expandable bool, Copyable bool, Muted bool, Labels ...})`；属性：文本 `value`、`Rows`（折叠行数）、`Expandable`、`Copyable`、`Muted` | 无专用 bool 事件（展开/复制由组件内部处理） | P2 |
| `icon-hover` | 悬停图标 | 回退Card | 非独立控件：Viva 提供 `BindIconHover` 悬停绑定辅助。做成“悬停变色图标”预设（`Box` + `Icon` 链式悬停态或包装配方），暴露普通颜色、悬停颜色、图标选择、尺寸属性 | `b.Clicked()`（可选点击） | P2（预设/模板） |
| `kbd` | 键帽 | 真适配 | `ui.Kbd(keys ...string)`：将单键字符串改为 `stringList` 多键帽数组（如 `['Ctrl','K']`），生成 `ui.Kbd("Ctrl", "K")`；补字号/颜色通用属性 | 纯展示，通用 click（可选） | P2 |
| `split-button` | 分离按钮 | 桩/简化 | `ui.SplitButton(ui.SplitButtonSpec{...})`（9 字段全核实）：开放 `Label`、`MenuLabel`、`Hint`、`MenuHint`、`TriggerWidth`、`Open`（绑定 `openField` bool 字段）、`Icon`（icon 类型）；菜单内容需配 `ui.Menu` 或说明如何与菜单模板配合 | 主按钮 `b.Clicked()`、展开/关闭 `b.Dismissed()`（白名单核对后） | P1 |
| `toggle` | 切换按钮 | 真适配 | 已绑定 `*bool` + Label + Variant + Disabled；补 `Size` 通用尺寸 | 已有 change/click（Viva 规则：先读 `Clicked()`/`Changed()` 再读 `*value`，现有生成顺序满足） | 已完成 |
| `toggle-group` | 切换组 | 回退Card | `togglegroup.New()` 存 model 句柄（`togglegroup.go:77`）；构造函数链式 `Items(labels ...string)`（`stringList`）、互斥配置 `Single(*int)` / `Multiple([]bool)`（用 `mode` 属性 + `dependsOn` 控制）、`Active(index)`、`Disable(index)`、`Outline()`、`Vertical()`、`Small()/Large()`、`Spacing(f32)`、`SizeToFit()`；`.View(label)` | 单选模式下比对选中索引字段变化触发 `change`（或生成包装变量比对） | P1 |
| `typography` | 文字排版 | 真适配 | 当前 `typography` 映射到 `ui.Text`（而 `ui.Paragraph(Value, MaxLines)` 另在 CORE_SPECS 中）。补 `MaxLines` 属性（映射到 `ui.Paragraph` 或 Box 行数限制方法，白名单核对）、行高属性 | 通用 click | P1 |

### 6.2 Forms（表单与输入，34 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `autocomplete` | 自动补全 | 回退Card | `autocomplete.New()` 存 model 句柄字段，`.View(m.<fieldHandle>, label, placeholder, autocomplete.Spec{Options []string, MaxRows int})`；`Options` 用 `stringList`、`MaxRows` 数值、`Placeholder`/`Label` 字符串、关联的 `ui.Field` 绑定字段名 | 句柄事件 `Chosen() (string, bool)` → `if v, ok := m.<Handle>.Chosen(); ok` 时把 `v` 填 `Sender.Text` | P1 |
| `checkbox` | 复选框 | 真适配 | 已绑定 `*bool`、Label、Disabled；可补半选/不确定态（若 Box 链式支持则经白名单核对后加） | 已有 change/click（注意先读事件再读 `*bool`） | 已完成 |
| `code-diff` | 差异对比 | 回退Card | `codeeditor.DiffView(label, diff *codeeditor.Diff)`：`codeeditor.Diff` 复杂状态对象，建议属性：原始/修改文本绑定表达式（生成构造初始化代码）、只读外观、宽高通用属性 | 展示型为主，按 `Diff` 回调字段核对后扩展 | P2 |
| `code-editor` | 代码编辑器 | 回退Card | `codeeditor.View(label, editor *codeeditor.Editor)`：model 字段存 `*codeeditor.Editor` 并在构造函数创建；属性暴露初始代码文本（`m.<handle>.SetText(...)` 类方法以源码为准）、只读开关、字号 | 文本变更通过编辑器状态方法读取（核对后上架） | P2 |
| `code-merge` | 三方合并 | 回退Card | `codeeditor.MergeView(label, merge *codeeditor.Merge)`：三方版本文本 model 字段初始化模板 + 只读/尺寸属性 | 冲突处理进度查询（高级） | P2 |
| `color-picker` | 颜色选择器 | 真适配 | `ui.ColorPicker(state, color *Color, label, opts...)`：补 `ColorPickerState.Summary`（摘要文本）、`Bound` 绑定状态与 `ui.WithID` 选项 | `b.Changed()`（颜色变化，白名单核对后上架） | P2 |
| `color-swatch` | 颜色块 | 真适配 | `ui.ColorSwatch(Color, selected, Label)`：颜色、选中态、标签已有，补 `Disabled` 外观态 | click | P2 |
| `combobox` | 组合框 | 真适配 | 已支持 `choices`（`stringList`）、`bindField`、Label；补输入选项（`ui.MaxLength` 等 Option）与 `label` 位置优化（Combobox 第 4 参是 Label，第 2 参是占位） | 现有 `b.Changed()`；补 `b.Created() (string, bool)`（用户新建输入项，`Sender.Text` 携带文本） | P1 |
| `date-picker` | 日期选择 | 回退Card | `datepicker.New()` 存 model 句柄；model 加 `time.Time` 字段；`.View(label, &m.<dateField>)`；构造函数链式 `.Placeholder(text)`、`.Layout(layout)`（如 `"2006-01-02"`）、`.FirstWeekday(time.Sunday)`（星期枚举映射 `time.Weekday` 常量，`_form.go` import `time`）；`Min/Max` 字符串日期属性生成 `time.Date(y, m, d, 0,0,0,0, time.Local)` | `(*DatePicker).Changed() bool`；`Sender.Text` 填格式化结果（或 handler 注释提示 `m.<dateField>.Format("2006-01-02")`） | P1 |
| `field` | 字段 | 真适配 | `ui.FormField(state, Label)` 共享 `FormField` 规格；开放 `FormFieldState` 全部 9 字段：`Label`、`Description`、`Error`、`Message`、`Invalid`、`Required`、`Orientation`（`field.Orientation` 枚举）、`For`（关联控件 `nodeRef` → 目标控件 ID）、`Palette`（goExpr） | 聚焦/值事件由槽内子输入控件自身配置 | P1 |
| `form` | 表单 | 真适配 | 与 `field` 共用 `viva.ui.FormField`（`catalogIds: ['form','field']`）；建议为 `form` 提供独立“表单容器”预设：纵向 Column + 统一 Gap/Padding + 多个 FormField 子项一键添加，避免与单个字段标签容器概念混淆 | 子控件事件；表单级提交可给提交按钮绑定 submit handler | P1（拆预设/细分说明） |
| `input` | 输入框 | 真适配 | 已基于 `*ui.Field` 句柄支持 Text/Placeholder/Disabled/ReadOnly/Secure/Mono/TextAlign；补 `opts ...Option`：`ui.MaxLength(n)`、`ui.SelectAllOnFocus()`、`ui.ShowCount()`，以及 Box 链式 `.Warning(bool)`（已核实 `base/field.go:230`） | 已有 change/submit；补 `change`/`submit` 自动填 `Sender.Text = m.<handle>.Text()`，用户无需查字段名 | P0（补 Options 和 Sender.Text） |
| `input-group` | 输入组 | 回退Card | `inputgroup.New(m.<fieldHandle>)` 存句柄（签名已核实 `inputgroup.go:74`）；构造函数链式 `Prefix(text)`、`Suffix(text)`、`BlockStart(text)`、`BlockEnd(text)`、`BlockKbd(text)`、`Icon(icon)`、`Placeholder(text)`、`Small()`、`Multiline()`、`ReadOnly()`、`Warning(bool)`、`DisableAction()`；`.View(label)` | 句柄事件 `ActionClicked() bool`（点击右侧动作块） | P1 |
| `input-number` | 数字输入 | 回退Card | `inputnumber.New()`（已核实 `inputnumber.go:73`）存句柄；model 加 `float64` 绑定字段；`.View(label, &m.<numField>)`；构造函数链式 `Min(f64)`、`Max(f64)`、`Step(f64)`、`Precision(int)`、`Placeholder(text)`、`Editable()`、`ReadOnly()`、`ButtonLabels(dec, inc)` | `Changed() bool`；`Sender.Value` 填 `m.<numField>` | P1 |
| `input-otp` | 验证码输入 | 回退Card | `inputotp.New()` 返回 `*inputotp.State`（默认 6 位数字过滤），存 model 字段；构造函数链式 `Slots(int)`、`GroupSize(int)`、`Value(string)` 初值、`Filter(...)`（Digits/Letters 等子包常量枚举）、`ShowCaret()`、`Invalid()`、`ReadOnly()`、`Disabled()`；`.View(label)` | 句柄 `Clicked() bool`；完成/变化事件可通过生成代码缓存比对 `Value`（或 handler 读取状态字符串） | P2 |
| `input-tag` | 标签输入 | 回退Card | `inputtag.New()` 存句柄；model 加 `[]string` 切片字段（初值 `stringList`）；`inputtag.Spec{Placeholder, Separator rune, NoSeparator, MaxTags, AllowDuplicates, Validate func(string) bool, Disabled, RemoveLabel}`：`MaxTags/Placeholder/AllowDuplicates/Disabled/RemoveLabel/NoSeparator` 标量化，`Separator` 单字符转 rune，`Validate` 走高级 `goExpr` | 切片长度/内容变化检测（生成比对代码）或高级回调 | P1 |
| `label` | 字段标签 | 真适配 | 当前映射 `ui.Text`；补字号/粗体/颜色/文本对齐（已有部分），以及 `nodeRef` 关联说明属性（若 Viva 标签有 `For` 修饰则绑定目标 ID） | 通用 click | P2 |
| `mentions` | 提及 | 回退Card | `mentions.New()` 存句柄；`.View(field, label, placeholder, mentions.Spec{Options []mentions.Option{Label, Detail}, Trigger rune, MaxRows int, Empty string, NoSuffix bool})`；`Options` 用 `objectList`（Label/Detail），`Trigger` 单字符（默认 `@`） | `Chosen() (mentions.Option, bool)` → 解包 `opt` 后把 `opt.Label` 填 `Sender.Text` | P2 |
| `multi-select` | 多选 | 回退Card | `multiselect.New(&m.<MultiSelectState>)` 存 `*multiselect.Picker` 句柄；`.View(multiselect.Spec{Label, Placeholder, EmptyLabel, CreatePrefix string, MaxRows int, Invalid bool, Options/Removes gfx.Scope})`；属性：Label、Placeholder、EmptyLabel、CreatePrefix、MaxRows、Invalid、初始选中项 | 通过 `MultiSelectState` 选中集合变化检测生成 `change` 事件 | P2 |
| `native-select` | 原生选择器 | 真适配 | 映射 `viva.ui.Select`（官网 Native Select 原生下拉外观）：若与默认 Select 渲染不同，拆独立适配或 preset 指定原生外观参数；共享 `choices`、`bindField`、Disabled | 复用 Select：`b.Changed()`、`b.Picked() (int, bool)` | P1（确认外观差异） |
| `questionnaire` | 问卷 | 回退Card | `questionnaire.State` 句柄（构造函数创建）链式 `Title(text)`、`Description(text)`、`Progress(text)`、`Single()/Multiple()`、`Detail(description, shortcut)`、`Invalid()`、`DisableChoice()`、`DisableContinue()`；`.View(label)` | 步进与选项状态通过 `State` 查询或回调字段核对后接入 | P2 |
| `radio-group` | 单选组 | 真适配 | 目前只是 `ui.RadioGroup()` 容器，内部 `ui.Radio` 需手动保持 `bindField` 一致。补：① 容器 `choices` 属性一键生成一组 `ui.Radio(&m.<bind>, "val", "标签")`（并写入同一 `bindField`）；② 检查提示防止组内子 Radio 绑定不同字段 | 组级 `change`（监听共享绑定值变化）或各子 Radio 自身 click | P1 |
| `rate` | 评分 | 回退Card | `rate.New()`（已核实 `rate.go:112`）存 model 句柄；model 加 `float32` 字段；`.View(label, &m.<scoreField>)`；构造函数链式 `Count(int)`、`AllowHalf()`、`KeepScore()`、`ReadOnly()`、`Editable()`、`Size(f32)`、`Color(gfx.Color)`（生成 `ui.RGB(...)`） | 句柄事件 `Changed() bool`；`Sender.Value` 填 `float64(m.<scoreField>)` | P1 |
| `segmented-control` | 分段控件 | 真适配 | 映射 `ui.Choice(&m.bind, choices, labelFn)`：补 `choices` 编辑器与选中初值选择下拉（从 choices 里选初始项，替代手输字符串） | 现有 `b.Changed()`；补 `b.Picked()`/`b.ChosenIndex()`（白名单核对后） | P1 |
| `select` | 选择器 | 真适配 | `ui.Select(&m.bind, choices, labelFn, opts...)`：初值改为从 `choices` 下拉选择；补 `opts` 多选（`ui.SelectAllOnFocus` 等） | 现有 `b.Changed()`；补 `b.Picked() (int, bool)`（点选具体项，`Sender.Index` 为选项下标） | P0 |
| `select-groups` | 分组选择器 | 真适配 | 与 `select` 同映射，需补分组 Option：已核实 `base.SelectGroup{Label string, From int}`（Label 组名，From 该组起始选项下标）→ 用 `objectList`（Label、From）编辑分组，生成 `ui.SelectGroups([]ui.SelectGroup{{Label: "...", From: 0}, ...})` 放入 `opts` | 同 Select：`b.Changed()` + `b.Picked()` | P1 |
| `single-select` | 单选选择器 | 真适配 | 与 `select` 同映射（单选语义与 Select 一致）：补初值下拉与 `opts` 配置；若官网演示为列表式单选外观，提供外观 Variant 预设 | 同 Select：`b.Changed()` + `b.Picked()` | P1（确认外观差异） |
| `slider` | 滑块 | 桩/简化 | `ui.Slider(state)` + Box 链式 `.Range(min, max)`（`base/slider.go:154`）、`.Step(step)`（:163）；属性：`value` 初值（写 `SliderState.Value`）、`min`、`max`、`step`、刻度值文本 `Text`（无障碍读数格式化） | `b.Changed() bool`（`base/slider.go:175` 已核实）→ handler 注释提示读 `m.<state>.Value` | P0 |
| `slider-marks` | 滑块刻度 | 桩/简化 | 共享 `viva.ui.Slider`：增加 `marks` `objectList` 属性（`SliderMark{Value float32, Label string}`，`base/slider.go:121`），生成 `.Marks([]ui.SliderMark{...})`（`base/slider.go:136` 已核实）；`slider-marks` 目录项预设带示例刻度 | `b.Changed() bool` | P0 |
| `switch` | 开关 | 真适配 | 已绑定 `*bool`、Label、Disabled；可补开启/关闭颜色（白名单核对） | 已有 change/click | 已完成 |
| `textarea` | 多行文本 | 真适配 | 同 Input（基于 `*ui.Field`）：补 `MaxLength`/`ShowCount`（以 TextArea opts 支持为准）、`.Warning(bool)` | change（自动填 `Sender.Text`）、submit（按配置） | P0 |
| `time-picker` | 时间选择 | 回退Card | `timepicker.New()` 存句柄；model 加 `timepicker.Value` 字段（字段全内建：`Hour, Minute, Second int; Valid bool`）；`.View(label, &m.<timeField>)`；构造函数链式 `MinuteStep(int)`、`SecondStep(int)`、`Seconds()`、`Placeholder(string)`、`Units(h, m, s string)` | `Changed() bool`；`Sender.Text` 填 `HH:MM:SS` 或 handler 读 `m.<timeField>.Hour/Minute/Second` | P1 |
| `transfer` | 穿梭框 | 回退Card | `transfer.New()`（已核实 `transfer.go:85`）存句柄；`transfer.Spec{Items []transfer.Item{Title string, Target bool, Checked bool, Disabled bool}, Titles [2]string, Height float32, MoveLabels [2]string}`：`Items` 用 `objectList`（Title/Target/Checked/Disabled），`Titles` 左右标题两个输入框，`Height`、`MoveLabels` | `Changed() bool` | P2 |
| `upload` | 上传 | 回退Card | `upload.New()`（已核实 `upload.go:144`）存句柄；`upload.Spec{Items []upload.Item{Name, Size, Status, Progress, Error}, Title, Hint, Choose, AcceptName, RemoveLabel, RetryLabel string, Accept []string, Multiple, Disabled bool, Limit int}`：文案/开关/数值开放，`Items` 用 `objectList` 做设计态与初值，`Accept` 用 `stringList` | 上传项选择/移除事件按 upload 句柄方法核对后接入 | P2 |

### 6.3 Data Display（数据展示，32 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `accordion` | 折叠组 | 真适配 | 升级为 `objectList` 编辑面板数组：`AccordionItem{Title, Extra, Disabled, NoIcon}` + `Content func()` 闭包绑定键控槽 `item:<key>`；`AccordionState` 字段：`Multiple`（多开）、`Disabled`、`Open []bool`（由各项初值生成）、`Style`（`ui.AccordionStyle` 枚举）、`Borderless`、`IconRight` | 展开状态变化检测（比对 `Open` 或项状态） | P1（键控槽与 objectList） |
| `attachment` | 附件 | 回退Card | `attachment.New()` 返回 `*attachment.Card`（已核实 `attachment.go:105`）存句柄；构造函数链式 `Title(value)`、`Meta(value)`、`Small()/ExtraSmall()/Vertical()`、`Idle()/Uploading(p)/Processing()/Done()/Failed()`（`state` 枚举映射互斥方法）、`Progress(f32)`、`Icon(icon)`、`Image()`、`Disabled()`；`.View(label)` | 句柄 `Clicked() bool`（或 View 返回 Box 的 `b.Clicked()`，按 attrcheck 验证后统一） | P2 |
| `avatar` | 头像 | 回退Card | `avatar.New()` 返回 `*avatar.State`（已核实 `avatar.go:71`）存句柄；链式 `Initials(value)`、`Name(value)`、`Size(...)`（尺寸枚举）、`Diameter(f32)`、`Tint(color)`（`ui.RGB`）、`Online()/Offline()/Busy()`、`Status(...)`；`.View(label)` | 纯展示（无内置点击事件；外层可点容器可包 click） | P1 |
| `avatar-editor` | 头像裁切 | 回退Card | `ui/avatareditor` `Editor` 结构体字段已核实 15 个：`AspectRatio`、`MinZoom`、`MaxZoom`、`MaxStageSize`、`Circular`、`Backdrop` 颜色、`Loading`、`Error`、`Bitmap` 位图表达式，构造一次存 model 字段 | `Clicked(id gfx.ID) bool`（确认/取消等按钮 ID 点击，映射按钮枚举属性） | P2 |
| `badge` | 徽章 | 真适配 | `ui.Badge(Label)`：补颜色 Variant（核对 Badge 支持的链式修饰白名单）、圆角、字号 | 通用 click | P2 |
| `bubble` | 对话气泡 | 真适配 | `ui.Bubble(text, variant)`：补 `variant` 枚举（已核实 5 值：`ui.BubblePrimary/BubbleSecondary/BubbleMuted/BubbleTinted/BubbleOutline`，`ui/bubble.go:13`），以及文本颜色、最大宽度 | 通用 click、文本链接 `b.LinkClicked() (int, bool)`（若气泡内支持链接） | P1 |
| `calendar` | 日历 | 回退Card | `calendar.View(label, calendar *calendar.State)`：`State.Options`（`components.CalendarOptions`）承载月份/选中日/可选范围等，展开核对字段后做成日期/整数属性；`Direction` 枚举 | `State.Clicked(id gfx.ID) bool`（需将命中 ID 换算为日期或通过 State 选中日期字段读取） | P2 |
| `carousel` | 轮播 | 回退Card | `carousel.State` 15 字段：`Orientation`、`Direction`、`ItemCount`、`Index`、`PreviousLabel`/`NextLabel`、`Disabled`；`Draw` 与输入回调在构造函数绑定；建议同时提供“多页内容槽轮播”模板（`item` 槽按 `Index` 切换渲染）便于拖拽各页内容 | `State.Clicked(id gfx.ID) bool`（上一页/下一页 ID） | P2 |
| `chart` | 图表容器 | 回退Card | `chart.ContainerView(label, container *chart.Container)`：图表容器包装画布/坐标系配置，建议做成 `chart` 系列共享的图表数据/标题/图例属性模板 | 图表指针回调（高级） | P2 |
| `chart-area` | 面积图 | 回退Card | `chart.View(label, chart *chart.AreaChartView)`：`AreaChartView` 数据序列用数值数组属性编辑（`values` 数组 + 颜色 + 标签），在构造函数生成数据序列并赋给 View 字段 | 数据点命中/hover（核对 View 回调字段后桥接） | P2 |
| `chart-bar` | 柱状图 | 回退Card | `chart.Bar(label, chart *chart.BarChartView)`：同上，提供类别标签 `stringList` + 数值系列 `values` 编辑，构造初始化 BarChartView | 柱条点击（核对回调字段后桥接） | P2 |
| `chart-downsample` | 图表降采样 | 非控件（工具） | `chart-downsample` 是图表降采样算法工具，AST 中入口复用了 `AreaChartView`。**不应作为独立控件出现在拖拽面板**：建议从文档可拖面板移入“图表属性 → 数据降采样开关与阈值”或标记为非控件说明 | 无 | P2（清理面板误导项） |
| `collapsible` | 折叠面板 | 真适配 | 已支持 `ui.Collapsible(&m.state, title, content)`：`CollapsibleState{Open, Disabled}` 补 `open` 初值编辑与标题样式属性 | 标题点击 `b.Clicked()` / Open 变化 | P1 |
| `comment` | 评论 | 回退Card | `comment.View(comment.Spec{Avatar *avatar.State, Author, Time, Content string, Actions func(), Replies func()})`：`Author/Time/Content` 文本属性，`Avatar` 绑定可选头像句柄字段；**两个可选子槽**：`actions`（操作按钮）与 `replies`（回复区，可再拖入 Comment） | 子槽内按钮 click 事件 | P2 |
| `descriptions` | 详情列表 | 回退Card | `descriptions.View(label, descriptions.Spec{Title, Items []descriptions.Item{Label, Value string, Content func(), Span int}, Columns int, Bordered, Vertical bool, Size descriptions.Size, LabelWidth float32})`：`Items` 用 `objectList`（Label/Value/Span），需要自定义内容时用键控槽 `desc:<key>` 闭包 | 子槽控件事件（若有） | P1 |
| `graph` | 图谱 | 回退Card（画布配方） | `components.PaintGraph(canvas, theme, bounds, sim, nodes, state, options)` 是画布绘制函数而非 `ui.Box`。做成 `slotRecipe`/画布模板：model 持有 `GraphSim`、`[]GraphNode`、`GraphState` 并在构造函数初始化，Slot 绘制函数调用 `PaintGraph`；属性暴露节点列表、半径、力导参数 | 通过自绘 Slot 的指针回调（高级） | P2（画布模板） |
| `image-preview` | 图片预览 | 回退Card | `imagepreview.Preview` 句柄 `.View(imagepreview.Spec{Bitmap gfx.Bitmap, Title string, Width, Height float32, Labels [4]string})`：属性 `Bitmap` 绑定表达式（或图片加载代码生成）、`Title`、`Width/Height`、`Labels` 按钮文案 | 预览窗按钮/关闭通过 `Labels` 对应状态（高级核对） | P2 |
| `image-view` | 图像视图 | 回退Card | `ui/image` 的 `image.View(label, image *image.State)`：`image.State` 导出字段为输入事件回调（Pointer/Key/Scroll），位图内容绑定方式需按 `ui/image` 源码补充说明；也可直接引导用户使用已有 `viva.ui.Image` 原语 | `State.Clicked() bool`（已核实 digest） | P2 |
| `indicator` | 角标 | 回退Card | 入口已核实为 `indicator.View(label, indicator.Spec{...}, child func())`（`ui/indicator/indicator.go:80`）：`Spec` 5 字段 `Count int`（数量）、`Max int`（封顶显示，默认 99）、`ShowZero bool`、`Dot bool`（纯圆点）、`Status ui.Status`（颜色枚举）；**子槽 `content`** 对应 `child` 闭包（放头像/图标/按钮） | 由 `content` 槽内子控件提供 click 等事件 | P1（带子内容槽） |
| `item` | 列表行 | 真适配 | 当前映射到行容器预设（`specs.ts:155`）：建议提供“标准列表行”富预设属性：左侧图标/头像开关、主标题、副标题、右侧箭头/开关配件开关与对应可选子槽 | click、doubleClick | P1 |
| `list` | 列表 | 桩/简化 | **完整专项方案见第 3 节**：`items` 数组数据 + `itemsExpr` 数据源表达式 + 共享行模板槽 `row`（`row.Element.PadX/Gap/Items/Background` 可配，行内控件可 `bindRowData` 绑定行数据）；`ListState` 开放 `NoTypeahead`、`RowWidth`、`Key`、`Label`、`Header`（分组头）、`Selection`（多选） | `change`（`m.List1.Changed()`）、`submit`（`m.List1.Submitted() (int, bool)` → `Index`）、`reorder`（`ListState.Reorder` 回调桥接，参数 `rows []int, to int`）、行模板内子控件事件（`Sender.Index = row.Index`） | **P0（最高优先）** |
| `markdown` | Markdown | 回退Card | `markdown.View(label, state *markdown.State)`：`State` 11 字段中用户关心 `Source string`（markdown 文本，支持固定文本或 `m.mdText` 表达式）、`Look`/`Style`（外观样式 goExpr/枚举）、`Offset` 初值；其余回调由包默认初始化 | 链接点击（核对 `markdown` 链接回调字段后桥接） | P2 |
| `marker` | 标记 | 回退Card | `marker.View(label, marker *marker.State)`：`State` 无导出字段，属于图形标记绘制组件（画布/图表内标点），建议做成自绘标记模板而非独立浮空控件，暴露颜色/形状/位置表达式属性 | 指针回调（若源码支持） | P2 |
| `message` | 消息 | 回退Card | `message.View(label, message message.Row)`：按源码展开 `Row` 字段（作者/内容/头像/时间/状态）做属性绑定，支持自定义尾部操作按钮子槽 | 行内操作按钮 click | P2 |
| `message-scroller` | 消息滚动区 | 回退Card | `messagescroller.State`：`EarlierLabel/LaterLabel/ScrollbarLabel` 文案、`Content func()`（**子槽 `content` 放消息列表**）、`OnScroll`/`OnJump` 回调在构造函数桥接；属性：初始位置、自动跟随底部 | `OnJump(direction, offset)` 桥接为 handler（参数转基本类型或索引常量） | P2 |
| `metric-card` | 指标卡 | 回退Card | `metriccard.View(label, metriccard.Metric)`：按源码展开 `Metric` 字段（通常为标题、数值、前缀/后缀、趋势涨跌、说明文字）做标量/表达式属性 | 卡片 click | P2 |
| `statistic` | 统计数值 | 回退Card | `statistic.New()`（已核实 `statistic.go:62`）存句柄；`.View(statistic.Spec{Title string, Value float64, Precision int, Group bool, GroupSeparator rune, Prefix, Suffix string, Status ui.Status, ValueSize float32})` 9 字段全部可做标量/枚举属性，`Value` 支持 `goExpr` 绑定模型数值 | 纯展示，可选通用 click | P1 |
| `table` | 表格 | 桩/简化 | `TableSpec` 22 字段开放：`Columns` 用 `objectList` 编辑 `TableColumn{Title, Width, Alignment 枚举, Sortable, Filterable, Filtered, Inset, EndInset}`；`Striped`、`FitHeadings`、`RowHeight`、`FontSize`、`CellPadding`、`FrozenColumns`、`HeaderTooltips`（`stringList`）、`Checkboxes` 及标签字段；数据继续用 model `Rows` 切片并支持 `objectList` 编辑初值二维行 | `b.RowClicked() (int, bool)`（行点击，`Index`）、`b.HeaderClicked() (int, bool)`（列头点击，`Index`）、`b.FilterClicked() (int, bool)`、`m.<state>.Changed()`（选中变化）、`m.<state>.Sort()`（排序变化，解包列号与升降序填 `Index`/`Text`） | **P0** |
| `tag` | 标签 | 回退Card | `tag.View(label, tag.Spec{Status ui.Status, Icon, Outlined, Size tag.Size (Default/Small/Large), Closable, CloseLabel, Checkable, Checked})`：返回 `tag.Result{Box, Closed, Toggled}` 而非 Box，生成器需解包 `r := tag.View(...)` 后用 `r.Box` 作为容器 Box 继续链式修饰 | `r.Closed`（关闭按钮点击，条件型事件）、`r.Toggled`（Checkable 切换点击） | P1（支持非 Box 返回值解包） |
| `timeline` | 时间线 | 回退Card | `timeline.View(label, timeline.Spec{Items []timeline.Item{Title, Description, Label, Tone}, Pending string, LabelWidth float32})`：`Items` 用 `objectList`（Title/Description/Label/Tone 枚举 `timeline.Default` 等），`Pending` 文本、`LabelWidth` 数值 | 纯展示（可选通用 click） | P1 |
| `tree` | 树 | 桩/简化 | 双层模式：① 简单模式 `nodes` 用 `objectList`（`label`、`depth`、`expanded`、`disabled`）生成 `TreeState.Node = func(i int) ui.TreeNode{...}` 与 `Label` 闭包；② 高级 `nodesExpr` 表达式。`TreeState` 属性：`RowHeight`、`Indent`、`SelectedColor`、`SelectedForeground`、`Selectable`/`CanDrop`（高级表达式） | `Chosen() (int, bool)`（选中，`Index`）、`Toggled() (int, bool)`（展开/折叠，`Index`）、`Dropped() (TreeMove, bool)`（拖拽放置，桥接或 handler 内读 `TreeMove` 字段） | **P0** |
| `tree-navigation` | 树导航 | 回退Card | 非独立控件：是键盘树导航辅助函数 `ui.NavigateTree(items []TreeNavigationItem, current int, key, pageRows)`。提供“键盘可导航树模板”（基于 `ui.Tree` 包装）并说明用途，不单独伪装成树控件 | 使用 `ui.Tree` 的 Chosen/Toggled | P2（模板/说明） |

### 6.4 Feedback（反馈与状态，9 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `alert` | 提示条 | 回退Card | `alert.New()`（已核实 `alert.go:109`）存句柄；`.View(alert.Spec{Status ui.Status, Title, Description, NoIcon, Action, Closable, Banner, CloseLabel, Icon})`：Status 枚举（`ui.StatusDefault/Success/Warning/Danger` 等）、Title、Description、Action（非空显示动作按钮）、Closable、Banner、NoIcon、CloseLabel（`dependsOn: Closable`） | 句柄事件 `ActionClicked() bool`（动作按钮）、`Closed() bool`（关闭按钮） | P1 |
| `empty` | 空状态 | 回退Card | `empty.View(empty.Spec{Icon gfx.Icon, Boxed bool, Title, Description string}, actions func())`：Title、Description、Icon、Boxed 属性 + **子槽 `actions`**（放操作按钮，可空闭包用 `nil` 或空函数按源码约定） | 子槽按钮 click 事件 | P1 |
| `progress` | 进度条 | 真适配 | `ui.Progress(fraction)` + `.Circle()`（`base/leaves.go:62` 与 `specs.ts:519` 已核实可用）：补高度/颜色微调（白名单核对） | 一般无（展示型） | 已完成 |
| `progress-ring` | 环形进度 | 真适配 | 与 Progress 共享规格，预设 `circle: true` 已能生成 `.Circle()`：补尺寸与颜色属性 | 一般无 | 已完成 |
| `result` | 结果页 | 回退Card | `result.View(result.Spec{Status ui.Status, Icon gfx.Icon, Title, Description string}, actions func())`：Status 状态枚举（成功/失败/警告等）、Title、Description + **子槽 `actions`** | 子槽按钮 click 事件 | P1 |
| `skeleton` | 骨架屏 | 回退Card | `skeleton.View(label, skeleton *skeleton.State)`（State 无导出字段）：外观完全靠 Box 宽高/圆角/间距，提供文本行/头像/卡片块形状预设 + 行数/行高属性 | 无 | P2 |
| `sonner` | 通知堆栈 | 回退Card | `ui.Toasts(t *ui.Toaster)`：与 `toast` 同源通知系统的堆栈样式呈现。做成 `placement: 'nonVisual'`/`formOverlay` 挂载项，绑定 model `*ui.Toaster` 字段并在构造函数初始化，handler 注释给出推送一条通知的示例代码 | 通知回调（按 `Toaster` 字段核对） | P2 |
| `spinner` | 旋转指示器 | 真适配 | `ui.Spinner()`：补通用尺寸、颜色属性 | 无 | 已完成 |
| `toast` | 通知 | 回退Card | 同 `sonner` 的 `ui.Toasts` 机制：建议合并入口或在描述中明确两者关系（避免用户拖两个通知容器导致重复挂载） | 同上 | P2 |

### 6.5 Layout（布局与容器，11 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `aspect-ratio` | 宽高比 | 回退Card | 入口已核实 `aspectratio.View(label string, box *ui.Box, content func()) ui.Box`（`ui/aspectratio/aspectratio.go:67`）：做成**容器控件**（`isContainer: true`，`content` 子槽），`box *ui.Box` 参数对应比例 Box 构造（具体比例设置链式以 `aspectratio.go` 上下文为准），属性暴露宽高比数值 | 子槽内子控件事件 | P2（容器） |
| `card` | 卡片 | 真适配 | `card.View(card.Spec{Title, Description, Extra func(), Footer func(), HeaderBorder, FooterBorder bool, Size card.Size (card.Default/card.Small), Flat bool}, body func())`：已有 `headerExtra/content/footer` 三槽，补 `Title`、`Description`、`HeaderBorder`、`FooterBorder`、`Size`（Default/Small 枚举）、`Flat` | 卡片整体 click（可选） | P1 |
| `column-resize` | 列宽调整 | 回退Card | `columnresize.View(label, columns *columnresize.Columns)`：展开 `Columns` 字段（列宽数组、最小宽度、手柄配置），提供初始列宽数值数组属性与 model 字段初始化 | 列宽拖动结束回调（核对后补） | P2 |
| `dock` | 停靠布局 | 非控件（布局函数） | `components.Dock(bounds, minContent, gap, panels, out)` 是纯几何计算函数，不返回 `ui.Box`。**建议不在画布冒充普通控件**：文档中说明 vivav 的 Delphi `Align`（Top/Bottom/Left/Right/Client + 拖拽停靠优先级）即覆盖该类停靠需求；如确需 DockPanel 布局则提供模板 | 由面板内控件自身提供 | P2（文档说明/模板） |
| `labeled-divider` | 带文字分隔线 | 回退Card | `divider.View(label, divider.Spec{Align divider.Align})`：`label` 即分隔线中间的文字（如 `"或"`），`Align` 枚举（`divider.Center` 默认，其余常量按 `ui/divider` 常量表配置 `goExpr`） | 无 | P1 |
| `overflow-list` | 折叠列表 | 回退Card | `overflowlist.New()`（已核实 `overflowlist.go:75`）存句柄；`.View(label, overflowlist.Spec{Items []overflowlist.Item{Label, Icon, Disabled}, Min int, Gap float32, MoreLabel string})`：`Items` 用 `objectList`（Label/Disabled），`Min`、`Gap`、`MoreLabel` | `Clicked() (int, bool)` → `Sender.Index` 为点击项索引 | P1 |
| `reorder-grid` | 卡片排序 | 回退Card | `reordergrid.Grid` 句柄字段：`State`（`components.ReorderGridState`）、`HandleHitSlop`、`Draw`/`Move`/`Pointer`/`Key`/`Scroll` 回调；建议做成带卡片子槽与 `items` 数组的网格容器模板，在构造函数接好 `Move` 回调 | `Move` 回调桥接（传递移动前/后索引等基本类型） | P2 |
| `reorder-list` | 排序列表 | 回退Card | 直接复用 `viva.ui.List` 规格并预设 `enableReorder: true`，自动生成 `ListState.Reorder` 桥接与可拖行模板（与 List 同源实现，边际成本极低） | `reorder`（回调桥接 `rows []int, to int`）+ List 全部事件 | P0（随 List 落地） |
| `resizable` | 分隔器 | 真适配 | `ui.Splitter(state)`：`SplitterState` 已核实字段 `Pos`、`Ratio`、`Span`、`StepFraction`；补初值 `Ratio`（0..1）与方向属性；建议同时提供“左右/上下双面板分隔容器”模板（`left`/`right` 或 `top`/`bottom` 两槽 + Splitter），让用户真正可视化调整两栏内容 | 拖动状态变化（`Ratio` 比对或白名单内事件） | P1 |
| `scroll-area` | 滚动区域 | 真适配 | `ui.Scroll()` 已支持滚动容器；与 `viva.ui.ScrollAt`（初始偏移版）互相补充说明，补滚动条显示策略属性（白名单核对） | 滚动偏移变化（高级） | P2 |
| `separator` | 分隔线 | 真适配 | `ui.Divider()`：补水平/垂直方向（或按容器方向自适应说明）、粗细/颜色 | 无 | 已完成 |

### 6.6 Navigation（导航，9 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `anchor` | 锚点 | 回退Card | `anchor.New()`（已核实 `anchor.go:51`）存句柄；`.View(label, anchor.Spec{Items []anchor.Item{Title string, Level int}, Active int})`：`Items` 用 `objectList`（Title/Level 层级），`Active` 初值 | `Clicked() (int, bool)` → `Sender.Index` | P2 |
| `breadcrumb` | 面包屑 | 回退Card | `breadcrumb.New()`（已核实 `breadcrumb.go:70`）存句柄；`.View(label, breadcrumb.Spec{Items []breadcrumb.Item{Label string, Disabled bool}, Max int, Separator, MoreLabel string})`：`Items` 用 `objectList`（Label/Disabled），`Max`、`Separator`、`MoreLabel` | `Clicked() (int, bool)` → `Sender.Index` | P1 |
| `editable-tabs` | 可编辑标签页 | 回退Card | `editabletabs.New()`（已核实 `editabletabs.go:105`）存句柄；`.View(label, &m.<activeInt>, editabletabs.Spec{Tabs []editabletabs.Tab{Title, Icon, Pinned, Disabled}, Addable bool, CloseLabel, AddLabel string})`：`Tabs` 用 `objectList`（Title/Pinned/Disabled），`Addable` 等属性开放；绑定 `*int` 当前页字段 | `Closed() (int, bool)`（关闭某页，`Sender.Index` 为页下标）+ 当前页字段变化事件 | P1 |
| `menubar` | 菜单栏 | 回退Card | `menubar.View(label, menubar *menubar.State)`：`State` 11 字段主要是焦点/弹层 Scope 与输入路由（`Open/Focus/Selected/Scope/Layer/Viewport/Content` 等），需在构造函数初始化路由闭包；建议用“菜单结构 `objectList` → 生成菜单构建闭包”的模板落地 | 菜单项点击 `Clicked`（按构建方式桥接） | P2 |
| `navigation-menu` | 导航菜单 | 回退Card | 同 `menubar` 机制（`navigationmenu.State` 12 字段含 `DirectContent` 直接展开内容开关），暴露 `DirectContent`、`Direction` 与菜单项数据数组，闭包构造初始化 | 菜单项点击事件桥接 | P2 |
| `pagination` | 分页 | 真适配 | `ui.Pagination(ui.Pagination(...))` 当前参数 `[]ui.PaginationItem{ID, Label, Kind (ui.PaginationPage 等), Current, Disabled}`：用 `objectList` 编辑页码项（Label/Kind/Current/Disabled），并提供“总页数 + 当前页绑定字段”自动计算页码切片的生成模式 | `b.ChosenIndex() (int, bool)`（或核对 Pagination 内部项点击返回方式后上架最稳定的一种） | P1 |
| `sidebar` | 侧栏 | 回退Card | `sidebar.View(label, sidebar *sidebar.State)`：`State` 核心字段为 `OnSelect func(gfx.ID)`，在构造函数桥接选中回调到 model 字段/handler；提供侧栏导航项 `objectList`（标题、图标、key）模板生成菜单项 | `OnSelect` 桥接（传 key 字符串或序号） | P2 |
| `steps` | 步骤条 | 回退Card | `steps.View(label, current *int, steps.Spec{Steps []steps.Step{Title, Description, Icon}, Status, Type, Direction, Size, Clickable})`：`Steps` 用 `objectList`（Title/Description），`current` 绑定 `int` 字段；枚举 `Status`（`steps.Process` 等，`steps.go:38`）、`Type`（`steps.Numbered` 等）、`Direction`（`steps.Horizontal` 等）、`Size`（`steps.Default` 等）及 `Clickable` | 开启 `Clickable` 时生成当前页字段比对触发 `change` 事件 | P1 |
| `tabs` | 标签页 | 真适配 | `choices` 升级为 `objectList`（Title/Icon 可选，兼容字符串数组）+ 键控槽 `tab:<key>` 防删页错位；补已核实的 Box 链式 `TabIcons`（`base/tabs.go:51`）、`TabIconOnly()`（`base/tabs.go:66`）与当前页 `bindField` 初值下拉 | 现有 `b.Changed()`；补 `b.TabClicked() (int, bool)`（`base/tabs.go:106` 已核实，`Index` 为被点标签下标） | P0 |

### 6.7 Overlays（浮层与弹出，12 项）

| 目录项 | 中文名 | 当前状态 | 建议精细属性（落点与真实 API） | 建议事件（真实 API） | 优先级 |
| --- | --- | --- | --- | --- | --- |
| `alert-dialog` | 警告对话框 | 回退Card | 原生 `ui.AlertDialog(open *bool, spec ui.AlertDialogSpec) bool`（返回 bool）：`AlertDialogSpec` 13 字段开放 `Title`、`Description`、`ActionLabel`、`CancelLabel`、`ActionVariant`（ButtonVariant 枚举）、`Small`、`Disabled`、`Width`；`open` 绑定 `openField`，`placement: 'formOverlay'` | 确认/取消通过 ActionID/CancelID 或返回值语义核对后生成精确事件（或提供默认确认/取消子槽按钮方案） | P1 |
| `command` | 命令面板 | 回退Card | `command.View(label, command *command.State)`：`State` 12 字段中开放 `Query`（初始查询）、`Selected` 初值、`Results` 数据；`Filter/Select/Choose` 回调在构造函数桥接 handler；建议做成“搜索框 + 命令列表”模板，命令项用 `objectList` 编辑 | `Choose(index)`/`Select(index)` 回调桥接（`Index` 参数） | P2 |
| `context-menu` | 上下文菜单 | 回退Card | `ui.ContextMenu(target Box, body func(*MenuItems))`：绑定 `targetNodeRef` 目标控件 Box（或挂到指定容器上）；`MenuItems` 构建器用 `objectList` 支持 `item/separator/sub/label` 四类行：`Label`、`.Disabled(b)`、`.Checked(b)`、`.Destructive()`、`.Description(t)`、`.Mnemonic(k)`、`.Separator()`（`base/menu.go:494-661` 全部已核实） | 菜单项内联生成 `if items.Item("...").Clicked() { handler(Sender{..., Index: 项序号}) }`（注意闭包参数命名 `items *ui.MenuItems` 避免与 model `m` 冲突；子菜单 `items.Sub("...", func(items *ui.MenuItems){...})` 递归生成） | P1 |
| `dialog` | 对话框 | 真适配 | `ui.Dialog(ui.DialogSpec{...})`：补全 `DialogSpec` 12 字段——`Title`、`Description`、`Width`、`Height`、`BodyHeight`（固定正文滚动高度）、`NoClose`（隐藏右上角关闭按钮）、`Layer`；`body`/`footer` 子槽与 `openField` 已有 | 已有 dismiss（`b.Dismissed()`），补 footer 常用按钮预设一键添加 | P1 |
| `drawer` | 抽屉 | 真适配 | `ui.Drawer(open *bool, title string, spec ui.DrawerSpec, body, footer func()) bool`：开放 `DrawerSpec` 字段——`Side`（已核实枚举 `ui.DrawerRight/DrawerLeft/DrawerTop/DrawerBottom`）、`Size`（抽屉宽度/高度数值）、`Description`、`NoClose`、`NonModal`、`Swipe`、`Disabled`；`body`/`footer` 槽与 `openField` 完善联动 | 关闭事件（`b.Dismissed()` 或返回值关闭信号，核实现有生成逻辑后统一） | P1 |
| `dropdown-menu` | 下拉菜单 | 回退Card | `ui.Menu(Anchor Box, open *bool, body func(*MenuItems))`：绑定 `anchorNodeRef` 锚点控件（画布点选另一控件）与 `openField`；菜单项 `objectList` 编辑器与 `context-menu` 完全复用（`MenuItems` 链式修饰 `WidthRange`、`RowHeight`、`Above/Beside` 可选） | 同 `context-menu`：`if items.Item(...).Clicked()` 内联生成（支持子菜单嵌套闭包） | P1 |
| `hover-card` | 悬停预览 | 回退Card | `hovercard.View(label, card *hovercard.Card)`：展开 `hovercard.Card` 字段（锚点、延迟、内容闭包），提供 `anchorNodeRef` 与内容子槽 `content` | 子槽内控件事件 | P2 |
| `popconfirm` | 气泡确认 | 回退Card | `popconfirm.New()`（已核实 `popconfirm.go:61`）存句柄；`.View(anchor ui.Box, popconfirm.Spec{Title, Description, OkLabel, CancelLabel string, Danger bool, Width float32})`：绑定 `anchorNodeRef` 锚点控件 + 文案/颜色开关/宽度属性 | 句柄事件 `Confirmed() bool`（确认）、`Cancelled() bool`（取消） | P1 |
| `popover` | 浮层 | 回退Card | `ui.Popover(Anchor Box, open *bool, spec ui.PopoverSpec, body func()) bool`：绑定 `anchorNodeRef` 与 `openField`；`PopoverSpec` 22 字段精选开放：`Side`（PopoverSide 枚举）、`Align`（Start/Center/End）、`Offset`、`AlignOffset`、`Title`、`Description`、`Width`、`MatchAnchorWidth`、`Padding`、`NoDismiss`、`KeepOpenOnAnchor`、`Fill`/`Border` 颜色、`Radius`；**子槽 `body`** | 关闭事件 `b.Dismissed()`（白名单核对）与子槽按钮事件 | P1 |
| `sheet` | 侧边面板 | 回退Card | `sheet` 在 Viva 门面中就是 `ui.Drawer(open, title, spec, body, footer)`（AST 已核实同一签名）。直接给 `viva.ui.Drawer` 的 `catalogIds` 加上 `'sheet'` 并加预设项（或独立预设入口），立刻消除回退 Card，拥有 Drawer 全部属性与 `body`/`footer` 槽 | 同 `drawer` | P1（成本极低） |
| `tooltip` | 提示 | 非独立控件（Box 修饰） | 源码核实为 `Box` 链式 `.Tooltip(text)`（`base/tooltip.go:64`）与 `.TooltipOn(side)`（:93），方向常量 `ui.TooltipTop/Bottom/Left/Right`（`ui/facade.go:92-95`）均已核实存在。**建议从拖拽面板移除独立项**，改为：① 全控件通用属性 `tooltip`（已有）+ `tooltipSide` 枚举（生成 `.TooltipOn(...)`）；② 文档面板点 `tooltip` 时给当前选中控件应用提示预设 | 提示显隐无需 handler（内部处理） | P1（转通用属性） |
| `tour` | 引导 | 回退Card | `tour.New()`（已核实 `tour.go:77`）存句柄；`.View(tour.Spec{Steps []tour.Step{Title, Description}, Labels [4]string, NoMask bool, Width float32})`：`Steps` 用 `objectList` 编辑（若 Step 含锚点字段则同步加 `nodeRef` 映射），`NoMask`、`Width`、`Labels` 开放 | 引导步进/结束事件按 `tour` 句柄方法核对后补 | P2 |

---

## 7. 116 目录之外的补充组件与原语建议

用户此前特别强调过 `ui.Box`、容器类控件必须进清单且能拖上画布。除官网 116 项外，源码与 `ui-inventory.json`（67 个 `ui` Box 函数、63 个子包）里还有一批值得同步精细化的对象。

### 7.1 建议补充到控件面板的子包组件（116 目录外）

| 子包组件 | 已核实的入口 / 关键 API | 精细化属性建议 | 事件建议 | 优先级 |
| --- | --- | --- | --- | --- |
| `textview` 文本视图 | `ui/textview` 的 `Spec`（`view.go:44` 已核实）：`Label string, Source textview.Source, Font gfx.TextStyle, LineHeight, PadX, PadY float32, Selection gfx.Color, Scroll, Follow, Wrap, Ellipsis bool, ContentWidth float32, Revision ...` | `Source` 支持直接文本或绑定表达式；`Scroll`（独立滚动区）+ `Follow`（自动跟随最新行，日志控制台神器）+ `Wrap`（自动换行）+ `Ellipsis`（省略号截断）+ `LineHeight/PadX/PadY` 数值属性 | 按 `Source` 类型核对选择/复制事件 | P2 |
| `video` 视频播放 | `ui/video` 的 `Player` 控制方法 `Play/Pause/SetLoop/SetMuted/SetVolume/SetRate/Fit` 及位置状态 | 绑定 `Player` model 字段、自动播放/循环/静音开关、画面填充模式 `Fit` 枚举、宽高属性 | 播放状态变化（高级） | P2 |
| `hierarchypicker` 层级选择 | `NewState(options)` 构造状态 + `Spec{Label, Placeholder, MaxRows...}` | 层级选项 `objectList` 编辑、Label/Placeholder/MaxRows、状态字段绑定 | 选中项变化事件（核对后上架） | P2 |
| `pagination` 状态版（若子包有独立实现） | 官网 `pagination` 已覆盖 `ui.Pagination`，子包若有带回调的分页器可与 5.6 合并评估 | 合并到 `pagination` 规格内做模式切换 | 页码变化 | 合并进 P1 |
| `validate` 表单校验规则 | `ui/validate` 规则辅助包 | 不做成独立拖拽控件，而是作为 `TextField/FormField` 的「校验规则」高级属性（必填、最小长度、正则表达式），生成校验代码片段 | 校验失败显示到 `FormFieldState.Error` | P2 |

### 7.2 `ui` Box 原语与容器原语的补齐原则

`ui-inventory.json` 中有 67 个 `ui` Box 函数。当前已有 `Box/Column/Row/Flow/Grid/Stack/Overlay/Spacer/Scroll/ScrollAt/Splitter/Slot/Memo` 等大量原语或配方（部分在 `specs.ts` / `extraCoreSpecs.ts`）。建议：

1. 保持 **Box 原语可直接拖入画布并作为容器** 的能力（`ui.Box()`、`ui.Row()`、`ui.Column()`、`ui.Flow()`、`ui.Grid()`、`ui.Stack()`、`ui.Overlay()`），它们的布局属性（Gap、Pad、Justify/Items/SelfAlign、Grow/Shrink、Background、Border、Radius）就是最核心的精细属性，并已全部走 Delphi `Align` 布局。
2. 对于非可视或函数式辅助符号（`Memo`/`MemoOn`/`FocusBind`/`CustomLayout`/`Control` 等），继续保留在「高级构建块」分组或模板配方里，附带明确用途说明，不要混入普通可视化控件导致用户误拖。
3. 所有原语共享第 5.5 节扩充后的通用 `Box` 属性（同时严格过 `attrcheck` 白名单，不能通用堆叠不适用的链式调用——例如 `Label` 文本原语不能挂容器专用属性）。

---

## 8. 实施路线图、兼容迁移与验收标准

### 8.1 分三批实施建议（本次仅评审，批准后按批推进）

三批优先级的含义调整为：**扩展自动提取器的通用模式覆盖范围与覆盖补丁精修顺序**，而不是“P0 手写一批规格、P1 再手写一批规格”。

**P0 —— 元数据提取管线 + 通用发射引擎 + 核心模式跑通**
1. **Go 提取器（扩展 `tools/extract-catalog`）**：基于 `go/types` 实现 4.1–4.6 的入口定位（`PageUsage` + `Source`）、返回类型分支、字段/枚举/Option/`objectList` 递归提取、句柄 `New()` 与 fluent 链提取、三类事件自动发现与 `unpack` 推导；加入 `attrprobe` 用 `-tags dev` + `VIVA_ATTR_CHECK=warn` 自动校准每个控件的 `Box` 属性白名单；输出 `generated/viva-meta.json`。
2. **TS 通用注册表与代码生成器改造**：从 `viva-meta.json` 动态实例化 `ControlSpec`；`ValueType` 增加 `objectList` 和 `icon`；属性 `key` 默认用 Go 字段/参数名；`PropertySpec` 支持 `dependsOn`；`EventSpec` 支持 `unpack`/`condExpr`/`callbackField`；`Sender` 增加 `Text`、`Value`；`choiceDrivenSlots` 支持键控槽增量同步；支持共享行模板槽与 `bindRowData`。
3. **Inspector**：实现 `objectList` 行编辑器（增删、上下移、嵌套字段、条件显隐）与 `tooltipSide` 等通用增强。
4. **用 P0 代表控件做端到端验证**（它们的复杂模式覆盖了提取器绝大部分分支）：`List`（行模板槽 + 回调 Reorder + 多返回 Submitted + 行内 Sender.Index）+ `reorder-list`、`Table`（`objectList` 列定义 + 多种多返回事件 + 状态方法）、`Tree`（嵌入 `ListState` 字段展开 + `TreeNode` 闭包）、`Tabs`（键控槽 + `TabClicked`）、`Select`/`Combobox`（泛型实例化 + Option 参数 + `Picked`/`Created`）、`Slider`（`Range` 双参数 Box 方法 → 拆成 `min`/`max` 两个 number 属性）、`Input`/`TextArea`（泛型 `T` 与 `opts ...Option` 展开 + `Sender.Text`）。
5. 验收：P0 代表控件元数据 **100% 来自 `viva-meta.json`**（除第 3.2 节声明的 `items` 等少量 synthetic 键外无手写 props 数组），编译 + dev `attrcheck` 契约测试全过；人为向测试用 `Spec` 结构体添加一个新字段跑提取器，断言无需改 TS 即出现在属性面板并可编译生成代码（作为“零手写扩展”的自动化测试证明）。

**P1 —— 扩大自动提取覆盖面至全部页面级控件（回退 Card 归零）**
1. 确保提取器对 116 项中所有 `PageUsage` 非空的条目都直接生成可用的原生 `ControlSpec`，通过 `attrprobe` + `objectList` + `func()` 内容槽 + 锚点 `Box` 参数识别（参数类型为 `ui.Box` 或名为 `Anchor`/`target` 时自动生成 `nodeRef` 锚点选择器并解析为锚点 Box 变量）覆盖 Popover/Menu/ContextMenu/Popconfirm/Drawer/AlertDialog/Accordion/Alert/Tag/Indicator 等——**这些都由通用规则自动处理，而非每个写一套模板代码**。菜单项 `objectList` 编辑器由 `MenuItems` 方法签名自动驱动。
2. `metadata-overrides.json` 只负责少量精修：常用字段中文标签词典补充、非独立控件（`tooltip` 等 `PageUsage` 指向 `Box.Tooltip` 链尾的项自动转为通用属性 + 面板动作）与非控件说明（`PageUsage` 为空的配方按官方 `Component` 注释标为画布配方/模板）。
3. 验收：116 项目录在面板中**0 个回退 Card**（`PageUsage` 为空的官方画布配方有明确徽标和正确模板内容，其余全部为真实原生控件）；重跑提取器升级 Viva commit 后无 TS 代码改动即可吸收新字段。

**P2 —— 画布配方、复杂组合模板与视觉精修**
- 对官方定义为画布配方的项（`PageUsage` 为空，如 `graph`、`chart-*` 等）以及官方示例片段较复杂的组合组件（`menubar`、`command`、`reorder-grid` 等），用通用 `slotRecipe`/`template` 能力配少量声明式组合描述（同样走 JSON 配置而非写死 TS 类）落地；持续润色 `overrides` 中的中文标签、分组与默认初值。

### 8.2 旧 JSON 文档兼容与 Schema 迁移

- `schema/form-v1.schema.json` 目前约束 `props` 为宽松字典或固定字段（按现有 schema 文件结构同步扩展 `objectList` 数组值与新增 `Sender`/事件字段说明），保持 `version` 主版本不升级，做向后兼容的小版本迁移。
- 迁移器（`src/core/model/` 加载文档处）做三件事：
  1. 旧 `Accordion`/`Tabs` 的 `item:<数字>`、`tab:<数字>` 槽按当前数组顺序补发 `_key` 并改写槽 id；
  2. 旧 `List` 节点的 `itemCount`/`rowText` 自动转换为 `items`（长度为 `itemCount`、每项初值 `rowText`）并创建默认 `row` 模板槽（内放一个 `bindRowData: true` 的 Text 子节点），旧文档打开即获得新能力且外观不丢；
  3. `events` 中已有的 handler 名称原样保留，新增事件的默认后缀命名沿用现有 PascalCase 规则。

### 8.3 测试策略（沿用现有 Vitest + Go 契约测试）

1. **单元测试**：`objectList` 字面量转 Go 代码（字符串转义、runes、嵌套结构体、枚举 `goExpr`）；4 种事件形态的代码片段快照测试；键控槽在“删除第 0 项 / 中间插入 / 上下移动”后的槽子控件保持测试；旧文档迁移幂等测试。
2. **全量 Go 编译契约测试**（现有 `src/core/test` 中的契约测试机制扩展）：为每个新增/升级的 ControlSpec 生成**默认属性 + 全属性拉满 + 每个事件绑定一个 handler + 槽内放入子控件**的最大组合用例，写入临时 Go module 跑 `go build ./...`，并额外用 Viva dev tag（开启 `attrcheck_dev.go`）编译运行一次或执行 `viva vet` 确保无 `attrcheck` 属性白名单违规、无 `kept-context` 闭包违规。
3. **代码所有权回归测试**：连续生成两次确认 `xxx_form.go` 完全可再生，`xxx.go` 中已手写的业务代码一字不动；新增事件只追加方法骨架，不覆盖已有同名方法。
4. **VS Code 集成测试**：扩展 `scripts/run-integration.mjs` 覆盖 List 行模板事件绑定、Table 列编辑、Popover 锚点引用与 Inspector `objectList` 增删改命令。

### 8.4 主要风险与规避措施

| 风险 | 说明 | 规避措施 |
| --- | --- | --- |
| `attrcheck` 拒绝不兼容链式属性 | Viva dev 构建对 `Box` 属性有按控件种类的严格约束（`attrcheck_dev.go`），例如把容器属性或 `.Tooltip` 以外的特定属性挂到错误原语上会运行期报错 | 所有共享 Box 属性在 dev tag 下跑契约测试；`PropertySpec` 通过 `dependsOn` 或各规格显式声明（而非无脑全量注入 commonProps）控制可用范围 |
| 句柄/闭包每帧重建丢状态 | `*rate.Rate`、`*inputtag.InputTag` 等句柄若每帧 `New()` 会丢失内部交互状态（输入中焦点、悬停、展开子菜单） | 统一放 model 字段并在 `NewXxxForm` 构造一次；视图函数只引用 `m.<handle>`，绝不内联 `rate.New()` |
| 闭包捕获导致 `viva vet` 报错或内存泄漏 | 在视图函数每帧给 `ListState.Label/Reorder` 赋新闭包可能触发 Viva 的 memo 失效或 `kept-context` 规则 | 回调统一在 `NewXxxForm` 赋一次，闭包只捕获 `m`；动态数据在闭包执行时从 `m` 字段读取 |
| 闭包参数遮蔽 model 变量 `m` | 菜单 `body func(*ui.MenuItems)` 若参数名也叫 `m`，闭包内 `m.SomeField` 会编译失败或指错对象 | 代码生成器固定菜单闭包形参为 `items *ui.MenuItems`，行闭包形参为 `row ui.ListRow`，子菜单递归层级加后缀避免变量重名 |
| `xxx.go` 被外部类型污染 | `time.Time`、`mentions.Option`、`gfx.ID` 若直接出现在 handler 参数里会破坏 `xxx.go` 零 import 原则 | 统一在 `_form.go` 解包/格式化后通过 `Sender.Index / Text / Value` 或基本类型参数传给 `xxx.go` |
| 非 `ui.Box` 返回值控件（`tag.View`、返回 bool 的 `AlertDialog`/`Drawer`/`Popover`） | 现有生成器默认把结果当 `Box` 继续链式修饰或查事件 | `ControlSpec` 增加返回值处理配置（如 `returnsBoxExpr`/`unwrapResult` 钩子），由规格自定义如何取得 `b` 与事件条件 |

---

## 附录：本报告核实依据索引

- vivav 现状代码：
  - `src/core/registry/index.ts:83-98`（116 项面板映射与 `viva.card.Card` 回退逻辑）
  - `src/core/registry/types.ts`（`ValueType`/`PropertySpec`/`EventSpec`/`ControlSpec` 类型定义）
  - `src/core/registry/extraCoreSpecs.ts:114-168`（List/Table/Tree 当前静态桩实现）
  - `src/core/registry/specs.ts:359-520`（TextField/TextArea/Select/Tabs/Progress 等现有规格）
  - `src/core/registry/factory.ts:20-38`（按下标生成动态槽 `createSlotsForNode`）
  - `src/core/codegen/generate.ts:193-208, 300-308, 490-510`（`Sender` 定义、事件条件与 `buildSenderCall` 生成）
  - `src/core/registry/generated/catalog116.json`（116 项目录与官方 7 大分组归属）与 `ui-inventory.json`（67 个 `ui` Box 函数、57 个其他 `ui` 函数、63 个子包清单）
- Viva 源码（commit `6b28f1f`）：
  - `ui/facade.go`（`List/Table/Tree/Select/Tabs/Slider/Checkbox/Switch/Radio` 等 `ui` 入口签名与 `TooltipTop/Bottom/Left/Right` 常量）
  - `ui/engine.go`（类型别名 `ListState = base.ListState`、`TableSpec = base.TableSpec`、`TableRows`、`TreeState`、`Selection`）
  - `ui/disclosure.go:54`（`NewAccordionState(n)`）
  - `base/list.go`（`ListRow` 与官方推荐行写法注释）
  - `base/selection.go`（`Selection` 方法与 `All() iter.Seq[int]`）
  - `base/table.go`（`TableSource` 接口 `Len()/Cell(row,col)`、`TableSpec`、`RowClicked/HeaderClicked/FilterClicked`）
  - `base/slider.go`（`SliderMark`、`Range/Step/Marks/Changed`）
  - `base/tabs.go`（`TabIcons/TabIconOnly/TabClicked`）
  - `base/menu.go`（`MenuItems.Item/Sub/Separator/Label/WidthRange/RowHeight` 与 `MenuItem.Disabled/Description/Mnemonic/Checked/Destructive/Clicked/Toggled`）
  - `base/box.go`、`base/tooltip.go`、`base/leaves.go`（`Min/MaxWidth/Height`、`Tooltip/TooltipOn`、`Circle`）
  - `base/select.go`（`SelectGroup{Label, From}`）
  - `base/slider.go:175`、`base/field.go:284`、`base/combobox.go:346`、`base/select.go:712`（`Changed/Submitted/Created/Picked`）
  - `ui/alert`、`ui/rate`、`ui/inputnumber`、`ui/datepicker`、`ui/timepicker`、`ui/autocomplete`、`ui/mentions`、`ui/inputtag`、`ui/inputgroup`、`ui/inputotp`、`ui/buttongroup`、`ui/togglegroup`、`ui/transfer`、`ui/upload`、`ui/statistic`、`ui/descriptions`、`ui/timeline`、`ui/anchor`、`ui/breadcrumb`、`ui/editabletabs`、`ui/overflowlist`、`ui/steps`、`ui/tag`、`ui/indicator`、`ui/aspectratio`、`ui/card`、`ui/popconfirm`、`ui/tour`、`ui/avatar`、`ui/attachment` 等子包的 `Spec`、`New()` 构造器、链式方法与事件签名（全部经 AST/源码核实）。
