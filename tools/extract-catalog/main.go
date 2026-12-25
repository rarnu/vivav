package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type CatalogItem struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	TitleZh    string `json:"titleZh"`
	SummaryZh  string `json:"summaryZh"`
	Category   string `json:"category"`
	PageUsage  string `json:"pageUsage"`
	Source     string `json:"source"`
	PageSource string `json:"pageSource"`
}

type FuncInfo struct {
	Name      string `json:"name"`
	Signature string `json:"signature"`
	Doc       string `json:"doc"`
	Result    string `json:"result"`
	Recv      string `json:"recv,omitempty"`
}

type SubpackageInfo struct {
	Package     string     `json:"package"`
	ImportPath  string     `json:"importPath"`
	CatalogIDs  []string   `json:"catalogIds"`
	EntryPoints []FuncInfo `json:"entryPoints"`
	HasVisual   bool       `json:"hasVisual"`
}

type Inventory struct {
	VivaCommit    string           `json:"vivaCommit"`
	BoxFuncs      []FuncInfo       `json:"boxFuncs"`
	OtherFuncs    []FuncInfo       `json:"otherFuncs"`
	Subpackages   []SubpackageInfo `json:"subpackages"`
	BoxFuncCount  int              `json:"boxFuncCount"`
	BaseFuncNames []string         `json:"baseFuncNames"`
}

func nodeStr(fset *token.FileSet, n any) string {
	var b bytes.Buffer
	_ = format.Node(&b, fset, n)
	return b.String()
}

