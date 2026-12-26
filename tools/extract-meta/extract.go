package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"golang.org/x/tools/go/packages"
)

type constEntry struct {
	typ  types.Type
	name string
	pkg  *types.Package
	doc  string
	val  string
}

type extractor struct {
	fset      *token.FileSet
	vivaRoot  string
	pkgs      []*packages.Package
	byPath    map[string]*packages.Package
	dirToPkg  map[string]*packages.Package
	nameToPkg map[string]*packages.Package

	fieldDocs  map[*types.Named]map[string]string
	methodDocs map[*types.Func]string
	consts     []constEntry
}

func main() {
	vivaDir := flag.String("viva", os.Getenv("VIVA_LOCAL_PATH"), "path to local viva repository")
	outFile := flag.String("out", "", "output JSON path (viva-meta.json)")
	commit := flag.String("commit", "", "viva commit label (auto-detected via git if empty)")
	flag.Parse()
	if *vivaDir == "" {
		*vivaDir = "/Users/rarnu/Code/github/viva"
	}
	if *outFile == "" {
		fmt.Fprintln(os.Stderr, "usage: extract-meta -viva <repo> -out <viva-meta.json>")
		os.Exit(2)
	}
	if *commit == "" {
		*commit = gitCommit(*vivaDir)
	}
	if err := run(*vivaDir, *outFile, *commit); err != nil {
		fmt.Fprintln(os.Stderr, "extract-meta:", err)
		os.Exit(1)
	}
}

func gitCommit(dir string) string {
	cmd := exec.Command("git", "rev-parse", "--short", "HEAD")
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		return "unknown"
	}
	return strings.TrimSpace(string(out))
}

func run(root, outFile, commit string) error {
	fset := token.NewFileSet()
	cfg := &packages.Config{
		Mode:  packages.LoadSyntax | packages.NeedDeps,
		Dir:   root,
		Fset:  fset,
		Tests: false,
		Env:   append(os.Environ(), "GOWORK=off"),
	}
	pkgs, err := packages.Load(cfg, "./internal/componentdemo", "./ui", "./base", "./ui/...")
	if err != nil {
		return err
	}
	ex := &extractor{
		fset: fset, vivaRoot: root, pkgs: pkgs,
		byPath:    map[string]*packages.Package{},
		dirToPkg:  map[string]*packages.Package{},
		nameToPkg: map[string]*packages.Package{},
		fieldDocs: map[*types.Named]map[string]string{},
		methodDocs: map[*types.Func]string{},
	}
	for _, p := range pkgs {
		if p.Types == nil {
			continue
		}
		ex.byPath[p.PkgPath] = p
		files := p.CompiledGoFiles
		if len(files) == 0 {
			files = p.GoFiles
		}
		if len(files) > 0 {
			ex.dirToPkg[filepath.Clean(filepath.Dir(files[0]))] = p
		}
		if strings.HasPrefix(p.PkgPath, "github.com/vivaui/viva") {
			if _, exists := ex.nameToPkg[p.Name]; !exists {
				ex.nameToPkg[p.Name] = p
			}
		}
		ex.indexPackageDocsAndConsts(p)
	}

	pageUsage := ex.readStringMap(filepath.Join(root, "internal/componentdemo/page_usage.go"), "pageUsage")
	pageSource := ex.readStringMap(filepath.Join(root, "internal/componentdemo/page_source.go"), "pageSource")
	comps := ex.readComponents(filepath.Join(root, "internal/componentdemo"))
	if len(comps) == 0 {
		return fmt.Errorf("no Component literals found in internal/componentdemo")
	}
	sort.Slice(comps, func(i, j int) bool { return comps[i].id < comps[j].id })

	out := MetaFile{VivaCommit: commit, Entries: []EntryMeta{}}
	stats := map[string]int{}
	for _, c := range comps {
		ps := pageSource[c.id]
		if ps == "" {
			ps = c.pageSource
		}
		if ps == "" {
			ps = c.src
		}
		e := ex.extractEntry(c.id, c.title, c.category, c.summary, pageUsage[c.id], ps, c.examples)
		stats[e.Kind]++
		out.Entries = append(out.Entries, e)
	}
	sort.Slice(out.Entries, func(i, j int) bool { return out.Entries[i].CatalogID < out.Entries[j].CatalogID })

	data, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(outFile), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(outFile, append(data, '\n'), 0o644); err != nil {
		return err
	}
	keys := []string{}
	for k, v := range stats {
		_ = v
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%d", k, stats[k]))
	}
	fmt.Printf("extract-meta: wrote %d entries to %s (%s)\n", len(out.Entries), outFile, strings.Join(parts, ", "))
	return nil
}

type compInfo struct {
	id         string
	title      string
	category   string
	summary    string
	src        string
	pageSource string
	examples   []string
}

func (ex *extractor) readComponents(dir string) []compInfo {
	files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
	var out []compInfo
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || strings.HasSuffix(f, "page_usage.go") || strings.HasSuffix(f, "page_source.go") {
			continue
		}
		af, err := parser.ParseFile(ex.fset, f, nil, 0)
		if err != nil {
			continue
		}
		for _, decl := range af.Decls {
			gd, ok := decl.(*ast.GenDecl)
			if !ok || gd.Tok != token.VAR {
				continue
			}
			for _, spec := range gd.Specs {
				vs, ok := spec.(*ast.ValueSpec)
				if !ok || len(vs.Values) != 1 {
					continue
				}
				cl, ok := vs.Values[0].(*ast.CompositeLit)
				if !ok || typeExprName(cl.Type) != "Component" {
					continue
				}
				c := compInfo{}
				for _, el := range cl.Elts {
					kv, ok := el.(*ast.KeyValueExpr)
					if !ok {
						continue
					}
					key := identName(kv.Key)
					switch key {
					case "ID":
						c.id = strVal(kv.Value)
					case "Title":
						c.title = strVal(kv.Value)
					case "Category":
						c.category = strVal(kv.Value)
					case "Summary":
						c.summary = strVal(kv.Value)
					case "Source":
						c.src = strVal(kv.Value)
					case "PageSource":
						c.pageSource = strVal(kv.Value)
					case "Examples":
						if ecl, ok := kv.Value.(*ast.CompositeLit); ok {
							for _, ee := range ecl.Elts {
								if eel, ok := ee.(*ast.CompositeLit); ok {
									for _, fkv := range eel.Elts {
										fkvKV, ok := fkv.(*ast.KeyValueExpr)
										if ok && identName(fkvKV.Key) == "PageSnippet" {
											c.examples = append(c.examples, strVal(fkvKV.Value))
										}
									}
								}
							}
						}
					}
				}
				if c.id != "" {
					out = append(out, c)
				}
			}
		}
	}
	return out
}

func (ex *extractor) readStringMap(file, varName string) map[string]string {
	out := map[string]string{}
	af, err := parser.ParseFile(ex.fset, file, nil, 0)
	if err != nil {
		return out
	}
	for _, decl := range af.Decls {
		gd, ok := decl.(*ast.GenDecl)
		if !ok || gd.Tok != token.VAR {
			continue
		}
		for _, spec := range gd.Specs {
			vs, ok := spec.(*ast.ValueSpec)
			if !ok || len(vs.Names) == 0 || vs.Names[0].Name != varName || len(vs.Values) == 0 {
				continue
			}
			cl, ok := vs.Values[0].(*ast.CompositeLit)
			if !ok {
				continue
			}
			for _, el := range cl.Elts {
				kv, ok := el.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				k := strVal(kv.Key)
				v := strVal(kv.Value)
				if k != "" {
					out[k] = v
				}
			}
		}
	}
	return out
}

func typeExprName(e ast.Expr) string {
	switch t := e.(type) {
	case *ast.Ident:
		return t.Name
	case *ast.SelectorExpr:
		return t.Sel.Name
	case *ast.StarExpr:
		return typeExprName(t.X)
	}
	return ""
}

func identName(e ast.Expr) string {
	if id, ok := e.(*ast.Ident); ok {
		return id.Name
	}
	return ""
}

func strVal(e ast.Expr) string {
	lit, ok := e.(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return ""
	}
	s, err := strconv.Unquote(lit.Value)
	if err != nil {
		return lit.Value
	}
	return s
}

func (ex *extractor) indexPackageDocsAndConsts(p *packages.Package) {
	for _, file := range p.Syntax {
		for _, decl := range file.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				if d.Recv == nil || d.Doc == nil {
					continue
				}
				if obj, ok := p.TypesInfo.Defs[d.Name].(*types.Func); ok {
					ex.methodDocs[obj] = cleanDoc(d.Doc)
				}
			case *ast.GenDecl:
				switch d.Tok {
				case token.TYPE:
					for _, s := range d.Specs {
						ts, ok := s.(*ast.TypeSpec)
						if !ok {
							continue
						}
						st, ok := ts.Type.(*ast.StructType)
						if !ok {
							continue
						}
						tn, ok := p.TypesInfo.Defs[ts.Name].(*types.TypeName)
						if !ok {
							continue
						}
						named, ok := tn.Type().(*types.Named)
						if !ok {
							continue
						}
						m := map[string]string{}
						for _, f := range st.Fields.List {
							doc := cleanDoc(f.Doc)
							if doc == "" {
								doc = cleanDoc(f.Comment)
							}
							for _, nm := range f.Names {
								m[nm.Name] = doc
							}
						}
						ex.fieldDocs[named] = m
					}
				case token.CONST:
					for _, s := range d.Specs {
						vs, ok := s.(*ast.ValueSpec)
						if !ok {
							continue
						}
						for _, nm := range vs.Names {
							c, ok := p.TypesInfo.Defs[nm].(*types.Const)
							if !ok {
								continue
							}
							doc := cleanDoc(vs.Doc)
							ex.consts = append(ex.consts, constEntry{
								typ: c.Type(), name: nm.Name, pkg: p.Types, doc: doc,
								val: c.Val().ExactString(),
							})
						}
					}
				}
			}
		}
	}
}

func cleanDoc(g *ast.CommentGroup) string {
	if g == nil {
		return ""
	}
	return strings.TrimSpace(g.Text())
}

// ---- type helpers ----

type typeCtx struct {
	ex      *extractor
	imports map[string]string // importPath -> qualifier used in generated code
}

