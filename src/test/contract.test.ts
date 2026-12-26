import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { allControlSpecs, getControlSpec } from '../core/registry';
import { createDefaultDocument, createSlotsForNode } from '../core/registry/factory';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import { planEventStub } from '../core/goSource/analyzeGo';
import type { FormDocument, NodeSpec } from '../core/types';
import type { PropertySpec } from '../core/registry/types';

const VIVA_DIR = process.env.VIVA_LOCAL_PATH || '/Users/rarnu/Code/github/viva';
const KEEP_TEMP = process.env.VIVAV_KEEP_TEST_TMP === '1';

let tempRoot = '';

afterAll(() => {
  if (tempRoot && !KEEP_TEMP) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  } else if (tempRoot) {
    console.log('Kept contract temp dir:', tempRoot);
  }
});

function nonDefaultValue(prop: PropertySpec): unknown {
  switch (prop.type.kind) {
    case 'bool': return !prop.default;
    case 'number': {
      const def = Number(prop.default ?? 0);
      const min = prop.type.min ?? -1000;
      const max = prop.type.max ?? 10000;
      const candidate = prop.key === 'borderWidth' ? 2 : prop.key === 'pad' ? 6 : prop.key === 'gap' ? 10 : prop.key === 'fontSize' ? 18 : (def + 3);
      return Math.min(max, Math.max(min, candidate));
    }
    case 'color': return '#2a7fff';
    case 'enum': {
      const opts = prop.type.options;
      const alt = opts.find((o) => o.value !== prop.default);
      return alt ? alt.value : prop.default;
    }
    case 'string': {
      if (prop.goKind === 'rune') return '#';
      return prop.default === '' ? '测试文本' : `${String(prop.default)} 改`;
    }
    case 'stringList': return ['甲', '乙'];
    case 'icon': return 'plus';
    case 'objectList': {
      const vt = prop.type;
      let base = Array.isArray(prop.default) ? (prop.default as Record<string, unknown>[]) : [];
      if (base.length === 0) {
        const item: Record<string, unknown> = {};
        for (const f of vt.itemFields) item[f.key] = nonDefaultValue(f);
        base = [item];
      }
      return base.map((row) => {
        const out: Record<string, unknown> = { ...row };
        for (const f of vt.itemFields) out[f.key] = nonDefaultValue(f);
        return out;
      });
    }
    default: return prop.default;
  }
}

