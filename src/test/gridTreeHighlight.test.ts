import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createDefaultDocument, createRawNode } from '../core/registry/factory';
import { getControlSpec } from '../core/registry';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import type { FormDocument } from '../core/types';

const VIVA_DIR = process.env.VIVA_LOCAL_PATH || '/Users/rarnu/Code/github/viva';
let tempRoot = '';

afterAll(() => {
  if (tempRoot && process.env.VIVAV_KEEP_TEST_TMP !== '1') {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  } else if (tempRoot) {
    console.log('Kept grid/tree test dir:', tempRoot);
  }
});

describe('Table and Tree selection highlight & tree toggle E2E', () => {
  it('highlights Table clicked row and Tree selected row visibly and toggles branches', () => {
    if (!fs.existsSync(VIVA_DIR)) return;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-grid-tree-'));

    // Table fixture
    const docT = createDefaultDocument({ structName: 'TblForm', fileBase: 'tbl', businessModel: 'TableBiz', width: 420, height: 300 });
    docT.window.theme = 'light';
    docT.go.package = 'fixt';
    const tbl = createRawNode(getControlSpec('viva.ui.Table')!, 'Table1', {
      mode: 'absolute', left: 16, top: 16, width: 380, height: 240,
      rightOffset: 24, bottomOffset: 44, anchors: { left: true, top: true, right: false, bottom: false }
    });
    tbl.name = 'Table1';
    tbl.props = {
      ...tbl.props, stateField: 'Table1', rowHeight: 30,
      columns: [
        { Title: 'ColA', Width: 100, Alignment: 'left', Sortable: false, Filterable: false },
        { Title: 'ColB', Width: 100, Alignment: 'left', Sortable: false, Filterable: false },
        { Title: 'ColC', Width: 80, Alignment: 'left', Sortable: false, Filterable: false }
      ]
    };
    tbl.events = { rowClick: 'TblRowClick', change: 'TblChange' };
    docT.root.slots![0].children.push(tbl);

    // Tree fixture
    const docTr = createDefaultDocument({ structName: 'TreeForm', fileBase: 'tree', businessModel: 'TreeBiz', width: 360, height: 320 });
    docTr.window.theme = 'light';
    docTr.go.package = 'fixtr';
    const tr = createRawNode(getControlSpec('viva.ui.Tree')!, 'Tree1', {
      mode: 'absolute', left: 16, top: 16, width: 320, height: 260,
      rightOffset: 24, bottomOffset: 44, anchors: { left: true, top: true, right: false, bottom: false }
    });
    tr.name = 'Tree1';
    tr.props = {
      ...tr.props, stateField: 'Tree1', rowHeight: 30,
      nodes: [
        { label: 'RootA', depth: 0, branch: true, expanded: true },
        { label: 'Kid1', depth: 1, branch: false, expanded: true },
        { label: 'Kid2', depth: 1, branch: false, expanded: true },
        { label: 'RootB', depth: 0, branch: false, expanded: true }
      ]
    };
    tr.events = { chosen: 'TreeChosen' };
    docTr.root.slots![0].children.push(tr);

    writeCase(path.join(tempRoot, 'fixt'), docT, `package fixt

type TableBiz struct{ RowClickedIdx int }

func (m *TblForm) TblRowClick(sender Sender) {
	m.RowClickedIdx = sender.Index + 1
}

func (m *TblForm) TblChange(sender Sender) {
	_ = m.Table1.Selected()
}
`);
    writeCase(path.join(tempRoot, 'fixtr'), docTr, `package fixtr

type TreeBiz struct{ ChosenIdx int }

func (m *TreeForm) TreeChosen(sender Sender) {
	m.ChosenIdx = sender.Index + 1
}
`);

    const runnerDir = path.join(tempRoot, 'runner');
    fs.mkdirSync(runnerDir, { recursive: true });
    fs.writeFileSync(path.join(runnerDir, 'main.go'), `package main

import (
	"fmt"
	"image/color"
	"os"

	"github.com/vivaui/viva/app"
	"github.com/vivaui/viva/headless"
	"github.com/vivaui/viva/ui"
	"github.com/vivaui/viva/ui/desktop"
	fixt "gridtreelight/fixt"
	fixtr "gridtreelight/fixtr"
)

type formAPI interface {
	AppConfig() app.Config
	PageConfig() ui.PageConfig
}

func openForm(f formAPI) (*headless.Session, error) {
	cfg := f.AppConfig()
	p := ui.NewPage(f.PageConfig())
	dcfg := desktop.Configure(p, cfg)
	s, err := headless.Open(dcfg, nil, headless.Options{Scale: 1})
	if err != nil { return nil, err }
	_ = s.Resize(cfg.Width, cfg.Height)
	if err := s.Frame(); err != nil { s.Close(); return nil, err }
	return s, nil
}

func main() {
	// ---- Table ----
	t := fixt.NewTblForm()
	st, err := openForm(t)
	if err != nil { fmt.Println("open table failed:", err); os.Exit(1) }
	defer st.Close()
	r0, ok := t.Table1.CellRect(1, 0)
	if !ok { fmt.Println("Table CellRect(1,0) not ok"); os.Exit(1) }
	lastC, _ := t.Table1.CellRect(1, 2)
	beforeWashPx := int(lastC.X + lastC.Width - 8)
	midY := int(r0.Y + r0.Height/2)
	img, _ := st.Image()
	washBefore := img.RGBAAt(beforeWashPx, midY)
	if err := st.Click(r0.X + 30, r0.Y + r0.Height/2); err != nil { fmt.Println("table click err:", err); os.Exit(1) }
	_ = st.Frame()
	_ = st.Frame()
	img, _ = st.Image()
	washAfter := img.RGBAAt(beforeWashPx, midY)
	barAfter := img.RGBAAt(int(r0.X+1), midY)
	fmt.Printf("Table selected=%d rowClicked=%d wash %v -> %v bar=%v\\n", t.Table1.Selected(), t.RowClickedIdx, washBefore, washAfter, barAfter)
	if t.Table1.Selected() != 1 {
		fmt.Println("Table Selected() did not become 1"); os.Exit(1)
	}
	if washAfter == washBefore {
		fmt.Println("Table highlight wash pixel did not change"); os.Exit(1)
	}
	if barAfter.R == barAfter.B && barAfter.R > 230 {
		fmt.Printf("Table left accent bar color unexpected: %v\\n", barAfter); os.Exit(1)
	}

	// ---- Tree ----
	tr := fixtr.NewTreeForm()
	str, err := openForm(tr)
	if err != nil { fmt.Println("open tree failed:", err); os.Exit(1) }
	defer str.Close()
	if !str.HasText("Kid1") || !str.HasText("Kid2") {
		fmt.Println("Tree children not visible initially:", str.Texts()); os.Exit(1)
	}
	hitBefore, ok := str.Hit("Kid2")
	if !ok { fmt.Println("Kid2 hit missing"); os.Exit(1) }
	tx, ty := int(hitBefore.Bounds.X+hitBefore.Bounds.Width-10), int(hitBefore.Bounds.Y+hitBefore.Bounds.Height/2)
	timg, _ := str.Image()
	tBefore := timg.RGBAAt(tx, ty)
	if err := str.Click(hitBefore.Bounds.X + 50, hitBefore.Bounds.Y + hitBefore.Bounds.Height/2); err != nil { fmt.Println("tree click err:", err); os.Exit(1) }
	_ = str.Frame()
	_ = str.Frame()
	hitAfter, _ := str.Hit("Kid2")
	tx2, ty2 := int(hitAfter.Bounds.X+hitAfter.Bounds.Width-10), int(hitAfter.Bounds.Y+hitAfter.Bounds.Height/2)
	timg, _ = str.Image()
	tAfter := timg.RGBAAt(tx2, ty2)
	wantSel := color.RGBA{R: 181, G: 211, B: 255, A: 255}
	fmt.Printf("Tree selIdx=%d chosenEv=%d bg %v -> %v want=%v\\n", tr.Tree1.ListState.Selected(), tr.ChosenIdx, tBefore, tAfter, wantSel)
	if tr.Tree1.ListState.Selected() != 2 {
		fmt.Println("Tree internal selection index not 2"); os.Exit(1)
	}
	if tAfter != wantSel || tBefore == wantSel {
		fmt.Printf("Tree selected row highlight mismatch: got %v want %v (before %v)\\n", tAfter, wantSel, tBefore); os.Exit(1)
	}
	if tr.ChosenIdx != 3 {
		fmt.Printf("Tree Chosen event index mismatch: got %d want 3\\n", tr.ChosenIdx); os.Exit(1)
	}

	// Collapse RootA via clicking it then keyboard Left (toggles branch)
	if err := str.ClickLabel("RootA"); err != nil { fmt.Println("ClickLabel RootA err:", err); os.Exit(1) }
	_ = str.Frame()
	if err := str.Keys("left"); err != nil { fmt.Println("Keys left err:", err); os.Exit(1) }
	_ = str.Frame()
	_ = str.Frame()
	fmt.Println("Tree texts after Left on RootA:", str.Texts())
	if str.HasText("Kid1") || str.HasText("Kid2") || !str.HasText("RootB") {
		fmt.Println("Tree branch RootA did not collapse"); os.Exit(1)
	}
	if err := str.Keys("right"); err != nil { fmt.Println("Keys right err:", err); os.Exit(1) }
	_ = str.Frame()
	_ = str.Frame()
	if !str.HasText("Kid1") {
		fmt.Println("Tree branch RootA did not re-expand"); os.Exit(1)
	}
	fmt.Println("TABLE AND TREE HIGHLIGHT TESTS PASSED")
}
`);

    fs.writeFileSync(path.join(tempRoot, 'go.mod'), `module gridtreelight

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    const run = (args: string[]) => execFileSync('go', args, { cwd: tempRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
    run(['mod', 'tidy']);
    try {
      run(['build', '-tags', 'vivahead dev', '-o', path.join(tempRoot, 'bin'), './runner']);
    } catch (e) {
      const err = e as { stderr?: Buffer | string; stdout?: Buffer | string };
      throw new Error(`go build failed:\n${err.stdout?.toString() || ''}\n${err.stderr?.toString() || ''}`);
    }
    let out: string;
    try {
      out = execFileSync(path.join(tempRoot, 'bin'), [], { cwd: tempRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stdout?: Buffer | string; stderr?: Buffer | string };
      throw new Error(`binary failed:\n${err.stdout?.toString() || ''}\n${err.stderr?.toString() || ''}`);
    }
    expect(out).toContain('TABLE AND TREE HIGHLIGHT TESTS PASSED');
  }, 120000);
});

function writeCase(dirPath: string, doc: FormDocument, logic: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
  const gen = generateFormGo(doc, { senderMode: 'snapshot' });
  expect(gen.errors).toEqual([]);
  const fmt = formatGoSource(gen.rawCode);
  expect(fmt.error).toBeUndefined();
  fs.writeFileSync(path.join(dirPath, `${doc.go.fileBase}_form.go`), fmt.code);
  fs.writeFileSync(path.join(dirPath, `${doc.go.fileBase}.go`), logic);
}