func newTypeCtx(ex *extractor) *typeCtx {
	return &typeCtx{ex: ex, imports: map[string]string{}}
}

func (c *typeCtx) qual(p *types.Package) string {
	if p == nil {
		return ""
	}
	if alias, ok := c.imports[p.Path()]; ok {
		return alias
	}
	alias := p.Name()
	n := 2
	used := false
	for _, v := range c.imports {
		if v == alias {
			used = true
			break
		}
	}
	if used {
		for {
			cand := fmt.Sprintf("%s%d", alias, n)
			taken := false
			for _, v := range c.imports {
				if v == cand {
					taken = true
					break
				}
			}
			if !taken {
				alias = cand
				break
			}
			n++
		}
	}
	c.imports[p.Path()] = alias
	return alias
}

func (c *typeCtx) typeString(t types.Type) string {
	return types.TypeString(t, c.qual)
}

func (c *typeCtx) importList() []ImportMeta {
	keys := make([]string, 0, len(c.imports))
	for k := range c.imports {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]ImportMeta, 0, len(keys))
	for _, p := range keys {
		out = append(out, ImportMeta{Path: p, Name: c.imports[p]})
	}
	return out
}

func asPointer(t types.Type) (*types.Pointer, bool) {
	p, ok := types.Unalias(t).(*types.Pointer)
	return p, ok
}

func asSlice(t types.Type) (*types.Slice, bool) {
	s, ok := types.Unalias(t).(*types.Slice)
	return s, ok
}

func asSignature(t types.Type) (*types.Signature, bool) {
	s, ok := types.Unalias(t).(*types.Signature)
	return s, ok
}

func asNamed(t types.Type) (*types.Named, bool) {
	n, ok := types.Unalias(t).(*types.Named)
	return n, ok
}

func derefType(t types.Type) types.Type {
	t = types.Unalias(t)
	if p, ok := asPointer(t); ok {
		return types.Unalias(p.Elem())
	}
	return t
}

func namedOf(t types.Type) *types.Named {
	n, _ := asNamed(derefType(t))
	return n
}

func isIconType(ctx *typeCtx, t types.Type) bool {
	if _, isPtr := asPointer(t); isPtr {
		return false
	}
	n := namedOf(t)
	if n != nil && n.Obj().Name() == "Icon" && n.Obj().Pkg() != nil && strings.HasSuffix(n.Obj().Pkg().Path(), "/gfx") {
		ctx.qual(n.Obj().Pkg())
		return true
	}
	return false
}

func isColorType(t types.Type) bool {
	if _, isPtr := asPointer(t); isPtr {
		return false
	}
	n := namedOf(t)
	return n != nil && n.Obj().Name() == "Color" && n.Obj().Pkg() != nil && strings.Contains(n.Obj().Pkg().Path(), "viva")
}

func isUIFieldPtr(t types.Type) bool {
	p, ok := t.(*types.Pointer)
	if !ok {
		return false
	}
	n := namedOf(p)
	return n != nil && n.Obj().Name() == "Field" && n.Obj().Pkg() != nil &&
		(strings.HasSuffix(n.Obj().Pkg().Path(), "/ui") || strings.HasSuffix(n.Obj().Pkg().Path(), "/base"))
}

func isUIBoxValue(t types.Type) bool {
	if _, isPtr := asPointer(t); isPtr {
		return false
	}
	n := namedOf(t)
	return n != nil && n.Obj().Name() == "Box" && n.Obj().Pkg() != nil &&
		(strings.HasSuffix(n.Obj().Pkg().Path(), "/ui") || strings.HasSuffix(n.Obj().Pkg().Path(), "/base"))
}

func isTimeTimePtr(t types.Type) bool {
	p, ok := t.(*types.Pointer)
	if !ok || p.Elem().String() == "" {
		return false
	}
	n := namedOf(p)
	return n != nil && n.Obj().Name() == "Time" && n.Obj().Pkg() != nil && n.Obj().Pkg().Path() == "time"
}

func isTimepickerValuePtr(t types.Type) bool {
	p, ok := t.(*types.Pointer)
	if !ok {
		return false
	}
	n := namedOf(p)
	return n != nil && n.Obj().Name() == "Value" && n.Obj().Pkg() != nil && strings.HasSuffix(n.Obj().Pkg().Path(), "/ui/timepicker")
}

func isAspectBoxPtr(t types.Type) bool {
	p, ok := t.(*types.Pointer)
	if !ok {
		return false
	}
	n := namedOf(p)
	return n != nil && n.Obj().Name() == "Box" && n.Obj().Pkg() != nil && strings.HasSuffix(n.Obj().Pkg().Path(), "/ui/aspectratio")
}

func isMenuItemsFunc(t types.Type) bool {
	sig, ok := asSignature(t)
	if !ok || sig.Params().Len() != 1 || sig.Results().Len() != 0 {
		return false
	}
	p, ok := asPointer(sig.Params().At(0).Type())
	if !ok {
		return false
	}
	n := namedOf(p)
	return n != nil && n.Obj().Name() == "MenuItems"
}

func isNoArgClosure(t types.Type) bool {
	sig, ok := asSignature(t)
	return ok && sig.Params().Len() == 0 && sig.Results().Len() == 0 && !sig.Variadic()
}

func isLabelFunc(t types.Type) bool {
	sig, ok := asSignature(t)
	if !ok || sig.Params().Len() != 1 || sig.Results().Len() != 1 {
		return false
	}
	b, ok := types.Unalias(sig.Results().At(0).Type()).(*types.Basic)
	return ok && b.Kind() == types.String
}

func isStringType(t types.Type) bool {
	b, ok := types.Unalias(t).Underlying().(*types.Basic)
	return ok && b.Kind() == types.String
}

func isBoolType(t types.Type) bool {
	b, ok := types.Unalias(t).Underlying().(*types.Basic)
	return ok && b.Kind() == types.Bool
}

func isNumericBasic(t types.Type) (types.BasicKind, bool) {
	b, ok := types.Unalias(t).Underlying().(*types.Basic)
	if !ok {
		return 0, false
	}
	switch b.Kind() {
	case types.Int, types.Int8, types.Int16, types.Int32, types.Int64,
		types.Uint, types.Uint8, types.Uint16, types.Uint32, types.Uint64, types.Float32, types.Float64:
		return b.Kind(), true
	}
	return 0, false
}

func (ex *extractor) enumForType(ctx *typeCtx, t types.Type) ([]EnumOptMeta, []string) {
	n := namedOf(t)
	if n == nil || n.Obj() == nil {
		return nil, nil
	}
	if _, isPtr := asPointer(t); isPtr {
		return nil, nil
	}
	if _, ok := n.Underlying().(*types.Basic); !ok {
		return nil, nil
	}
	var matched []constEntry
	for _, ce := range ex.consts {
		if types.Identical(ce.typ, t) {
			matched = append(matched, ce)
		}
	}
	if len(matched) < 2 || len(matched) > 40 {
		return nil, nil
	}
	var opts []EnumOptMeta
	zeroVal := ""
	seen := map[string]bool{}
	var impPaths []string
	pkgPath := n.Obj().Pkg().Path()
	pkgQual := n.Obj().Pkg().Name()
	for _, ce := range matched {
		if seen[ce.name] {
			continue
		}
		seen[ce.name] = true
		// Replace default package name qualifier with entry's context later (same name in practice)
		_ = pkgQual
		goExpr := ctx.qual(ce.pkg) + "." + ce.name
		lbl := ce.name
		opts = append(opts, EnumOptMeta{Value: ce.name, Label: lbl, GoExpr: goExpr})
		if ce.val == "0" || ce.val == `""` {
			zeroVal = ce.name
		}
	}
	_ = pkgPath
	if zeroVal != "" {
		// rotate default hint by putting zero first is unnecessary; return zero as preferred
		_ = impPaths
	}
	return opts, []string{pkgPath}
}

func enumZeroOrFirst(opts []EnumOptMeta, ex *extractor, t types.Type) string {
	if len(opts) == 0 {
		return ""
	}
	// Find zero-valued constant by matching value in consts
	for _, ce := range ex.consts {
		if types.Identical(ce.typ, t) && (ce.val == "0" || ce.val == `""`) {
			for _, o := range opts {
				if o.Value == ce.name {
					return o.Value
				}
			}
		}
	}
	return opts[0].Value
}