function buildFixtureDoc(specId: string, index: number): FormDocument {
  const spec = getControlSpec(specId)!;
  const structName = `Case${index}Form`;
  const doc = createDefaultDocument({
    structName, fileBase: `case${index}`, businessModel: 'FixtureModel',
    width: 960, height: 720
  });
  doc.go.package = 'fixture';

  const makeNode = (name: string, customized: boolean): NodeSpec => {
    const node: NodeSpec = {
      id: `${name}_id`,
      type: spec.id,
      name,
      props: {},
      layout: { mode: 'absolute', left: 20, top: customized ? 280 : 20, width: spec.defaultSize.width, height: spec.defaultSize.height, rightOffset: 700, bottomOffset: 500, anchors: { left: true, top: true, right: false, bottom: false } },
      events: {},
      slots: []
    };
    for (const p of spec.props) {
      node.props[p.key] = p.fieldName ? '' : (customized ? nonDefaultValue(p) : p.default);
    }
    // Restore identity-derived fields explicitly so factory defaults consistent
    if ('bindField' in node.props) node.props.bindField = `${name}Value`;
    if ('stateField' in node.props) {
      node.props.stateField = spec.id === 'viva.ui.FormField' ? `${name}FieldState` : name;
    }
    if ('openField' in node.props) node.props.openField = `${name}Open`;
    if ('handleField' in node.props) node.props.handleField = name;
    if ('colorField' in node.props) node.props.colorField = `${name}Color`;
    for (const fk of ['fieldVarName', 'dateField', 'timeField', 'tagsField', 'aspectField']) { if (fk in node.props) node.props[fk] = ''; }
    if (spec.placement === 'formOverlay') {
      node.props.initialOpen = true;
    }
    if (node.props.columns !== undefined || node.props.marks !== undefined) {
      // keep nonDefaultValue arrays
    }
    if (spec.slots?.length) {
      node.slots = createSlotsForNode(spec, node.props, 'flow');
    } else {
      node.slots = [];
    }
    // Bind all events
    for (const ev of spec.events) {
      node.events[ev.id] = `${name}${ev.defaultSuffix}`;
    }
    // Populate a Button into first body/content slot to exercise nested event handlers
    const targetSlot = node.slots?.find((s) => s.id === 'content' || s.id === 'body') ?? node.slots?.[0];
    if (targetSlot && (spec.slots?.length ?? 0) > 0 && spec.id !== 'viva.ui.RadioGroup' && spec.id !== 'viva.ui.FormField') {
      targetSlot.children.push({
        id: `${name}_innerBtn`,
        type: 'viva.ui.Button',
        name: `${name}InnerBtn`,
        props: { label: '内部按钮' },
        layout: { mode: 'flow' },
        events: { click: `${name}InnerClick` }
      });
      targetSlot.layout.mode = 'flow';
    }
    if (spec.id === 'viva.ui.RadioGroup' && targetSlot) {
      targetSlot.children.push({
        id: `${name}_radio1`, type: 'viva.ui.Radio', name: `${name}RadioA`,
        props: { bindField: `${name}RadioGroupVal`, option: 'A', label: 'A' },
        layout: { mode: 'flow' }, events: { change: `${name}RadioChange` }
      });
      targetSlot.children.push({
        id: `${name}_radio2`, type: 'viva.ui.Radio', name: `${name}RadioB`,
        props: { bindField: `${name}RadioGroupVal`, option: 'B', label: 'B' },
        layout: { mode: 'flow' }, events: { change: `${name}RadioChange` }
      });
    }
    return node;
  };

  let anchorButtonId = '';
  if (spec.placement === 'formOverlay') {
    doc.nonVisual.push(makeNode(`${spec.defaultBaseName}A`, false));
    doc.nonVisual.push(makeNode(`${spec.defaultBaseName}B`, true));
  } else {
    doc.root.slots![0].children.push(makeNode(`${spec.defaultBaseName}A`, false));
    doc.root.slots![0].children.push(makeNode(`${spec.defaultBaseName}B`, true));
  }
  // Place an anchor target Button before overlays or after for anchor tests
  const anchorBtn: NodeSpec = {
    id: `${doc.go.fileBase}_anchor_btn`, type: 'viva.ui.Button', name: `${doc.go.fileBase}AnchorBtn`,
    props: { label: '锚点按钮' }, layout: { mode: 'flow' }, events: { click: `${doc.go.fileBase}AnchorClick` }, slots: []
  };
  doc.root.slots![0].children.unshift(anchorBtn);
  anchorButtonId = anchorBtn.id;
  const setAnchor = (n: NodeSpec) => {
    const sp = getControlSpec(n.type);
    if (sp?.props.some((pr) => pr.key === 'anchorNode')) n.props.anchorNode = anchorButtonId;
    for (const sl of n.slots ?? []) sl.children.forEach(setAnchor);
  };
  doc.nonVisual.forEach(setAnchor);
  return doc;
}

