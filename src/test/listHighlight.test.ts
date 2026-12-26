import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createDefaultDocument } from '../core/registry/factory';
import { createRawNode } from '../core/registry/factory';
import { getControlSpec } from '../core/registry';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import type { FormDocument } from '../core/types';

const VIVA_DIR = process.env.VIVA_LOCAL_PATH || '/Users/rarnu/Code/github/viva';
let tempRoot = '';

afterAll(() => {
  if (tempRoot && process.env.VIVAV_KEEP_TEST_TMP !== '1') {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  } else if (tempRoot) {
    console.log('Kept highlight test dir:', tempRoot);
  }
});

describe('List selection highlight pixel & behavior E2E', () => {
  it('paints theme.Selection across full row on click and custom color for multi-select under dev attrcheck', () => {
    if (!fs.existsSync(VIVA_DIR)) return;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-list-hl-'));

    // Case 1: default highlight (theme.Selection), bound Text child + change event
    const docA = createDefaultDocument({ structName: 'SelAForm', fileBase: 'sel_a', businessModel: '', width: 360, height: 260 });
    docA.window.theme = 'light';
    docA.go.package = 'fixa';
    const listA = createRawNode(getControlSpec('viva.ui.List')!, 'List1', {
      mode: 'absolute', left: 16, top: 16, width: 320, height: 200,
      rightOffset: 24, bottomOffset: 44, anchors: { left: true, top: true, right: false, bottom: false }
    });
    listA.name = 'List1';
    listA.props = { ...listA.props, stateField: 'List1', items: ['Alpha', 'Beta', 'Gamma'] };
    listA.events = { change: 'ListAChange' };
    const rowA = listA.slots!.find((s) => s.id === 'row')!;
    rowA.children.push({
      id: 'hl_txt_a', type: 'viva.ui.Text', name: 'RowTextA',
      props: { text: 'x', bindRowData: true }, layout: { mode: 'flow' }, events: {}
    });
    docA.root.slots![0].children.push(listA);

    // Case 2: custom highlight color + multi-select
    const docB = createDefaultDocument({ structName: 'SelBForm', fileBase: 'sel_b', businessModel: '', width: 360, height: 260 });
    docB.window.theme = 'light';
    docB.go.package = 'fixb';
    const listB = createRawNode(getControlSpec('viva.ui.List')!, 'ListB', {
      mode: 'absolute', left: 16, top: 16, width: 320, height: 200,
      rightOffset: 24, bottomOffset: 44, anchors: { left: true, top: true, right: false, bottom: false }
    });
    listB.name = 'ListB';
    listB.props = { ...listB.props, stateField: 'ListB', items: ['Zero', 'One', 'Two'], highlightMode: 'custom', highlightColor: '#ff8800', multiSelect: true };
    docB.root.slots![0].children.push(listB);

    writeCase(dir('fixa'), docA, 'SelAForm', `package fixa

func (m *SelAForm) ListAChange(sender Sender) {
	_ = sender.Index
}
`);
    writeCase(dir('fixb'), docB, 'SelBForm', `package fixb

func (m *SelBForm) SelectRows() {
	m.ListB.Selection.Clear()
	m.ListB.Selection.Add(0)
	m.ListB.Selection.Add(2)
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
	fixa "highlighttest/fixa"
	fixb "highlighttest/fixb"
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

func findHit(s *headless.Session, label string) (x, y, w, h float32, ok bool) {
	for _, hit := range s.Snapshot().Hits {
		if hit.Label == label && !hit.Disabled {
			return hit.Bounds.X, hit.Bounds.Y, hit.Bounds.Width, hit.Bounds.Height, true
		}
	}
	return 0, 0, 0, 0, false
}

func sampleBg(s *headless.Session, x, y, w, h float32) color.RGBA {
	img, err := s.Image()
	if err != nil { panic(err) }
	return img.RGBAAt(int(x+3), int(y+h/2))
}

func sampleRightBg(s *headless.Session, x, y, w, h float32) color.RGBA {
	img, err := s.Image()
	if err != nil { panic(err) }
	return img.RGBAAt(int(x+w-4), int(y+h/2))
}

func main() {
	// Case 1
	a := fixa.NewSelAForm()
	sa, err := openForm(a)
	if err != nil { fmt.Println("open A failed:", err); os.Exit(1) }
	defer sa.Close()
	x0, y0, w0, h0, ok0 := findHit(sa, "Alpha")
	x1, y1, w1, h1, ok1 := findHit(sa, "Beta")
	if !ok0 || !ok1 { fmt.Println("row hits not found:", ok0, ok1); os.Exit(1) }
	bg0Before := sampleBg(sa, x0, y0, w0, h0)
	bg1Before := sampleBg(sa, x1, y1, w1, h1)
	// click row 1 ("Beta")
	if err := sa.Click(x1 + w1/2, y1 + h1/2); err != nil { fmt.Println("click failed:", err); os.Exit(1) }
	if err := sa.Frame(); err != nil { fmt.Println("frame after click failed:", err); os.Exit(1) }
	if a.List1.Selected() != 1 {
		fmt.Println("expected Selected()==1 after click, got", a.List1.Selected()); os.Exit(1)
	}
	bg1After := sampleBg(sa, x1, y1, w1, h1)
	bg1AfterRight := sampleRightBg(sa, x1, y1, w1, h1)
	bg0After := sampleBg(sa, x0, y0, w0, h0)
	wantRGBA := color.RGBA{R: 181, G: 211, B: 255, A: 255}
	fmt.Printf("A before=%v after=%v right=%v row0=%v want=%v\\n", bg1Before, bg1After, bg1AfterRight, bg0After, wantRGBA)
	if bg1After == bg1Before {
		fmt.Println("row 1 background did not change on click"); os.Exit(1)
	}
	if bg1After != wantRGBA {
		fmt.Printf("row 1 highlight color %v != theme Selection %v\\n", bg1After, wantRGBA); os.Exit(1)
	}
	if bg1AfterRight != wantRGBA {
		fmt.Printf("row 1 right edge not highlighted (%v != %v): highlight not full width\\n", bg1AfterRight, wantRGBA); os.Exit(1)
	}
	if bg0After == bg1After || bg0After != bg0Before {
		fmt.Printf("unselected row 0 background changed unexpectedly: before %v after %v\\n", bg0Before, bg0After); os.Exit(1)
	}

	// Case 2 multi-select custom highlight
	b := fixb.NewSelBForm()
	sb, err := openForm(b)
	if err != nil { fmt.Println("open B failed:", err); os.Exit(1) }
	defer sb.Close()
	b.SelectRows()
	if err := sb.Frame(); err != nil { fmt.Println("frame B failed:", err); os.Exit(1) }
	bx0, by0, bw0, bh0, bok0 := findHit(sb, "Zero")
	bx1, by1, bw1, bh1, bok1 := findHit(sb, "One")
	bx2, by2, bw2, bh2, bok2 := findHit(sb, "Two")
	if !bok0 || !bok1 || !bok2 { fmt.Println("B row hits missing"); os.Exit(1) }
	c0 := sampleBg(sb, bx0, by0, bw0, bh0)
	c1 := sampleBg(sb, bx1, by1, bw1, bh1)
	c2 := sampleBg(sb, bx2, by2, bw2, bh2)
	wantCustom := color.RGBA{R: 0xff, G: 0x88, B: 0x00, A: 0xff}
	fmt.Printf("B custom colors: row0=%v row1=%v row2=%v want=%v\\n", c0, c1, c2, wantCustom)
	if c0 != wantCustom || c2 != wantCustom || c1 == wantCustom {
		fmt.Println("multi-select custom highlight mismatch"); os.Exit(1)
	}
	fmt.Println("LIST HIGHLIGHT PIXEL TESTS PASSED")
}
`);

    fs.writeFileSync(path.join(tempRoot, 'go.mod'), `module highlighttest

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`);
    const run = (args: string[]) => execFileSync('go', args, { cwd: tempRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
    run(['mod', 'tidy']);
    // Build & run with dev tag so Viva attrcheck validates row.Element chains (Height/PadX/Gap/Items/Radius/Background).
    run(['build', '-tags', 'vivahead dev', '-o', path.join(tempRoot, 'hl_bin'), './runner']);
    const out = execFileSync(path.join(tempRoot, 'hl_bin'), [], { cwd: tempRoot, encoding: 'utf8' });
    expect(out).toContain('LIST HIGHLIGHT PIXEL TESTS PASSED');
  }, 120000);
});

function dir(name: string): string {
  const d = path.join(tempRoot, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function writeCase(dirPath: string, doc: FormDocument, structName: string, logic: string): void {
  const gen = generateFormGo(doc, { senderMode: 'snapshot' });
  expect(gen.errors).toEqual([]);
  const fmt = formatGoSource(gen.rawCode);
  expect(fmt.error).toBeUndefined();
  fs.writeFileSync(path.join(dirPath, `${doc.go.fileBase}_form.go`), fmt.code);
  fs.writeFileSync(path.join(dirPath, `${doc.go.fileBase}.go`), logic);
  void structName;
}