var zhLabelDict = map[string]string{
	"Title": "标题", "Description": "描述", "Label": "标签", "Placeholder": "占位提示",
	"Width": "宽度", "Height": "高度", "Disabled": "禁用", "Open": "打开", "Status": "状态",
	"Icon": "图标", "Size": "尺寸", "Items": "子项列表", "Options": "选项列表", "Columns": "列定义",
	"Color": "颜色", "Min": "最小值", "Max": "最大值", "Step": "步长", "Value": "数值",
	"Count": "数量", "MaxRows": "最大显示行数", "Closable": "可关闭", "CloseLabel": "关闭按钮文字",
	"Action": "动作按钮文字", "NoIcon": "隐藏图标", "Banner": "横幅样式", "TitleWeight": "标题字重",
	"Rows": "行数", "Expandable": "可展开", "Copyable": "可复制", "Muted": "弱化显示",
	"HeaderBorder": "头部边框", "FooterBorder": "底部边框", "Flat": "扁平样式",
	"Borderless": "无边框", "IconRight": "图标在右侧", "Multiple": "允许多选/多项",
	"Offset": "偏移", "AlignOffset": "对齐偏移", "MatchAnchorWidth": "与锚点同宽",
	"Padding": "内边距", "Margin": "外边距", "NoDismiss": "点击外部不关闭", "Radius": "圆角",
	"Side": "弹出方向/侧边", "Align": "对齐方式", "Striped": "斑马纹", "RowHeight": "行高",
	"FontSize": "字号", "CellPadding": "单元格内边距", "FrozenColumns": "冻结列数",
	"Checkboxes": "显示勾选框", "FitHeadings": "自适应列标题", "HeaderTooltips": "列头提示",
	"Clickable": "可点击", "Direction": "方向", "Type": "类型", "Steps": "步骤列表",
	"Tabs": "标签页列表", "Addable": "允许新增标签", "Pinned": "固定", "Active": "当前激活项",
	"Level": "层级", "Separator": "分隔符", "MoreLabel": "更多按钮文字",
	"Title2": "标题2", "Content": "内容", "Body": "内容", "Footer": "底部区域", "Actions": "操作按钮区",
	"Replies": "回复区", "Extra": "额外区域", "Child": "子内容", "Author": "作者", "Time": "时间",
	"Pending": "进行中提示", "LabelWidth": "标签宽度", "Tones": "色调", "Tone": "色调",
	"Prefix": "前缀", "Suffix": "后缀", "Group": "千分位分组", "GroupSeparator": "分组分隔符",
	"Precision": "小数精度", "ValueSize": "数值字号", "AllowHalf": "允许半星", "KeepScore": "保留分值",
	"ReadOnly": "只读", "Editable": "可编辑", "Outline": "描边样式", "Outlined": "描边样式",
	"Checkable": "可勾选", "Checked": "已勾选", "Danger": "危险样式", "OkLabel": "确认按钮文字",
	"CancelLabel": "取消按钮文字", "ActionLabel": "确认按钮文字", "Small": "小尺寸", "NoClose": "隐藏关闭按钮",
	"NonModal": "非模态", "Swipe": "支持滑动关闭", "Detail": "详情", "Trigger": "触发字符",
	"Empty": "空提示文字", "NoSuffix": "不追加后缀", "Placeholder2": "占位提示",
	"Accept": "允许的文件类型", "Limit": "数量上限", "Hint": "提示文字", "Choose": "选择按钮文字",
	"RetryLabel": "重试文字", "RemoveLabel": "移除文字", "Titles": "两侧标题", "MoveLabels": "移动按钮文字",
	"NoSeparator": "无分隔符", "MaxTags": "最大标签数", "AllowDuplicates": "允许重复标签",
	"Slots": "位数", "GroupSize": "分组大小", "Filter": "字符过滤", "ShowCaret": "显示光标",
	"ButtonLabels": "按钮文案", "FirstWeekday": "每周起始日", "Layout": "日期布局格式",
	"MinuteStep": "分钟步长", "SecondStep": "秒步长", "Seconds": "显示秒", "Units": "单位文字",
	"Summary": "摘要文本", "Selected": "选中", "Bold": "粗体", "Initials": "姓名缩写",
	"Busy": "忙碌状态", "Online": "在线状态", "Offline": "离线状态", "Tint": "底色",
	"Diameter": "直径", "TitleText": "标题", "AllowChar": "允许字符",
}

func labelFor(goName, doc string, isZhHint bool) string {
	if zh, ok := zhLabelDict[goName]; ok {
		return zh
	}
	return goName
}

func categoryFor(fieldName string, vt ValueTypeMeta) string {
	switch vt.Kind {
	case "color", "enum":
		return "外观"
	case "objectList", "stringList":
		return "集合与数据"
	}
	l := strings.ToLower(fieldName)
	if strings.Contains(l, "color") || strings.Contains(l, "border") || strings.Contains(l, "radius") || strings.Contains(l, "size") || strings.Contains(l, "icon") || strings.Contains(l, "style") || strings.Contains(l, "variant") {
		return "外观"
	}
	if strings.Contains(l, "title") || strings.Contains(l, "label") || strings.Contains(l, "text") || strings.Contains(l, "placeholder") || strings.Contains(l, "hint") || strings.Contains(l, "description") || strings.Contains(l, "message") {
		return "文本"
	}
	if strings.Contains(l, "disabled") || strings.Contains(l, "readonly") || strings.Contains(l, "closable") || strings.Contains(l, "check") || strings.Contains(l, "multiple") || strings.Contains(l, "allow") || strings.Contains(l, "click") {
		return "行为"
	}
	return "参数设置"
}

func lowerFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToLower(s[:1]) + s[1:]
}

// literal default extraction from AST
func litString(e ast.Expr) (string, bool) {
	lit, ok := e.(*ast.BasicLit)
	if ok && lit.Kind == token.STRING {
		s, err := strconv.Unquote(lit.Value)
		return s, err == nil
	}
	return "", false
}

func litNumber(e ast.Expr) (float64, bool) {
	if u, ok := e.(*ast.UnaryExpr); ok && u.Op == token.SUB {
		if n, ok := litNumber(u.X); ok {
			return -n, true
		}
	}
	lit, ok := e.(*ast.BasicLit)
	if !ok || (lit.Kind != token.INT && lit.Kind != token.FLOAT) {
		return 0, false
	}
	n, err := strconv.ParseFloat(lit.Value, 64)
	return n, err == nil
}

func litBool(e ast.Expr) (bool, bool) {
	switch e.(type) {
	case *ast.Ident:
		s := identName(e)
		if s == "true" {
			return true, true
		}
		if s == "false" {
			return false, true
		}
	}
	return false, false
}

func litColor(e ast.Expr) (string, bool) {
	ce, ok := e.(*ast.CallExpr)
	if !ok || len(ce.Args) < 3 {
		return "", false
	}
	sel, ok := ce.Fun.(*ast.SelectorExpr)
	if !ok || (sel.Sel.Name != "RGB" && sel.Sel.Name != "RGBA") {
		return "", false
	}
	r, ok1 := litNumber(ce.Args[0])
	g, ok2 := litNumber(ce.Args[1])
	b, ok3 := litNumber(ce.Args[2])
	if !ok1 || !ok2 || !ok3 {
		return "", false
	}
	return fmt.Sprintf("#%02x%02x%02x", int(r), int(g), int(b)), true
}