function writeFixtureFiles(dir: string, doc: FormDocument, senderMode: 'snapshot' | 'box'): { goForm: string; goLogic: string } {
  const gen = generateFormGo(doc, { senderMode });
  expect(gen.errors, `codegen errors for ${doc.go.fileBase}: ${gen.errors.join('; ')}`).toEqual([]);
  const formatted = formatGoSource(gen.rawCode);
  expect(formatted.error, `gofmt error: ${formatted.error}\n${gen.rawCode.slice(0, 2000)}`).toBeUndefined();

  let logic = `package ${doc.go.package}\n\ntype FixtureModel struct{}\n`;
  const paramType = senderMode === 'snapshot' ? 'Sender' : 'EventBox';
  const allHandlers = new Set<string>();
  const handlerParamsByName = new Map<string, { sig: string; types: string[] } | undefined>();
  const collect = (n: NodeSpec) => {
    const sp = getControlSpec(n.type);
    for (const [evId, m] of Object.entries(n.events)) {
      allHandlers.add(m);
      const evSpec = sp?.events.find((e) => e.id === evId);
      if (evSpec?.handlerParams) handlerParamsByName.set(m, evSpec.handlerParams);
    }
    for (const s of n.slots ?? []) s.children.forEach(collect);
  };
  collect(doc.root);
  doc.nonVisual.forEach(collect);
  for (const h of [...allHandlers].sort()) {
    const plan = planEventStub(logic, doc.go.structName, h, paramType, '', handlerParamsByName.get(h));
    expect(plan.kind).toBe('append');
    if (plan.kind === 'append') logic = logic.slice(0, plan.insertOffset) + plan.text;
  }
  // Give a shared handler body usage for Sender fields to prove types resolve
  if (senderMode === 'snapshot') {
    logic += `\nfunc (m *${doc.go.structName}) SharedSenderProbe(sender Sender) {\n\t_ = sender.Name\n\t_ = sender.Bounds.Width\n\t_ = sender.Mods\n\t_ = sender.Index\n}\n`;
  } else {
    logic += `\nfunc (m *${doc.go.structName}) SharedSenderProbe(sender EventBox) {\n\t_ = sender.Rect()\n}\n`;
  }

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${doc.go.fileBase}_form.go`), formatted.code);
  fs.writeFileSync(path.join(dir, `${doc.go.fileBase}.go`), logic);
  return { goForm: formatted.code, goLogic: logic };
}

function runCmd(cmd: string, args: string[], cwd: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    return { ok: true, out };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message: string };
    const so = typeof e.stdout === 'string' ? e.stdout : e.stdout?.toString('utf8') || '';
    const se = typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8') || '';
    return { ok: false, out: `${so}\n${se}\n${e.message}` };
  }
}

describe('real Viva compile, vet and headless contract', () => {
  it('all ControlSpecs compile, pass viva vet, render and fire events headlessly (snapshot + box Sender)', async () => {
    if (!fs.existsSync(VIVA_DIR)) {
      console.warn(`Viva source not found at ${VIVA_DIR}, skipping`);
      return;
    }
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-contract-'));
    const dirs: string[] = [];
    const specs = allControlSpecs();
    const importEntries: { pkgAlias: string; importPath: string; expr: string }[] = [];

    let idx = 0;
    for (const spec of specs) {
      const dirName = `case_${String(idx).padStart(3, '0')}`;
      const dir = path.join(tempRoot, dirName);
      const doc = buildFixtureDoc(spec.id, idx);
      writeFixtureFiles(dir, doc, 'snapshot');
      dirs.push(dir);
      const pkgName = `fixture${idx}`;
      // Rename package clause from fixture to fixture0 etc
      for (const f of fs.readdirSync(dir)) {
        const fp = path.join(dir, f);
        fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace('package fixture', `package ${pkgName}`));
      }
      const structName = doc.go.structName;
      importEntries.push({ pkgAlias: `c${idx}`, importPath: `contracttest/${dirName}`, expr: `func() formAPI { return c${idx}.New${structName}() }` });
      idx++;
    }

    // Also build a complex nested form with box Sender mode in a non-main package
    const complexDoc = createDefaultDocument({ structName: 'ComplexForm', fileBase: 'complex', businessModel: 'ComplexModel', width: 900, height: 640 });
    complexDoc.go.package = 'complexpkg';
    const outer = insertIntoComplex(complexDoc, 'viva.card.Card', { left: 24, top: 24 });
    outer.layout = { mode: 'absolute', left: 24, top: 24, width: 560, height: 400, rightOffset: 316, bottomOffset: 216, anchors: { left: true, top: true, right: true, bottom: false } };
    const inner = insertIntoComplex(complexDoc, 'viva.card.Card', { left: 0, top: 0 }, outer);
    inner.layout = { mode: 'flow' };
    const btn1 = insertIntoComplex(complexDoc, 'viva.ui.Button', { left: 0, top: 0 }, inner, { label: '按钮甲' });
    btn1.events = { click: 'SharedClick' };
    const btn2 = insertIntoComplex(complexDoc, 'viva.ui.Button', { left: 0, top: 0 }, inner, { label: '按钮乙' });
    btn2.events = { click: 'SharedClick' };
    const modal = insertIntoComplexOverlay(complexDoc, 'viva.ui.Modal', { title: '弹窗内嵌' });
    const modalBody = modal.slots!.find((s) => s.id === 'body')!;
    modalBody.children.push({
      id: 'm_txt_1', type: 'viva.ui.TextField', name: 'ModalInput',
      props: { bindField: 'ModalInput', label: '弹窗内输入' },
      layout: { mode: 'flow' }, events: { change: 'ModalInputChange' }
    });
    const complexDir = path.join(tempRoot, 'complex_case');
    writeFixtureFiles(complexDir, complexDoc, 'box');
    // Give SharedClick / ModalInputChange real bodies that use sender fields so xxx.go logic exercised
    const cFormPath = path.join(complexDir, 'complex_form.go');
    const cLogicPath = path.join(complexDir, 'complex.go');
    let cLogic = fs.readFileSync(cLogicPath, 'utf8')
      .replace('package complexpkg', 'package complexpkg')
      .replace('type FixtureModel struct{}', 'type ComplexModel struct{ Clicks int }');
    cLogic = cLogic.replace('func (m *ComplexForm) SharedClick(sender EventBox) {\n\t\n}',
      'func (m *ComplexForm) SharedClick(sender EventBox) {\n\tm.Clicks++\n\t_ = sender.Rect()\n}');
    fs.writeFileSync(cLogicPath, cLogic);
    fs.writeFileSync(cFormPath, fs.readFileSync(cFormPath, 'utf8').replace('package complexpkg', 'package complexpkg'));
    importEntries.push({ pkgAlias: 'cx', importPath: 'contracttest/complex_case', expr: 'func() formAPI { return cx.NewComplexForm() }' });

    // Alignment fixture exercising .Self(...) and flow layout alignment on real Viva headless
    const alignDoc = createDefaultDocument({ structName: 'AlignFixtureForm', fileBase: 'align_fixture', businessModel: 'FixtureModel', width: 800, height: 600 });
    alignDoc.go.package = 'alignpkg';
    const rowNode: NodeSpec = {
      id: 'al_row', type: 'viva.ui.Row', name: 'AlignRow', props: { gap: 10 },
      layout: { mode: 'absolute' as const, left: 20, top: 20, width: 600, height: 80, rightOffset: 180, bottomOffset: 500, anchors: { left: true, top: true, right: false, bottom: false } },
      events: {}, slots: [{ id: 'content', label: '内容', layout: { mode: 'flow', direction: 'row', gap: 10 }, children: [] as NodeSpec[] }]
    };
    const aligns = ['start', 'center', 'end', 'stretch', 'baseline'];
    aligns.forEach((al, i) => {
      rowNode.slots![0].children.push({
        id: `al_btn_${i}`, type: 'viva.ui.Button', name: `AlBtn${i}`, props: { label: `对齐${al}` },
        layout: { mode: 'flow', width: 'auto', alignSelf: al, margin: [2, 4, 2, 4] }, events: { click: `AlClick${i}` }
      });
    });
    alignDoc.root.slots![0].children.push(rowNode);
    const alignDir = path.join(tempRoot, 'align_case');
    fs.mkdirSync(alignDir, { recursive: true });
    writeFixtureFiles(alignDir, alignDoc, 'snapshot');
    for (const f of fs.readdirSync(alignDir)) {
      const fp = path.join(alignDir, f);
      fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace('package fixture', 'package alignpkg'));
    }
    importEntries.push({ pkgAlias: 'al', importPath: 'contracttest/align_case', expr: 'func() formAPI { return al.NewAlignFixtureForm() }' });

    // Root headless runner main.go
    const runnerDir = path.join(tempRoot, 'runner');
    fs.mkdirSync(runnerDir, { recursive: true });
    const imports = importEntries.map((e) => `\t${e.pkgAlias} "${e.importPath}"`).join('\n');
    const casesSlice = importEntries.map((e) => `\t\t{"${e.pkgAlias}", ${e.expr}},`).join('\n');
    const mainGo = `package main

import (
	"fmt"
	"os"
	"strings"

	"github.com/vivaui/viva/app"
	"github.com/vivaui/viva/headless"
	"github.com/vivaui/viva/ui"
	"github.com/vivaui/viva/ui/desktop"
${imports}
)

type formAPI interface {
	AppConfig() app.Config
	PageConfig() ui.PageConfig
}

type entry struct {
	name string
	make func() formAPI
}

func runOne(name string, makeFn func() formAPI) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic: %v", r)
		}
	}()
	f := makeFn()
	cfg := f.AppConfig()
	if cfg.Width <= 0 { cfg.Width = 900 }
	if cfg.Height <= 0 { cfg.Height = 700 }
	p := ui.NewPage(f.PageConfig())
	dcfg := desktop.Configure(p, cfg)
	s, oerr := headless.Open(dcfg, nil, headless.Options{Scale: 1})
	if oerr != nil { return fmt.Errorf("headless.Open: %w", oerr) }
	defer s.Close()
	_ = s.Resize(cfg.Width, cfg.Height)
	if ferr := s.Frame(); ferr != nil { return fmt.Errorf("Frame: %w", ferr) }
	img, ierr := s.Image()
	if ierr != nil { return fmt.Errorf("Image: %w", ierr) }
	if img == nil { return fmt.Errorf("nil image") }
	// Click up to 6 non-label hit controls to exercise event handlers
	snap := s.Snapshot()
	clicked := 0
	for _, h := range snap.Hits {
		if h.Disabled || h.IsLabel || h.Label == "" { continue }
		b := h.Bounds
		if err := s.Click(b.X + b.Width/2, b.Y + b.Height/2); err != nil {
			return fmt.Errorf("click %q: %w", h.Label, err)
		}
		clicked++
		if clicked >= 6 { break }
	}
	return nil
}