func stringLit(e ast.Expr) string {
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

func docText(doc *ast.CommentGroup) string {
	if doc == nil {
		return ""
	}
	return strings.TrimSpace(doc.Text())
}

func main() {
	vivaDir := flag.String("viva", "", "path to local viva repository")
	outDir := flag.String("out", "", "output directory for JSON files")
	commit := flag.String("commit", "6b28f1f", "viva commit label recorded in inventory")
	flag.Parse()
	if *vivaDir == "" || *outDir == "" {
		fmt.Fprintln(os.Stderr, "usage: extract-catalog -viva <repo> -out <dir> [-commit <sha>]")
		os.Exit(2)
	}
	if err := run(*vivaDir, *outDir, *commit); err != nil {
		fmt.Fprintln(os.Stderr, "extract-catalog:", err)
		os.Exit(1)
	}
}

func run(root, outDir, commit string) error {
	fset := token.NewFileSet()

	pageSource := map[string]string{}
	pageUsage := map[string]string{}
	mapFiles := []string{
		filepath.Join(root, "internal/componentdemo/page_source.go"),
		filepath.Join(root, "internal/componentdemo/page_usage.go"),
	}
	for _, mf := range mapFiles {
		af, err := parser.ParseFile(fset, mf, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(af, func(n ast.Node) bool {
			vs, ok := n.(*ast.ValueSpec)
			if !ok || len(vs.Names) == 0 || vs.Values == nil || len(vs.Values) == 0 {
				return true
			}
			cl, ok := vs.Values[0].(*ast.CompositeLit)
			if !ok {
				return true
			}
			target := pageSource
			if vs.Names[0].Name == "pageUsage" {
				target = pageUsage
			}
			for _, el := range cl.Elts {
				kv, ok := el.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				target[stringLit(kv.Key)] = stringLit(kv.Value)
			}
			return true
		})
	}

	var catalog []CatalogItem
	files, _ := filepath.Glob(filepath.Join(root, "internal/componentdemo/*.go"))
	sort.Strings(files)
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		af, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(af, func(n ast.Node) bool {
			cl, ok := n.(*ast.CompositeLit)
			if !ok {
				return true
			}
			fields := map[string]string{}
			for _, el := range cl.Elts {
				kv, ok := el.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				if id, ok := kv.Key.(*ast.Ident); ok {
					if s := stringLit(kv.Value); s != "" {
						fields[id.Name] = s
					}
				}
			}
			id := fields["ID"]
			if id == "" || fields["Title"] == "" || fields["Category"] == "" {
				return true
			}
			src := fields["Source"]
			if src == "" {
				src = fmt.Sprintf("components/%s.go", strings.ReplaceAll(id, "-", "_"))
			}
			psrc := pageSource[id]
			if psrc == "" {
				psrc = src
			}
			titleZh, summaryZh := readZhFrontmatter(filepath.Join(root, "website/content/zh", id+".md"))
			if titleZh == "" {
				titleZh = fields["Title"]
			}
			catalog = append(catalog, CatalogItem{
				ID: id, Title: fields["Title"], TitleZh: titleZh, SummaryZh: summaryZh,
				Category: fields["Category"], PageUsage: pageUsage[id], Source: src, PageSource: psrc,
			})
			return true
		})
	}
	sort.Slice(catalog, func(i, j int) bool { return catalog[i].ID < catalog[j].ID })
	if len(catalog) != 116 {
		return fmt.Errorf("expected 116 catalog items, got %d", len(catalog))
	}

	uiFiles, _ := filepath.Glob(filepath.Join(root, "ui/*.go"))
	sort.Strings(uiFiles)
	var boxFuncs, otherFuncs []FuncInfo
	for _, f := range uiFiles {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		af, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			return err
		}
		for _, d := range af.Decls {
			fd, ok := d.(*ast.FuncDecl)
			if !ok || fd.Recv != nil || !fd.Name.IsExported() {
				continue
			}
			res := ""
			if fd.Type.Results != nil && len(fd.Type.Results.List) > 0 {
				if len(fd.Type.Results.List) == 1 && len(fd.Type.Results.List[0].Names) == 0 {
					res = nodeStr(fset, fd.Type.Results.List[0].Type)
				} else {
					res = "multi"
				}
			}
			info := FuncInfo{
				Name: fd.Name.Name, Signature: "ui." + nodeStr(fset, fd.Type),
				Doc: docText(fd.Doc), Result: res,
			}
			if res == "Box" {
				boxFuncs = append(boxFuncs, info)
			} else {
				otherFuncs = append(otherFuncs, info)
			}
		}
	}
	sort.Slice(boxFuncs, func(i, j int) bool { return boxFuncs[i].Name < boxFuncs[j].Name })
	sort.Slice(otherFuncs, func(i, j int) bool { return otherFuncs[i].Name < otherFuncs[j].Name })
	var baseNames []string
	for _, bf := range boxFuncs {
		if strings.HasSuffix(bf.Name, "Base") {
			baseNames = append(baseNames, bf.Name)
		}
	}

	subEntries, _ := os.ReadDir(filepath.Join(root, "ui"))
	var subs []SubpackageInfo
	for _, e := range subEntries {
		if !e.IsDir() || e.Name() == "desktop" || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		pkg := e.Name()
		sf, _ := filepath.Glob(filepath.Join(root, "ui", pkg, "*.go"))
		sort.Strings(sf)
		info := SubpackageInfo{Package: pkg, ImportPath: "github.com/vivaui/viva/ui/" + pkg, CatalogIDs: []string{}}
		idSet := map[string]bool{}
		for _, ci := range catalog {
			for _, s := range []string{ci.Source, ci.PageSource} {
				if strings.HasPrefix(s, "ui/"+pkg+"/") && !idSet[ci.ID] {
					idSet[ci.ID] = true
					info.CatalogIDs = append(info.CatalogIDs, ci.ID)
				}
			}
		}
		sort.Strings(info.CatalogIDs)
		for _, f := range sf {
			if strings.HasSuffix(f, "_test.go") {
				continue
			}
			af, err := parser.ParseFile(fset, f, nil, 0)
			if err != nil {
				return err
			}
			for _, d := range af.Decls {
				fd, ok := d.(*ast.FuncDecl)
				if !ok || !fd.Name.IsExported() {
					continue
				}
				isViewLike := fd.Name.Name == "View" || fd.Name.Name == "Declare" ||
					strings.HasSuffix(fd.Name.Name, "View") || strings.HasPrefix(fd.Name.Name, "New")
				if !isViewLike {
					continue
				}
				res := ""
				if fd.Type.Results != nil && len(fd.Type.Results.List) > 0 {
					res = nodeStr(fset, fd.Type.Results.List[0].Type)
				}
				recv := ""
				if fd.Recv != nil && len(fd.Recv.List) > 0 {
					recv = nodeStr(fset, fd.Recv.List[0].Type)
				}
				fi := FuncInfo{
					Name: fd.Name.Name, Signature: nodeStr(fset, fd.Type),
					Doc: docText(fd.Doc), Result: res, Recv: recv,
				}
				info.EntryPoints = append(info.EntryPoints, fi)
				if res == "ui.Box" || (fd.Name.Name == "Declare" && strings.HasSuffix(res, ".Box")) {
					info.HasVisual = true
				}
			}
		}
		sort.Slice(info.EntryPoints, func(i, j int) bool {
			return info.EntryPoints[i].Recv+info.EntryPoints[i].Name < info.EntryPoints[j].Recv+info.EntryPoints[j].Name
		})
		subs = append(subs, info)
	}
	sort.Slice(subs, func(i, j int) bool { return subs[i].Package < subs[j].Package })

	inv := Inventory{
		VivaCommit: commit, BoxFuncs: boxFuncs, OtherFuncs: otherFuncs,
		Subpackages: subs, BoxFuncCount: len(boxFuncs), BaseFuncNames: baseNames,
	}

	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return err
	}
	writeJSON := func(name string, v any) error {
		data, err := json.MarshalIndent(v, "", "  ")
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(outDir, name), append(data, '\n'), 0o644)
	}
	if err := writeJSON("catalog116.json", catalog); err != nil {
		return err
	}
	if err := writeJSON("ui-inventory.json", inv); err != nil {
		return err
	}
	fmt.Printf("extracted %d catalog items, %d Box funcs (%d Base funcs), %d other funcs, %d ui subpackages\n",
		len(catalog), len(boxFuncs), len(baseNames), len(otherFuncs), len(subs))
	return nil
}

func readZhFrontmatter(path string) (string, string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", ""
	}
	text := string(data)
	parts := strings.SplitN(text, "---", 3)
	if len(parts) < 3 {
		return "", ""
	}
	var title, summary string
	for _, line := range strings.Split(parts[1], "\n") {
		if v, ok := strings.CutPrefix(line, "title:"); ok {
			title = strings.TrimSpace(v)
		}
		if v, ok := strings.CutPrefix(line, "summary:"); ok {
			summary = strings.TrimSpace(v)
		}
	}
	return title, summary
}