func litStringSlice(e ast.Expr) ([]string, bool) {
	cl, ok := e.(*ast.CompositeLit)
	if !ok {
		return nil, false
	}
	out := []string{}
	for _, el := range cl.Elts {
		if kv, ok := el.(*ast.KeyValueExpr); ok {
			el = kv.Value
		}
		s, ok := litString(el)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

func unwrapAddr(e ast.Expr) ast.Expr {
	if u, ok := e.(*ast.UnaryExpr); ok && u.Op == token.AND {
		return u.X
	}
	return e
}

func compositeKVMap(e ast.Expr) map[string]ast.Expr {
	cl, ok := unwrapAddr(e).(*ast.CompositeLit)
	if !ok {
		return nil
	}
	m := map[string]ast.Expr{}
	for _, el := range cl.Elts {
		kv, ok := el.(*ast.KeyValueExpr)
		if !ok {
			continue
		}
		m[identName(kv.Key)] = kv.Value
	}
	return m
}

func enumValueFromExpr(e ast.Expr, opts []EnumOptMeta) (string, bool) {
	sel, ok := e.(*ast.SelectorExpr)
	if !ok {
		return "", false
	}
	for _, o := range opts {
		if o.Value == sel.Sel.Name {
			return o.Value, true
		}
	}
	return "", false
}

func runePropType(name string) bool {
	l := strings.ToLower(name)
	return l == "separator" || l == "trigger" || l == "groupseparator"
}

func (ex *extractor) scalarValueType(ctx *typeCtx, t types.Type, fieldName string) (ValueTypeMeta, any, string, bool) {
	if isIconType(ctx, t) {
		return ValueTypeMeta{Kind: "icon"}, "", "", true
	}
	if isColorType(t) {
		return ValueTypeMeta{Kind: "color"}, "#000000", "", true
	}
	if opts, _ := ex.enumForType(ctx, t); len(opts) > 0 {
		return ValueTypeMeta{Kind: "enum", Options: opts}, enumZeroOrFirst(opts, ex, t), "", true
	}
	if n, isNamed := asNamed(t); isNamed && n.Obj().Pkg() != nil {
		// Named types (e.g. gfx.Scope) without enum constants should not be emitted as raw numbers.
		return ValueTypeMeta{}, nil, "", false
	}
	b, ok := types.Unalias(t).Underlying().(*types.Basic)
	if !ok {
		return ValueTypeMeta{}, nil, "", false
	}
	switch b.Kind() {
	case types.String:
		return ValueTypeMeta{Kind: "string"}, "", "", true
	case types.Bool:
		return ValueTypeMeta{Kind: "bool"}, false, "", true
	default:
		if k, ok := isNumericBasic(t); ok {
			if k == types.Int32 && runePropType(fieldName) {
				return ValueTypeMeta{Kind: "string"}, "", "rune", true
			}
			return ValueTypeMeta{Kind: "number"}, float64(0), "", true
		}
	}
	return ValueTypeMeta{}, nil, "", false
}

func (ex *extractor) structProps(ctx *typeCtx, st *types.Struct, named *types.Named, defaults map[string]ast.Expr, paramIndex int, depth int) ([]PropMeta, []SlotMeta) {
	props := []PropMeta{}
	slots := []SlotMeta{}
	docs := ex.fieldDocs[named]
	for i := 0; i < st.NumFields(); i++ {
		f := st.Field(i)
		if !f.Exported() || st.Field(i).Embedded() {
			continue
		}
		ft := f.Type()
		fname := f.Name()
		doc := docs[fname]
		lbl := labelFor(fname, doc, false)
		slotID := lowerFirst(fname)
		if fname == "Child" {
			slotID = "content"
		}

		if isNoArgClosure(ft) {
			hide := depth > 0 // inside objectList items: omit closures from item literal
			if !hide {
				props = append(props, PropMeta{
					Key: "slot_" + slotID, Label: lbl, Category: "内容槽", Type: ValueTypeMeta{Kind: "string"},
					Default: "", Source: "specSlot", FieldName: fname, SlotID: slotID, Hidden: true,
					ParamIndex: paramIndex, Description: doc,
				})
				slots = append(slots, SlotMeta{ID: slotID, Label: lbl, DefaultMode: "flow", Direction: "column"})
			}
			continue
		}
		if isIconType(ctx, ft) {
			props = append(props, PropMeta{Key: fname, Label: lbl, Category: "外观", Description: doc, Type: ValueTypeMeta{Kind: "icon"}, Default: "", Source: "specField", FieldName: fname, ParamIndex: paramIndex})
			continue
		}
		if isColorType(ft) {
			def := "#000000"
			if defaults != nil {
				if e, ok := defaults[fname]; ok {
					if hx, ok := litColor(e); ok {
						def = hx
					}
				}
			}
			props = append(props, PropMeta{Key: fname, Label: lbl, Category: "外观", Description: doc, Type: ValueTypeMeta{Kind: "color"}, Default: def, Source: "specField", FieldName: fname, ParamIndex: paramIndex})
			continue
		}
		if opts, _ := ex.enumForType(ctx, ft); len(opts) > 0 {
			vt := ValueTypeMeta{Kind: "enum", Options: opts}
			def := enumZeroOrFirst(opts, ex, ft)
			if defaults != nil {
				if e, ok := defaults[fname]; ok {
					if ev, ok := enumValueFromExpr(e, opts); ok {
						def = ev
					}
				}
			}
			props = append(props, PropMeta{Key: fname, Label: lbl, Category: "外观", Description: doc, Type: vt, Default: def, Source: "specField", FieldName: fname, ParamIndex: paramIndex})
			continue
		}
		if sl, ok := asSlice(ft); ok {
			if isStringType(sl.Elem()) {
				def := []string{}
				if defaults != nil {
					if e, ok := defaults[fname]; ok {
						if ss, ok := litStringSlice(e); ok {
							def = ss
						}
					}
				}
				props = append(props, PropMeta{Key: fname, Label: lbl, Category: "集合与数据", Description: doc, Type: ValueTypeMeta{Kind: "stringList"}, Default: def, Source: "specField", FieldName: fname, GoTypeStr: ctx.typeString(ft), ParamIndex: paramIndex})
				continue
			}
			if depth == 0 {
				if inamed := namedOf(sl.Elem()); inamed != nil {
					if ist, ok := inamed.Underlying().(*types.Struct); ok {
						subProps, _ := ex.structProps(ctx, ist, inamed, nil, 0, depth+1)
						kept := []PropMeta{}
						for _, sp := range subProps {
							if sp.Source == "specSlot" || sp.Type.Kind == "objectList" || sp.Type.Kind == "goExpr" || sp.Hidden {
								continue
							}
							sp.Category = "项字段"
							kept = append(kept, sp)
						}
						if len(kept) > 0 && len(kept) <= 14 {
							defItems := ex.defaultObjectList(ctx, kept, defaults[fname])
							props = append(props, PropMeta{
								Key: fname, Label: lbl, Category: "集合与数据", Description: doc,
								Type: ValueTypeMeta{Kind: "objectList", ItemFields: kept},
								Default: defItems, Source: "specField", FieldName: fname, GoTypeStr: ctx.typeString(ft), ParamIndex: paramIndex,
							})
							continue
						}
					}
				}
			}
			continue
		}
		vt, def, goKind, ok := ex.scalarValueType(ctx, ft, fname)
		if !ok {
			continue
		}
		if defaults != nil {
			if e, ok := defaults[fname]; ok {
				def = applyLiteralDefault(e, vt, def)
			}
		}
		props = append(props, PropMeta{Key: fname, Label: lbl, Category: categoryFor(fname, vt), Description: doc, Type: vt, Default: def, GoKind: goKind, Source: "specField", FieldName: fname, ParamIndex: paramIndex})
	}
	return props, slots
}

func applyLiteralDefault(e ast.Expr, vt ValueTypeMeta, fallback any) any {
	switch vt.Kind {
	case "string":
		if s, ok := litString(e); ok {
			return s
		}
	case "number":
		if n, ok := litNumber(e); ok {
			return n
		}
	case "bool":
		if b, ok := litBool(e); ok {
			return b
		}
	case "stringList":
		if ss, ok := litStringSlice(e); ok {
			out := []string{}
			out = append(out, ss...)
			return out
		}
	}
	return fallback
}

func (ex *extractor) defaultObjectList(ctx *typeCtx, fields []PropMeta, sampleExpr ast.Expr) []map[string]any {
	if sampleExpr != nil {
		if cl, ok := sampleExpr.(*ast.CompositeLit); ok && len(cl.Elts) > 0 {
			out := []map[string]any{}
			for idx, el := range cl.Elts {
				if idx >= 6 {
					break
				}
				m := map[string]any{}
				for _, f := range fields {
					m[f.Key] = f.Default
				}
				if kvCl, ok := unwrapAddr(el).(*ast.CompositeLit); ok {
					keyed := true
					for _, e := range kvCl.Elts {
						if _, ok := e.(*ast.KeyValueExpr); !ok {
							keyed = false
							break
						}
					}
					if keyed {
						for _, e := range kvCl.Elts {
							kv := e.(*ast.KeyValueExpr)
							k := identName(kv.Key)
							for _, f := range fields {
								if f.Key == k {
									m[k] = applyLiteralDefault(kv.Value, f.Type, f.Default)
								}
							}
						}
					} else {
						// positional: map exported field order using fields order only if same count
						if len(kvCl.Elts) == len(fields) {
							for i, f := range fields {
								m[f.Key] = applyLiteralDefault(kvCl.Elts[i], f.Type, f.Default)
							}
						}
					}
				}
				out = append(out, m)
			}
			if len(out) > 0 {
				return out
			}
		}
	}
	// Default 2 sample rows for a lively preview
	rows := []map[string]any{}
	for r := 0; r < 2; r++ {
		m := map[string]any{}
		for _, f := range fields {
			m[f.Key] = f.Default
			if f.Type.Kind == "string" {
				m[f.Key] = fmt.Sprintf("%s%d", labelFor(f.Key, "", false), r+1)
			}
		}
		rows = append(rows, m)
	}
	return rows
}

var chainMethodDeny = map[string]bool{
	"View": true, "Reset": true, "FieldID": true, "ID": true, "Bind": true, "BindField": true,
	"Composition": true, "Select": true, "ActiveSlot": true, "Edit": true, "Labels": true,
	"State": true, "Focus": true,
}

// chainProps collects fluent chain methods on type t (pointer or value handle type).
func (ex *extractor) chainProps(ctx *typeCtx, recvType types.Type, paramIndex int, source string) []PropMeta {
	props := []PropMeta{}
	ms := types.NewMethodSet(recvType)
	for i := 0; i < ms.Len(); i++ {
		sel := ms.At(i)
		name := sel.Obj().Name()
		if chainMethodDeny[name] || !token.IsExported(name) {
			continue
		}
		fn, ok := sel.Obj().(*types.Func)
		if !ok {
			continue
		}
		sig, ok := fn.Type().(*types.Signature)
		if !ok || sig.Results().Len() != 1 {
			continue
		}
		resType := sig.Results().At(0).Type()
		if !types.Identical(resType, recvType) {
			continue
		}
		doc := ex.methodDocs[fn]
		lbl := labelFor(name, doc, false)
		if sig.Params().Len() == 0 {
			props = append(props, PropMeta{
				Key: "h_" + name, Label: lbl, Category: categoryFor(name, ValueTypeMeta{Kind: "bool"}), Description: doc,
				Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: source, MethodName: name, ParamIndex: paramIndex, NoArgMethod: true,
			})
			continue
		}
		if sig.Variadic() || sig.Params().Len() > 2 {
			continue
		}
		if sig.Params().Len() == 1 {
			pt := sig.Params().At(0).Type()
			vt, def, goKind, ok := ex.scalarValueType(ctx, pt, name)
			if !ok || vt.Kind == "objectList" {
				continue
			}
			props = append(props, PropMeta{
				Key: "h_" + name, Label: lbl, Category: categoryFor(name, vt), Description: doc,
				Type: vt, Default: def, GoKind: goKind, Source: source, MethodName: name, ParamIndex: paramIndex,
			})
			continue
		}
		if sig.Params().Len() == 2 {
			t1, t2 := sig.Params().At(0).Type(), sig.Params().At(1).Type()
			_, ok1 := isNumericBasic(t1)
			_, ok2 := isNumericBasic(t2)
			if ok1 && ok2 {
				p1 := PropMeta{Key: "h_" + name + "1", Label: lbl + " 1", Category: "参数设置", Description: doc, Type: ValueTypeMeta{Kind: "number"}, Default: float64(1), Source: source, MethodName: name, MethodPairIndex: 1, ParamIndex: paramIndex}
				p2 := PropMeta{Key: "h_" + name + "2", Label: lbl + " 2", Category: "参数设置", Type: ValueTypeMeta{Kind: "number"}, Default: float64(1), Source: source, MethodName: name, MethodPairIndex: 2, ParamIndex: paramIndex}
				if name == "Ratio" || name == "Range" {
					p1.Default = float64(16)
					p2.Default = float64(9)
					p1.Label = "比例分子 / 最小值"
					p2.Label = "比例分母 / 最大值"
				}
				props = append(props, p1, p2)
			}
		}
	}
	return props
}

func (ex *extractor) optionProps(ctx *typeCtx, uiPkg *packages.Package) []PropMeta {
	props := []PropMeta{}
	if uiPkg == nil {
		return props
	}
	scope := uiPkg.Types.Scope()
	for _, name := range scope.Names() {
		obj, ok := scope.Lookup(name).(*types.Func)
		if !ok || !token.IsExported(name) {
			continue
		}
		sig, ok := obj.Type().(*types.Signature)
		if !ok || sig.Results().Len() != 1 || sig.Variadic() || sig.Params().Len() > 1 {
			continue
		}
		rt := sig.Results().At(0).Type()
		rn := namedOf(rt)
		if rn == nil || rn.Obj().Name() != "Option" || strings.HasSuffix(rn.Obj().Pkg().Path(), "/ui") == false && !strings.HasSuffix(rn.Obj().Pkg().Path(), "/base") {
			continue
		}
		// Exclude Option constructors unrelated to text/select styling (e.g. internal options)
		doc := ex.methodDocs[obj]
		lbl := name
		_ = doc
		if sig.Params().Len() == 0 {
			props = append(props, PropMeta{
				Key: "opt_" + name, Label: lbl, Category: "选项参数 (Option)", Description: name,
				Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "option",
				MethodName: name, OptionCall: uiPkg.Name + "." + name + "()", AlwaysEmit: false,
			})
			ctx.qual(uiPkg.Types)
			continue
		}
		pt := sig.Params().At(0).Type()
		vt, def, goKind, ok := ex.scalarValueType(ctx, pt, name)
		if !ok || vt.Kind == "enum" || vt.Kind == "color" {
			continue
		}
		props = append(props, PropMeta{
			Key: "opt_" + name, Label: lbl, Category: "选项参数 (Option)",
			Type: vt, Default: def, GoKind: goKind, Source: "option",
			MethodName: name, OptionCall: uiPkg.Name + "." + name + "({value})",
		})
	}
	sort.Slice(props, func(i, j int) bool { return props[i].Key < props[j].Key })
	return props
}

func cleanMethodSuffix(name string) string {
	return name
}

func eventMetaID(name string) (id, label, suffix string) {
	switch name {
	case "Changed":
		return "change", "OnChange", "Change"
	case "Clicked":
		return "click", "OnClick", "Click"
	case "ActionClicked":
		return "action", "OnActionClick", "ActionClick"
	case "Submitted":
		return "submit", "OnSubmit", "Submit"
	case "Closed":
		return "close", "OnClose", "Close"
	case "Confirmed":
		return "confirm", "OnConfirm", "Confirm"
	case "Cancelled":
		return "cancel", "OnCancel", "Cancel"
	case "Chosen":
		return "chosen", "OnChosen", "Chosen"
	}
	return strings.ToLower(name[:1]) + name[1:], "On" + name, cleanMethodSuffix(name)
}

func (ex *extractor) handleEvents(handlePtrType types.Type, handleFieldToken string) []EventMeta {
	out := []EventMeta{}
	seen := map[string]bool{}
	allowedNames := map[string]bool{
		"Changed": true, "Clicked": true, "ActionClicked": true, "Submitted": true,
		"Closed": true, "Confirmed": true, "Cancelled": true, "Chosen": true,
	}
	ms := types.NewMethodSet(handlePtrType)
	for i := 0; i < ms.Len(); i++ {
		sel := ms.At(i)
		name := sel.Obj().Name()
		if !allowedNames[name] {
			continue
		}
		fn, ok := sel.Obj().(*types.Func)
		if !ok {
			continue
		}
		sig, ok := fn.Type().(*types.Signature)
		if !ok || sig.Params().Len() != 0 {
			continue
		}
		nres := sig.Results().Len()
		id, lbl, suf := eventMetaID(name)
		doc := ex.methodDocs[fn]
		if nres == 1 && isBoolType(sig.Results().At(0).Type()) {
			out = append(out, EventMeta{
				ID: id, Label: lbl, DefaultSuffix: suf, Kind: "handleMethod",
				Expr: fmt.Sprintf("m.{%s}.%s()", handleFieldToken, name), Description: doc,
			})
			seen[id] = true
		} else if nres == 2 && isBoolType(sig.Results().At(1).Type()) {
			rt := sig.Results().At(0).Type()
			ev := EventMeta{
				ID: id, Label: lbl, DefaultSuffix: suf, Kind: "handleMethod",
				Expr: fmt.Sprintf("m.{%s}.%s()", handleFieldToken, name),
				Unpack: true, UnpackNames: []string{"v"}, OkName: "ok", Description: doc,
			}
			if isStringType(rt) {
				ev.TextExpr = "v"
			} else if k, ok := isNumericBasic(rt); ok {
				if k == types.Float32 || k == types.Float64 {
					ev.ValueExpr = "v"
				} else {
					ev.IndexExpr = "v"
				}
			} else {
				continue
			}
			out = append(out, ev)
			seen[id] = true
		}
	}
	_ = seen
	return out
}

func (ex *extractor) handleEventsDedup(base []EventMeta) []EventMeta {
	return base
}

func (ex *extractor) makeHandleFieldProp() PropMeta {
	return PropMeta{Key: "handleField", Label: "控件句柄字段名 (*Handle)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"}
}

func (ex *extractor) handleFieldVarProp(existing []PropMeta, key, label, suffix string) (string, []PropMeta) {
	for _, p := range existing {
		if p.Key == key {
			return key, existing
		}
	}
	p := PropMeta{Key: key, Label: label, Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"}
	return key, append(existing, p)
}

// ---- main entry extraction ----

func (ex *extractor) extractEntry(id, title, cat, summary, usage, sourceFile string, examples []string) EntryMeta {
	e := EntryMeta{
		CatalogID: id, Title: title, TitleZh: title, Category: cat, SummaryZh: summary, SourceFile: sourceFile,
		Kind: "recipe", Placement: "child", ReturnKind: "box",
		Props: []PropMeta{}, Events: []EventMeta{}, Imports: []ImportMeta{},
		Reason: "",
	}
	ctx := newTypeCtx(ex)
	_ = ctx

	if strings.TrimSpace(usage) == "" {
		// Try to recover a page snippet from examples that contains .View( or ui.
		for _, sn := range examples {
			if strings.Contains(sn, ".View(") {
				usage = sn
				break
			}
		}
	}
	if strings.TrimSpace(usage) == "" {
		e.Reason = "官方未提供页面级调用表达式（画布配方或需代码组合）"
		return finalizeMetaEntry(e, ctx)
	}

	rootCall, steps, ok := parseLastCall(usage)
	if !ok {
		e.Reason = "入口表达式解析失败或非单个控件调用"
		return finalizeMetaEntry(e, ctx)
	}

	// Identify root call kind: package function vs handle method
	sel, isSel := rootCall.Fun.(*ast.SelectorExpr)
	if !isSel {
		e.Reason = "入口不是包函数或方法选择器调用"
		return finalizeMetaEntry(e, ctx)
	}

	// Collect package imports for qualifier mapping on typeCtx: use package names as qualifier keys in TypeString
	// Note types.TypeString qualifier callback receives *types.Package and returns string; we map path to package name and register import.

	if xIdent, ok := sel.X.(*ast.Ident); ok {
		// Check whether xIdent is a package name of a loaded viva package or a local variable.
		pkg := ex.resolvePkgForIdent(xIdent.Name, sourceFile)
		if pkg != nil {
			if fnObj, ok := pkg.Types.Scope().Lookup(sel.Sel.Name).(*types.Func); ok {
				if ex.planPackageFunc(&e, ctx, pkg, fnObj, rootCall.Args, sourceFile) {
					_ = steps
					return finalizeMetaEntry(e, ctx)
				}
				// If planning failed, e.Reason holds why; still finalize.
				return finalizeMetaEntry(e, ctx)
			}
		}
	}

	// Handle method call: m.xxx.View(...) or similar method on model handle
	if ex.tryPlanHandleMethod(&e, ctx, rootCall, sourceFile) {
		return e
	}
	_ = steps
	return finalizeMetaEntry(e, ctx)
}

func (ex *extractor) resolvePkgForIdent(name, sourceFile string) *packages.Package {
	// Prefer package that matches sourceFile dir if its Name matches ident name
	srcDir := filepath.Clean(filepath.Join(ex.vivaRoot, filepath.Dir(sourceFile)))
	if p, ok := ex.dirToPkg[srcDir]; ok && p.Name == name {
		return p
	}
	// Exact name match among non-internal viva packages (ui, card, etc.)
	if p, ok := ex.nameToPkg[name]; ok && !strings.Contains(p.PkgPath, "/internal/") {
		return p
	}
	for _, p := range ex.pkgs {
		if p.Name == name && strings.HasPrefix(p.PkgPath, "github.com/vivaui/viva") && !strings.Contains(p.PkgPath, "/internal/") {
			return p
		}
	}
	return nil
}

func parseLastCall(usage string) (*ast.CallExpr, []*ast.CallExpr, bool) {
	src := "package tmp\nfunc _() {\n" + usage + "\n}\n"
	af, err := parser.ParseFile(token.NewFileSet(), "", src, 0)
	if err != nil || len(af.Decls) == 0 {
		return nil, nil, false
	}
	fd, ok := af.Decls[0].(*ast.FuncDecl)
	if !ok || fd.Body == nil || len(fd.Body.List) == 0 {
		return nil, nil, false
	}
	var lastExpr ast.Expr
	// Prefer last ExprStmt call, else last AssignStmt RHS call
	for i := len(fd.Body.List) - 1; i >= 0; i-- {
		st := fd.Body.List[i]
		switch s := st.(type) {
		case *ast.ExprStmt:
			lastExpr = s.X
		case *ast.AssignStmt:
			if len(s.Rhs) > 0 {
				lastExpr = s.Rhs[len(s.Rhs)-1]
			}
		}
		if lastExpr != nil {
			if _, isCall := lastExpr.(*ast.CallExpr); isCall {
				break
			}
		}
		lastExpr = nil
	}
	ce, ok := lastExpr.(*ast.CallExpr)
	if !ok {
		return nil, nil, false
	}
	// Walk chain innermost-first
	var rev []*ast.CallExpr
	cur := ce
	for {
		rev = append(rev, cur)
		sel, ok := cur.Fun.(*ast.SelectorExpr)
		if !ok {
			break
		}
		next, ok := sel.X.(*ast.CallExpr)
		if !ok {
			break
		}
		cur = next
	}
	steps := make([]*ast.CallExpr, len(rev))
	for i, c := range rev {
		steps[len(rev)-1-i] = c
	}
	return steps[0], steps, true
}

func (ex *extractor) planPackageFunc(e *EntryMeta, ctx *typeCtx, pkg *packages.Package, fn *types.Func, callArgs []ast.Expr, sourceFile string) bool {
	sig, ok := fn.Type().(*types.Signature)
	if !ok {
		e.Reason = "函数签名不可用"
		return false
	}
	if !sigArgsMatch(sig, len(callArgs)) {
		e.Reason = fmt.Sprintf("参数数量不匹配: 签名 %d 实参 %d", sig.Params().Len(), len(callArgs))
		return false
	}
	// Check result types
	res := sig.Results()
	retKind, resultBoxField, boolFields := classifyResults(ex, ctx, res)
	if retKind == "other" {
		e.Reason = "入口返回值不是 Box/Result/布尔弹层，属于工具或辅助函数"
		e.Kind = "recipe"
		return false
	}
	if retKind == "resultBox" {
		// Keep events from result bool fields later
		_ = boolFields
	}

	ctx.qual(pkg.Types)
	e.FuncPkgPath = pkg.PkgPath
	e.FuncPkgName = pkg.Name
	e.FuncName = fn.Name()
	e.Kind = "funcBox"
	e.ReturnKind = retKind
	e.ResultBoxField = resultBoxField
	e.ResultVar = "res"
	if retKind == "boolCall" || retKind == "voidCall" {
		e.Placement = "formOverlay"
		// Treat like an overlay Box-producing declaration for codegen purposes via custom emitter
	}

	// Box chain from call args:
	if !ex.planArgsInto(e, ctx, sig, callArgs) {
		e.Kind = "recipe"
		return false
	}

	// Spec slot closures for spec fields: register into e.Slots from props where Source == specSlot
	for _, p := range e.Props {
		if p.Source == "specSlot" && !containsSlot(e.Slots, p.SlotID) {
			e.Slots = append(e.Slots, SlotMeta{ID: p.SlotID, Label: labelFor(p.FieldName, "", false), DefaultMode: "flow", Direction: "column"})
		}
	}
	if retKind == "boolCall" || retKind == "voidCall" {
		e.Placement = "formOverlay"
	}
	// Events
	if e.ReturnKind == "box" {
		e.Events = append(e.Events, EventMeta{ID: "click", Label: "OnClick", DefaultSuffix: "Click", Kind: "boxChain", Expr: "b.Clicked()"})
	}
	if retKind == "resultBox" {
		resNamed := namedOf(res.At(0).Type())
		if resNamed != nil {
			if st, ok := resNamed.Underlying().(*types.Struct); ok {
				for i := 0; i < st.NumFields(); i++ {
					f := st.Field(i)
					if f.Exported() && isBoolType(f.Type()) {
						id := lowerFirst(f.Name())
						suf := f.Name()
						lbl := "On" + f.Name()
						if f.Name() == "Closed" {
							id, suf, lbl = "closed", "Closed", "OnClosed"
						} else if f.Name() == "Toggled" {
							id, suf, lbl = "toggled", "Toggled", "OnToggled"
						}
						e.Events = append(e.Events, EventMeta{
							ID: id, Label: lbl, DefaultSuffix: suf, Kind: "resultBool", Expr: "{res}." + f.Name(),
							Description: "组件结果字段 " + f.Name(),
						})
					}
				}
			}
		}
	}
	if len(e.Events) > 0 {
		e.DefaultEvent = e.Events[0].ID
	}
	e.Imports = ctx.importList()
	return true
}

func classifyResults(ex *extractor, ctx *typeCtx, res *types.Tuple) (kind, boxField string, boolFields []string) {
	if res.Len() == 1 {
		rt := res.At(0).Type()
		if namedIsBox(rt) {
			return "box", "", nil
		}
		if n := namedOf(rt); n != nil && !strings.HasPrefix(n.Obj().Name(), "Chan") {
			if st, ok := n.Underlying().(*types.Struct); ok {
				for i := 0; i < st.NumFields(); i++ {
					if isUIBoxValue(st.Field(i).Type()) {
						boxField = st.Field(i).Name()
						break
					}
				}
				if boxField != "" {
					return "resultBox", boxField, nil
				}
			}
		}
	}
	if res.Len() == 1 && isBoolType(res.At(0).Type()) {
		return "boolCall", "", nil
	}
	if res.Len() == 0 {
		return "voidCall", "", nil
	}
	return "other", "", nil
}

func namedIsBox(t types.Type) bool {
	return isUIBoxValue(t)
}

func sigArgsMatch(sig *types.Signature, n int) bool {
	np := sig.Params().Len()
	if sig.Variadic() {
		return n >= np-1
	}
	return n == np
}

func containsSlot(slots []SlotMeta, id string) bool {
	for _, s := range slots {
		if s.ID == id {
			return true
		}
	}
	return false
}

func (ex *extractor) tryPlanHandleMethod(e *EntryMeta, ctx *typeCtx, rootCall *ast.CallExpr, sourceFile string) bool {
	sel := rootCall.Fun.(*ast.SelectorExpr)
	methodName := sel.Sel.Name
	// Package dir for sourceFile: if sourceFile is dir-like (ui/rate/rate.go) use its dir
	srcDir := filepath.Clean(filepath.Join(ex.vivaRoot, filepath.Dir(sourceFile)))
	var candPkgs []*packages.Package
	if p, ok := ex.dirToPkg[srcDir]; ok && strings.HasPrefix(p.PkgPath, "github.com/vivaui/viva") {
		candPkgs = append(candPkgs, p)
	}

	for _, pkg := range candPkgs {
		var handleNamed *types.Named
		for _, nm := range pkg.Types.Scope().Names() {
			tn, ok := pkg.Types.Scope().Lookup(nm).(*types.TypeName)
			if !ok {
				continue
			}
			named, ok := tn.Type().(*types.Named)
			if !ok {
				continue
			}
			if _, ok := named.Underlying().(*types.Struct); !ok {
				continue
			}
			ms := types.NewMethodSet(types.NewPointer(named))
			for i := 0; i < ms.Len(); i++ {
				s := ms.At(i)
				if s.Obj().Name() != methodName {
					continue
				}
				if fn, ok := s.Obj().(*types.Func); ok {
					if sig, ok := fn.Type().(*types.Signature); ok && sigArgsMatch(sig, len(rootCall.Args)) {
						// For generic names like View require View method on handle to have simple params
						handleNamed = named
						break
					}
				}
			}
			if handleNamed != nil {
				break
			}
		}
		if handleNamed == nil {
			continue
		}
		// Find method signature
		ms := types.NewMethodSet(types.NewPointer(handleNamed))
		var sig *types.Signature
		for i := 0; i < ms.Len(); i++ {
			s := ms.At(i)
			if s.Obj().Name() == methodName {
				if fn, ok := s.Obj().(*types.Func); ok {
					if s2, ok := fn.Type().(*types.Signature); ok && sigArgsMatch(s2, len(rootCall.Args)) {
						sig = s2
						break
					}
				}
			}
		}
		if sig == nil {
			continue
		}
		// Find constructor New or NewXxx returning *handleNamed
		ctorExpr, needsField, ctorOK := ex.findHandleCtor(ctx, pkg, handleNamed)
		if !ctorOK {
			// Fallback to &pkg.Type{} literal
			ptrType := types.NewPointer(handleNamed)
			ctorExpr = "&" + ctx.typeString(ptrType) + "{}"
		}

		resKind, boxField, _ := classifyResults(ex, ctx, sig.Results())
		if resKind != "box" && resKind != "resultBox" && resKind != "voidCall" && resKind != "boolCall" {
			continue
		}

		// Work on a clean local candidate entry so failed attempts never leak state into e.
		cand := *e
		cctx := newTypeCtx(ex)
		// Re-resolve ctor using cctx so imports land in cctx
		ctorExpr, needsField, ctorOK = ex.findHandleCtor(cctx, pkg, handleNamed)
		if !ctorOK {
			ctorExpr = "&" + cctx.typeString(handleNamed) + "{}"
		}
		cand.Kind = "handleView"
		cand.ReturnKind = resKind
		cand.ResultBoxField = boxField
		cand.ResultVar = "res"
		cand.Placement = "child"
		if resKind == "voidCall" || resKind == "boolCall" {
			cand.Placement = "formOverlay"
		}
		cand.FuncPkgPath = pkg.PkgPath
		cand.FuncPkgName = pkg.Name
		cand.FuncName = methodName
		cand.HandleTypeGo = cctx.typeString(types.NewPointer(handleNamed))
		cand.HandleCtor = ctorExpr
		cand.HandleCtorNeedsField = needsField
		cand.Props = nil
		cand.Args = nil
		cand.Slots = nil
		cand.Events = nil
		cand.ExtraFields = nil
		cand.StateFields = nil
		cand.SpecTypeGo = ""

		if strings.Contains(ctorExpr, "{multiState}") {
			if fnObj, ok := pkg.Types.Scope().Lookup("New").(*types.Func); ok {
				if csig, ok := asSignature(fnObj.Type()); ok && csig.Params().Len() == 1 {
					et := derefType(csig.Params().At(0).Type())
					cand.StateFields = append(cand.StateFields, StateFieldMeta{FieldNameProp: "multiStateField", GoType: cctx.typeString(et), InitMode: "zeroValue"})
					cand.Props = append(cand.Props, PropMeta{Key: "multiStateField", Label: "MultiSelectState 字段名", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
				}
			}
		}

		chain := ex.chainProps(cctx, types.NewPointer(handleNamed), 0, "handleChain")
		cand.Props = append(cand.Props, ex.makeHandleFieldProp())
		cand.Props = append(cand.Props, chain...)

		if !ex.planArgsInto(&cand, cctx, sig, rootCall.Args) {
			// restore base reason into e so caller can report meaningful cause
			e.Reason = cand.Reason
			continue
		}
		for _, p := range cand.Props {
			if p.Source == "specSlot" && !containsSlot(cand.Slots, p.SlotID) {
				cand.Slots = append(cand.Slots, SlotMeta{ID: p.SlotID, Label: labelFor(p.FieldName, "", false), DefaultMode: "flow", Direction: "column"})
			}
		}

		// Events from handle methods
		hEvents := ex.handleEvents(types.NewPointer(handleNamed), "handleField")
		cand.Events = append(cand.Events, hEvents...)
		hasClick := false
		for _, ev := range cand.Events {
			if ev.ID == "click" {
				hasClick = true
			}
		}
		if (cand.ReturnKind == "box" || cand.ReturnKind == "resultBox") && !hasClick {
			cand.Events = append(cand.Events, EventMeta{ID: "click", Label: "OnClick", DefaultSuffix: "Click", Kind: "boxChain", Expr: "b.Clicked()"})
		}
		if len(cand.Events) > 0 {
			// Prefer handle method event for double click default when available
			cand.DefaultEvent = cand.Events[0].ID
			for _, ev := range cand.Events {
				if ev.Kind == "handleMethod" {
					cand.DefaultEvent = ev.ID
					break
				}
			}
		}
		cand.Imports = cctx.importList()
		*e = finalizeMetaEntry(cand, cctx)
		return true
	}
	if e.Reason == "" {
		e.Reason = "未找到匹配的句柄类型、构造器或可自动建模的参数签名"
	}
	e.Kind = "recipe"
	return false
}

func (ex *extractor) findHandleCtor(ctx *typeCtx, pkg *packages.Package, target *types.Named) (string, bool, bool) {
	pkgQual := ctx.qual(pkg.Types)
	ptrT := types.NewPointer(target)
	// Try New first, then any NewXxx
	var candidates []*types.Func
	if f, ok := pkg.Types.Scope().Lookup("New").(*types.Func); ok {
		candidates = append(candidates, f)
	}
	for _, nm := range pkg.Types.Scope().Names() {
		if strings.HasPrefix(nm, "New") && nm != "New" {
			if f, ok := pkg.Types.Scope().Lookup(nm).(*types.Func); ok {
				candidates = append(candidates, f)
			}
		}
	}
	for _, f := range candidates {
		sig, ok := f.Type().(*types.Signature)
		if !ok || sig.Variadic() || sig.Results().Len() != 1 || sig.TypeParams().Len() > 0 {
			continue
		}
		if !types.Identical(sig.Results().At(0).Type(), ptrT) {
			continue
		}
		switch sig.Params().Len() {
		case 0:
			return pkgQual + "." + f.Name() + "()", false, true
		case 1:
			if isUIFieldPtr(sig.Params().At(0).Type()) {
				return pkgQual + "." + f.Name() + "({field})", true, true
			}
			if pt, ok := asPointer(sig.Params().At(0).Type()); ok {
				if n := namedOf(pt.Elem()); n != nil && n.Obj().Name() == "MultiSelectState" {
					return pkgQual + "." + f.Name() + "({multiState})", false, true
				}
			}
		}
	}
	return "", false, false
}

func (ex *extractor) planArgsInto(e *EntryMeta, ctx *typeCtx, sig *types.Signature, callArgs []ast.Expr) bool {
	usedKeys := map[string]bool{}
	for _, p := range e.Props {
		usedKeys[p.Key] = true
	}
	addProp := func(p PropMeta) string {
		base := p.Key
		if base == "" {
			base = "prop"
		}
		key := base
		n := 2
		for usedKeys[key] {
			key = fmt.Sprintf("%s%d", base, n)
			n++
		}
		p.Key = key
		usedKeys[key] = true
		e.Props = append(e.Props, p)
		return key
	}
	addExtraField := func(ef ExtraFieldMeta) {
		for i, old := range e.ExtraFields {
			if old.PropKey == ef.PropKey {
				e.ExtraFields[i] = ef
				return
			}
		}
		e.ExtraFields = append(e.ExtraFields, ef)
	}
	ensureProp := func(p PropMeta) {
		if !usedKeys[p.Key] {
			usedKeys[p.Key] = true
			e.Props = append(e.Props, p)
		}
	}

	np := sig.Params().Len()
	for i := 0; i < np; i++ {
		pv := sig.Params().At(i)
		t := pv.Type()
		pname := pv.Name()
		var argExpr ast.Expr
		if i < len(callArgs) {
			argExpr = callArgs[i]
		}

		if sig.Variadic() && i == np-1 {
			if sl, ok := asSlice(t); ok {
				rn := namedOf(sl.Elem())
				if rn != nil && rn.Obj().Name() == "Option" {
					opts := ex.optionProps(ctx, ex.byPath["github.com/vivaui/viva/ui"])
					if len(opts) > 0 {
						for _, op := range opts {
							ensureProp(op)
						}
						e.Args = append(e.Args, ArgPlan{Kind: "options"})
						continue
					}
				}
			}
			e.Reason = fmt.Sprintf("不支持的 variadic 参数 %s", t.String())
			return false
		}

		if isUIFieldPtr(t) {
			ef := ExtraFieldMeta{PropKey: "fieldVarName", DefaultName: "Input", GoType: ctx.typeString(t), InitKind: "fieldHandle"}
			addExtraField(ef)
			ensureProp(PropMeta{Key: "fieldVarName", Label: "输入绑定变量名 (*ui.Field)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
			e.Args = append(e.Args, ArgPlan{Kind: "fieldHandle", FieldNameProp: "fieldVarName", ParamIndex: i})
			continue
		}
		if isAspectBoxPtr(t) {
			ef := ExtraFieldMeta{PropKey: "aspectField", DefaultName: "RatioBox", GoType: ctx.typeString(t), InitKind: "aspectBox"}
			addExtraField(ef)
			ensureProp(PropMeta{Key: "aspectField", Label: "比例盒字段名", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
			ensureProp(PropMeta{Key: "ratioW", Label: "比例分子 (W)", Category: "布局", Type: ValueTypeMeta{Kind: "number"}, Default: float64(16), Source: "aspectRatio"})
			ensureProp(PropMeta{Key: "ratioH", Label: "比例分母 (H)", Category: "布局", Type: ValueTypeMeta{Kind: "number"}, Default: float64(9), Source: "aspectRatio"})
			e.Args = append(e.Args, ArgPlan{Kind: "aspectBox", FieldNameProp: "aspectField", ParamIndex: i})
			continue
		}
		if isUIBoxValue(t) {
			ensureProp(PropMeta{Key: "anchorNode", Label: "锚点/目标控件", Category: "数据绑定", Type: ValueTypeMeta{Kind: "nodeRef"}, Default: "", Source: "synthetic"})
			e.Args = append(e.Args, ArgPlan{Kind: "anchorBox", ParamIndex: i})
			continue
		}
		if isBoolType(t) {
			if k, ok := isNumericBasic(t); ok {
				_ = k
			}
			// plain bool parameter (not *bool) -> bool prop
			key := addProp(PropMeta{Key: pname, Label: labelFor(pname, "", false), Category: "行为", Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "ctorParam", ParamIndex: i})
			e.Args = append(e.Args, ArgPlan{Kind: "prop", PropKey: key, ParamIndex: i})
			continue
		}
		if pt, ok := asPointer(t); ok {
			et := pt.Elem()
			if isBoolType(et) {
				if strings.Contains(strings.ToLower(pname), "open") || e.FuncName == "Dialog" || e.FuncName == "Drawer" || e.FuncName == "Popover" || e.FuncName == "AlertDialog" {
					addExtraField(ExtraFieldMeta{PropKey: "openField", GoType: "bool", InitKind: "openBool"})
					ensureProp(PropMeta{Key: "openField", Label: "打开状态字段名 (*bool)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
					ensureProp(PropMeta{Key: "initialOpen", Label: "初始打开 (InitialOpen)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "binding"})
					e.Args = append(e.Args, ArgPlan{Kind: "openRef", ParamIndex: i})
					continue
				}
			}
			if k, isNum := isNumericBasic(et); isNum && (k == types.Float32 || k == types.Float64) {
				def := float64(3)
				if k == types.Float64 {
					def = 10
				}
				addExtraField(ExtraFieldMeta{PropKey: "bindField", GoType: ctx.typeString(et), InitKind: "floatBind", ValueProp: "initialValue"})
				ensureProp(PropMeta{Key: "bindField", Label: "数值绑定字段名", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
				ensureProp(PropMeta{Key: "initialValue", Label: "初始数值", Category: "数据绑定", Type: ValueTypeMeta{Kind: "number"}, Default: def, Source: "binding"})
				e.Args = append(e.Args, ArgPlan{Kind: "ptrFloat", FieldNameProp: "bindField", ParamIndex: i})
				continue
			}
			if k, isNum := isNumericBasic(et); isNum && (k == types.Int || k == types.Int64 || k == types.Int32) {
				addExtraField(ExtraFieldMeta{PropKey: "bindField", GoType: ctx.typeString(et), InitKind: "intBind", ValueProp: "initialValue"})
				ensureProp(PropMeta{Key: "bindField", Label: "索引绑定字段名 (*int)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
				ensureProp(PropMeta{Key: "initialValue", Label: "初始索引", Category: "数据绑定", Type: ValueTypeMeta{Kind: "number"}, Default: float64(0), Source: "binding"})
				e.Args = append(e.Args, ArgPlan{Kind: "ptrInt", FieldNameProp: "bindField", ParamIndex: i})
				continue
			}
			if isTimeTimePtr(t) {
				goT := ctx.typeString(et)
				addExtraField(ExtraFieldMeta{PropKey: "dateField", DefaultName: "Date", GoType: goT, InitKind: "timeNow"})
				ensureProp(PropMeta{Key: "dateField", Label: "日期绑定字段名 (time.Time)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
				e.Args = append(e.Args, ArgPlan{Kind: "ptrTime", FieldNameProp: "dateField", ParamIndex: i})
				continue
			}
			if isTimepickerValuePtr(t) {
				goT := ctx.typeString(et)
				addExtraField(ExtraFieldMeta{PropKey: "timeField", DefaultName: "Time", GoType: goT, InitKind: "timepickerDefault"})
				ensureProp(PropMeta{Key: "timeField", Label: "时间绑定字段名 (Value)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
				e.Args = append(e.Args, ArgPlan{Kind: "ptrTimepicker", FieldNameProp: "timeField", ParamIndex: i})
				continue
			}
			if n := namedOf(et); n != nil {
				if st, ok := n.Underlying().(*types.Struct); ok {
					specGo := ctx.typeString(n)
					if strings.Contains(n.Obj().Name(), "Spec") {
						defaults := map[string]ast.Expr{}
						if m := compositeKVMap(argExpr); m != nil {
							defaults = m
						}
						subProps, subSlots := ex.structProps(ctx, st, n, defaults, i, 0)
						for _, sp := range subProps {
							addProp(sp)
						}
						for _, ss := range subSlots {
							if !containsSlot(e.Slots, ss.ID) {
								e.Slots = append(e.Slots, ss)
							}
						}
						e.Args = append(e.Args, ArgPlan{Kind: "spec", SpecTypeGo: specGo, SpecPtr: true, ParamIndex: i})
						continue
					}
					hasAnchorBox := false
					for fi := 0; fi < st.NumFields(); fi++ {
						if st.Field(fi).Name() == "Anchor" && isUIBoxValue(st.Field(fi).Type()) {
							hasAnchorBox = true
							break
						}
					}
					if hasAnchorBox {
						e.Placement = "formOverlay"
						e.StateFields = append(e.StateFields, StateFieldMeta{FieldNameProp: "stateField", GoType: specGo, InitMode: "structFields"})
						ensureProp(PropMeta{Key: "stateField", Label: "状态结构字段名", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
						ensureProp(PropMeta{Key: "anchorNode", Label: "悬停目标控件 (Anchor)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "nodeRef"}, Default: "", Source: "synthetic"})
						e.Args = append(e.Args, ArgPlan{Kind: "stateRef", AnchorField: "Anchor", ParamIndex: i})
						continue
					}
					e.StateFields = append(e.StateFields, StateFieldMeta{FieldNameProp: "stateField", GoType: specGo, InitMode: "structFields"})
					ensureProp(PropMeta{Key: "stateField", Label: "状态结构字段名", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
					subProps, _ := ex.structProps(ctx, st, n, nil, i, 1)
					for _, sp := range subProps {
						if sp.Source != "specField" || sp.Hidden {
							continue
						}
						if sp.Type.Kind == "objectList" || sp.Type.Kind == "stringList" || sp.Type.Kind == "color" {
							continue
						}
						sp.Source = "stateField"
						addProp(sp)
					}
					e.Args = append(e.Args, ArgPlan{Kind: "stateRef", ParamIndex: i})
					continue
				}
			}
		}

		if isStringType(t) {
			def := ""
			if s, ok := litString(argExpr); ok {
				def = s
			} else if (pname == "label" || pname == "title") && e.TitleZh != "" {
				def = e.TitleZh
			}
			vt := ValueTypeMeta{Kind: "string"}
			key := addProp(PropMeta{Key: pname, Label: labelFor(pname, "", false), Category: "文本", Type: vt, Default: def, Source: "ctorParam", ParamIndex: i})
			e.Args = append(e.Args, ArgPlan{Kind: "prop", PropKey: key, ParamIndex: i})
			continue
		}
		if k, isNum := isNumericBasic(t); isNum {
			var def any = float64(0)
			if argExpr != nil {
				if v, ok := litNumber(argExpr); ok {
					def = v
				}
			}
			vt := ValueTypeMeta{Kind: "number"}
			goKind := ""
			if k == types.Int32 && runePropType(pname) {
				vt = ValueTypeMeta{Kind: "string"}
				goKind = "rune"
				def = ","
			}
			key := addProp(PropMeta{Key: pname, Label: labelFor(pname, "", false), Category: "参数设置", Type: vt, Default: def, GoKind: goKind, Source: "ctorParam", ParamIndex: i})
			e.Args = append(e.Args, ArgPlan{Kind: "prop", PropKey: key, ParamIndex: i})
			continue
		}
		if isBoolType(t) {
			continue // handled above
		}
		if sl, ok := t.(*types.Slice); ok && isStringType(sl.Elem()) {
			def := []string{"选项 1", "选项 2"}
			if ss, ok := litStringSlice(argExpr); ok && len(ss) > 0 {
				def = ss
			}
			valPropKey := addProp(PropMeta{Key: pname, Label: "初始字符串列表", Category: "集合与数据", Type: ValueTypeMeta{Kind: "stringList"}, Default: def, Source: "synthetic", ParamIndex: i})
			fpropKey := pname + "Field"
			ensureProp(PropMeta{Key: fpropKey, Label: "切片字段名 ([]string)", Category: "数据绑定", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "binding"})
			dn := strings.ToUpper(pname[:1]) + pname[1:]
			addExtraField(ExtraFieldMeta{PropKey: fpropKey, DefaultName: dn, GoType: ctx.typeString(sl), InitKind: "sliceString", ValueProp: valPropKey})
			e.Args = append(e.Args, ArgPlan{Kind: "sliceBind", PropKey: fpropKey, FieldNameProp: fpropKey, ParamIndex: i})
			continue
		}
		if isNoArgClosure(t) {
			slotID := pname
			if slotID == "" || slotID == "_" {
				slotID = "body"
			}
			lbl := labelFor(strings.ToUpper(slotID[:1])+slotID[1:], "", false)
			if !containsSlot(e.Slots, slotID) {
				e.Slots = append(e.Slots, SlotMeta{ID: slotID, Label: lbl, DefaultMode: "flow", Direction: "column"})
			}
			e.Args = append(e.Args, ArgPlan{Kind: "slotClosure", SlotID: slotID, ParamIndex: i})
			continue
		}
		if isMenuItemsFunc(t) {
			miFields := []PropMeta{
				{Key: "label", Label: "文字", Category: "项字段", Type: ValueTypeMeta{Kind: "string"}, Default: "菜单项", Source: "synthetic"},
				{Key: "separator", Label: "分隔线", Category: "项字段", Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "synthetic"},
				{Key: "disabled", Label: "禁用", Category: "项字段", Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "synthetic"},
				{Key: "checked", Label: "勾选", Category: "项字段", Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "synthetic"},
				{Key: "destructive", Label: "危险项", Category: "项字段", Type: ValueTypeMeta{Kind: "bool"}, Default: false, Source: "synthetic"},
				{Key: "description", Label: "副标题", Category: "项字段", Type: ValueTypeMeta{Kind: "string"}, Default: "", Source: "synthetic"},
			}
			ensureProp(PropMeta{
				Key: "MenuItems", Label: "菜单项列表", Category: "集合与数据",
				Type: ValueTypeMeta{Kind: "objectList", ItemFields: miFields},
				Default: []map[string]any{
					{"label": "新建", "separator": false, "disabled": false, "checked": false, "destructive": false, "description": ""},
					{"label": "复制", "separator": false, "disabled": false, "checked": false, "destructive": false, "description": ""},
					{"label": "删除", "separator": false, "disabled": false, "checked": false, "destructive": true, "description": ""},
				},
				Source: "synthetic",
			})
			e.Args = append(e.Args, ArgPlan{Kind: "menuClosure", ParamIndex: i})
			e.Events = append(e.Events, EventMeta{ID: "itemClick", Label: "OnMenuItemClick", DefaultSuffix: "ItemClick", Kind: "menuItem", Description: "点击菜单项时触发，Sender.Index 为菜单项下标"})
			continue
		}
		if isLabelFunc(t) {
			e.Args = append(e.Args, ArgPlan{Kind: "constExpr", Expr: "vivavStringLabel", ParamIndex: i})
			continue
		}
		// Spec or named struct value argument
		if n := namedOf(t); n != nil && isStructValueNotPointer(t) {
			if st, ok := n.Underlying().(*types.Struct); ok {
				// ValueChain if constructor New() + fluent methods exist and type is not named Spec-like
				specGo := ctx.typeString(n)
				ctorExpr, _, ctorOK := ex.findValueCtor(ctx, n)
				isSpecLike := strings.Contains(n.Obj().Name(), "Spec")
				if !isSpecLike && ctorOK {
					chain := ex.chainProps(ctx, t, i, "valueChain")
					if len(chain) > 0 {
						for _, cp := range chain {
							addProp(cp)
						}
						derefNeeded := false
						if fn, ok := pkgNewFunc(ex, n, ctorExpr); ok {
							if _, isPtr := asPointer(fn.Type().(*types.Signature).Results().At(0).Type()); isPtr {
								derefNeeded = true
							}
						}
						e.Args = append(e.Args, ArgPlan{Kind: "valueChain", Expr: ctorExpr, SpecPtr: derefNeeded, ParamIndex: i})
						continue
					}
				}
				defaults := map[string]ast.Expr{}
				if argExpr != nil {
					if m := compositeKVMap(argExpr); m != nil {
						defaults = m
					}
				}
				subProps, subSlots := ex.structProps(ctx, st, n, defaults, i, 0)
				for _, sp := range subProps {
					addProp(sp)
				}
				for _, ss := range subSlots {
					if !containsSlot(e.Slots, ss.ID) {
						e.Slots = append(e.Slots, ss)
					}
				}
				e.SpecTypeGo = specGo
				if n.Obj().Pkg() != nil {
					e.SpecTypePkgPath = n.Obj().Pkg().Path()
					e.SpecTypePkgName = ctx.qual(n.Obj().Pkg())
				}
				e.SpecTypeName = n.Obj().Name()
				isPtr := false
				e.Args = append(e.Args, ArgPlan{Kind: "spec", SpecTypeGo: specGo, SpecPtr: isPtr, ParamIndex: i})
				continue
			}
		}

		e.Reason = fmt.Sprintf("参数 %s (%s) 为复杂类型，需代码模板组合", pname, t.String())
		return false
	}
	return true
}

func isStructValueNotPointer(t types.Type) bool {
	_, isPtr := t.(*types.Pointer)
	return !isPtr
}

func (ex *extractor) findValueCtor(ctx *typeCtx, target *types.Named) (string, bool, bool) {
	p := target.Obj().Pkg()
	pkg := ex.byPath[p.Path()]
	if pkg == nil {
		return "", false, false
	}
	pkgQual := ctx.qual(pkg.Types)
	f, ok := pkg.Types.Scope().Lookup("New").(*types.Func)
	if !ok {
		return "", false, false
	}
	sig, ok := f.Type().(*types.Signature)
	if !ok || sig.Params().Len() != 0 || sig.Results().Len() != 1 {
		return "", false, false
	}
	rt := sig.Results().At(0).Type()
	if types.Identical(derefType(rt), target) {
		return pkgQual + ".New()", true, true
	}
	return "", false, false
}

func pkgNewFunc(ex *extractor, target *types.Named, _ string) (*types.Func, bool) {
	p := target.Obj().Pkg()
	pkg := ex.byPath[p.Path()]
	if pkg == nil {
		return nil, false
	}
	f, ok := pkg.Types.Scope().Lookup("New").(*types.Func)
	return f, ok
}

func finalizeMetaEntry(e EntryMeta, ctx *typeCtx) EntryMeta {
	// Remove duplicate StateFields by FieldNameProp
	if len(e.StateFields) > 1 {
		seen := map[string]bool{}
		uniq := []StateFieldMeta{}
		for _, sf := range e.StateFields {
			if !seen[sf.FieldNameProp] {
				seen[sf.FieldNameProp] = true
				uniq = append(uniq, sf)
			}
		}
		e.StateFields = uniq
	}
	if e.Imports == nil {
		e.Imports = []ImportMeta{}
	}
	if e.Props == nil {
		e.Props = []PropMeta{}
	}
	if e.Events == nil {
		e.Events = []EventMeta{}
	}
	// Sort import list from ctx
	if len(ctx.imports) > 0 {
		e.Imports = ctx.importList()
	}
	if e.Kind == "recipe" {
		e.Props = []PropMeta{}
		e.Slots = nil
		e.Args = nil
		e.Events = []EventMeta{}
		e.StateFields = nil
		e.ExtraFields = nil
	}
	return e
}