func main() {
	cases := []entry{
${casesSlice}
	}
	var failed []string
	for _, c := range cases {
		if err := runOne(c.name, c.make); err != nil {
			failed = append(failed, c.name + ": " + err.Error())
		}
	}
	if len(failed) > 0 {
		fmt.Fprintln(os.Stderr, "FAILED CASES:\\n" + strings.Join(failed, "\\n"))
		os.Exit(1)
	}
	fmt.Printf("ALL %d HEADLESS CASES PASSED\\n", len(cases))
}
`;
    fs.writeFileSync(path.join(runnerDir, 'main.go'), mainGo);

    const gomod = `module contracttest

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${VIVA_DIR}
`;
    fs.writeFileSync(path.join(tempRoot, 'go.mod'), gomod);

    // Populate go.sum for all deps including viva tool packages (tool deps resolved via -mod=mod later)
    let r = runCmd('go', ['mod', 'tidy'], tempRoot);
    expect(r.ok, `go mod tidy failed:\n${r.out}`).toBe(true);

    r = runCmd('go', ['build', './...'], tempRoot);
    if (!r.ok) {
      if (KEEP_TEMP) console.log('Temp kept at', tempRoot);
      expect.fail(`go build failed:\n${r.out.slice(0, 12000)}`);
    }

    // Run viva vet (uses -mod=mod to resolve cmd/viva tool deps in temp module only)
    r = runCmd('go', ['run', '-mod=mod', 'github.com/vivaui/viva/cmd/viva', 'vet', './...'], tempRoot);
    if (!r.ok) {
      if (KEEP_TEMP) console.log('Temp kept at', tempRoot);
      expect.fail(`viva vet failed:\n${r.out.slice(0, 16000)}`);
    }

    // Build & run headless harness
    r = runCmd('go', ['build', '-tags', 'vivahead', '-o', path.join(tempRoot, 'headless_bin'), './runner'], tempRoot);
    if (!r.ok) {
      if (KEEP_TEMP) console.log('Temp kept at', tempRoot);
      expect.fail(`runner build failed:\n${r.out.slice(0, 12000)}`);
    }
    r = runCmd(path.join(tempRoot, 'headless_bin'), [], tempRoot);
    if (!r.ok) {
      if (KEEP_TEMP) console.log('Temp kept at', tempRoot);
      expect.fail(`headless run failed:\n${r.out.slice(0, 16000)}`);
    }
    expect(r.out).toContain('HEADLESS CASES PASSED');

    // Second headless run with Viva dev build tag enabled so attrcheck rules execute and panic on invalid Box chains.
    r = runCmd('go', ['build', '-tags', 'vivahead dev', '-o', path.join(tempRoot, 'headless_dev_bin'), './runner'], tempRoot);
    if (!r.ok) {
      if (KEEP_TEMP) console.log('Temp kept at', tempRoot);
      expect.fail(`dev runner build failed:\n${r.out.slice(0, 12000)}`);
    }
    r = runCmd(path.join(tempRoot, 'headless_dev_bin'), [], tempRoot);
    if (!r.ok) {
      if (KEEP_TEMP) console.log('Temp kept at', tempRoot);
      expect.fail(`dev headless run failed:\n${r.out.slice(0, 20000)}`);
    }
    expect(r.out).toContain('HEADLESS CASES PASSED');
  }, 300000);
});

function insertIntoComplex(doc: FormDocument, specId: string, pos: { left: number; top: number }, parent?: NodeSpec, extraProps?: Record<string, unknown>): NodeSpec {
  const spec = getControlSpec(specId)!;
  const names = new Set<string>();
  const collect = (n: NodeSpec) => { names.add(n.name); for (const s of n.slots ?? []) s.children.forEach(collect); };
  collect(doc.root);
  const name = `${spec.defaultBaseName}${names.size + 1}`;
  const props: Record<string, unknown> = {};
  for (const pr of spec.props) props[pr.key] = pr.default;
  Object.assign(props, extraProps ?? {});
  if ('bindField' in props) props.bindField = `${name}Val`;
  if ('stateField' in props) props.stateField = name;
  const node: NodeSpec = {
    id: `n_complex_${Math.random().toString(36).slice(2, 10)}`,
    type: spec.id, name, props,
    layout: parent ? { mode: 'flow' } : { mode: 'absolute', left: pos.left, top: pos.top, width: spec.defaultSize.width, height: spec.defaultSize.height, rightOffset: 200, bottomOffset: 200, anchors: { left: true, top: true, right: false, bottom: false } },
    events: {},
    slots: (spec.slots ?? []).map((s) => ({ id: s.id, label: s.label, layout: { ...s.defaultLayout }, children: [] }))
  };
  if (parent) {
    const slot = parent.slots?.find((s) => s.id === 'content') ?? parent.slots?.[0];
    if (!slot) throw new Error('parent has no content slot');
    if (slot.layout.mode === 'flow') node.layout = { mode: 'flow' };
    slot.children.push(node);
  } else {
    doc.root.slots![0].children.push(node);
  }
  void innerRef(node);
  return node;
}

function innerRef(n: NodeSpec): NodeSpec { return n; }

function insertIntoComplexOverlay(doc: FormDocument, specId: string, extraProps: Record<string, unknown>): NodeSpec {
  const n = insertIntoComplex(doc, specId, { left: 0, top: 0 }, undefined, extraProps);
  const rootChildren = doc.root.slots![0].children;
  const idx = rootChildren.indexOf(n);
  if (idx >= 0) rootChildren.splice(idx, 1);
  n.layout = { mode: 'absolute', left: 0, top: 0, width: 440, height: 240, rightOffset: 0, bottomOffset: 0, anchors: { left: true, top: true, right: false, bottom: false } };
  doc.nonVisual.push(n);
  return n;
}
