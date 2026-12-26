import { execFileSync } from 'node:child_process';
import type {
  FormDocument, NodeLayout, NodeSpec, SenderMode, SlotInstance
} from '../types';
import type { ControlSpec, NodeBuildContext, PropertySpec } from '../registry/types';
import { getControlSpec } from '../registry/specs';
import { bindFieldName, openFieldName, resolveStateFieldName, resolveHandleFieldName, resolveFieldTokens } from '../registry/specs';
import { encodeValue } from '../registry/goValue';
import { goColor, goNumber, goString } from '../utils';
import { dockSizeOf, partitionDockChildren } from '../model/dock';

export interface CodegenOptions {
  senderMode?: SenderMode;
  previewInstrumentation?: boolean;
  openOverlayIds?: string[]; // in preview instrumentation: force open=true for these overlay node ids
}

export interface CodegenResult {
  rawCode: string;
  errors: string[];
}

export function formatGoSource(rawCode: string, gofmtBin = 'gofmt'): { code: string; error?: string } {
  try {
    const out = execFileSync(gofmtBin, [], {
      input: rawCode,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024
    });
    return { code: out };
  } catch (err) {
    const e = err as { stderr?: string | Buffer; message?: string };
    const stderr = typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8');
    return { code: rawCode, error: stderr || e.message || 'gofmt failed' };
  }
}

export function generateFormGo(doc: FormDocument, options: CodegenOptions = {}): CodegenResult {
  const senderMode: SenderMode = options.senderMode ?? 'snapshot';
  const instr = Boolean(options.previewInstrumentation);
  const errors: string[] = [];
  let rowIndexScope: string | undefined;
  let rowDataExprScope: string | undefined;

  const structName = doc.go.structName;
  const imports = new Map<string, string>(); // importPath -> alias or ''
  imports.set('github.com/vivaui/viva/ui', '');

  const fields = new Map<string, { type: string; inits: Set<string>; late?: boolean }>();
  let needControlHandleType = false;
  const addField = (name: string, type: string, init?: string) => {
    if (!name) return;
    let entry = fields.get(name);
    if (!entry) {
      entry = { type, inits: new Set<string>() };
      fields.set(name, entry);
    } else if (entry.type !== type) {
      errors.push(`字段 ${name} 被声明了不同类型: ${entry.type} 与 ${type}`);
    }
    if (init) entry.inits.add(init);
  };

  const allNodes: NodeSpec[] = [];
  const overlayNodes: NodeSpec[] = [];
  const collectNodes = (n: NodeSpec) => {
    const spec = getControlSpec(n.type);
    allNodes.push(n);
    if (spec?.placement === 'formOverlay' || (spec && n === doc.root && false)) {
      overlayNodes.push(n);
      // Still visit overlay slots for field/import/state discovery (renderNode skips formOverlay in inline pass)
      for (const s of n.slots ?? []) s.children.forEach(collectNodes);
      return;
    }
    for (const s of n.slots ?? []) s.children.forEach(collectNodes);
  };
  collectNodes(doc.root);
  for (const nv of doc.nonVisual) {
    if (!overlayNodes.some((o) => o.id === nv.id)) overlayNodes.push(nv);
    const collectNonVis = (n: NodeSpec) => {
      allNodes.push(n);
      for (const s of n.slots ?? []) s.children.forEach(collectNonVis);
    };
    collectNonVis(nv);
  }

  const anchorIds = new Set<string>([doc.root.id]);
  for (const n of allNodes) {
    const sp = getControlSpec(n.type);
    if (!sp) continue;
    for (const pr of sp.props) {
      if (pr.type.kind !== 'nodeRef') continue;
      const v = n.props[pr.key];
      if (typeof v === 'string' && v.trim()) anchorIds.add(v.trim());
    }
  }
  const vBoxVar = (id: string): string => 'vBox_' + id.replace(/[^A-Za-z0-9_]/g, '_');

  // Collect imports and fields from specs
  for (const n of allNodes) {
    const spec = getControlSpec(n.type);
    if (!spec) {
      errors.push(`节点 ${n.name} 使用了未注册的控件类型 ${n.type}`);
      continue;
    }
    for (const imp of spec.imports ?? []) {
      imports.set(imp.path, imp.alias ?? '');
    }
    for (const f of spec.stateFields ?? []) {
      const name = f.nameExpr(n);
      const init = f.initExpr?.(n);
      addField(name, f.type, init);
      if (f.initAfterOthers && fields.get(name)) fields.get(name)!.late = true;
    }
    if (spec.programmaticHandle && n.id !== doc.root.id) {
      const hf = resolveHandleFieldName(n);
      const propsNow = effectivePropsStatic(spec, n);
      const labelVal = spec.handleLabelProp ? String(propsNow[spec.handleLabelProp] ?? '') : '';
      const hasDis = spec.props.some((p) => p.key === 'disabled');
      const disVal = hasDis && Boolean(propsNow.disabled) ? 'true' : 'false';
      const visVal = propsNow.visible === false ? 'false' : 'true';
      needControlHandleType = true;
      addField(hf, '*ControlHandle', `m.${hf} = &ControlHandle{Label: ${goString(labelVal)}, Disabled: ${disVal}, Visible: ${visVal}}`);
    }
    for (const imp of extraImportsForNode(n)) {
      imports.set(imp.path, imp.alias ?? '');
    }
  }

  if (senderMode === 'box') imports.set('github.com/vivaui/viva/ui', '');
  if (needsDesktop(doc)) imports.set('github.com/vivaui/viva/ui/desktop', '');
  imports.set('github.com/vivaui/viva/app', '');

  const reservedMethodNames = new Set(['View', 'AppConfig', 'PageConfig']);
  for (const fname of fields.keys()) {
    if (reservedMethodNames.has(fname)) errors.push(`字段名 ${fname} 与生成的方法名冲突，请修改绑定字段名`);
  }

  const overlayIds = new Set(options.openOverlayIds ?? []);
  const overlayForceOrder = new Map<string, number>();
  const forcedOpenStmts: string[] = [];
  let bodyMain = renderNodeStatements(doc.root, true);
  const overlayStmts: string[] = [];
  const emittedOverlayIds = new Set<string>();
  for (const ov of overlayNodes) {
    if (emittedOverlayIds.has(ov.id)) continue;
    emittedOverlayIds.add(ov.id);
    const stmt = renderOverlayStatements(ov, overlayIds.has(ov.id) && instr);
    if (stmt.trim()) overlayStmts.push(stmt);
  }

  const viewBodyParts = [bodyMain.trim(), ...forcedOpenStmts.map((s) => s + '\n').join('').trim(), ...overlayStmts.map((s) => s.trim()).filter(Boolean)].filter(Boolean);
  const anchorVarDecls = [...anchorIds].sort().map((id) => `var ${vBoxVar(id)} ui.Box\n_ = ${vBoxVar(id)}`).join('\n');
  let viewBody = [anchorVarDecls, ...viewBodyParts].filter((x) => x && x.trim()).join('\n');

  if (instr) {
    const lines = ['VivavNodeBoxes = map[string]ui.Box{}', 'VivavSlotBoxes = map[string]ui.Box{}'];
    viewBody = [...lines, viewBody].join('\n');
  }

  const initLines: string[] = [];
  for (const [, f] of [...fields.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!f.late) for (const init of [...f.inits].sort()) initLines.push(init);
  }
  for (const [, f] of [...fields.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (f.late) for (const init of [...f.inits].sort()) initLines.push(init);
  }
  const callbackInitSet = new Set<string>();
  for (const n of allNodes) {
    const sp = getControlSpec(n.type);
    if (!sp) continue;
    for (const ev of sp.events) {
      if (!ev.callbackTpl) continue;
      const method = n.events[ev.id];
      if (typeof method !== 'string' || !method.trim()) continue;
      const tpl = resolveFieldTokens(ev.callbackTpl.replace(/\{call\}/g, `m.${method}`), n);
      callbackInitSet.add(tpl);
    }
  }
  for (const line of [...callbackInitSet].sort()) initLines.push(line);

  const allFieldInitsText = initLines.join('\n');
  const usesGfx = bodyNeedsPlaceholderBitmap() || fieldLinesUsesGfx(fields) || (allFieldInitsText + '\n' + viewBody).includes('gfx.');
  if (usesGfx) imports.set('github.com/vivaui/viva/gfx', '');
  else imports.delete('github.com/vivaui/viva/gfx');
  const usedTextForImports = [...fields.values()].map((f) => f.type).join(' ') + '\n' + initLines.join('\n') + '\n' + viewBody;
  for (const [p, alias] of [...imports.entries()]) {
    if (p === 'github.com/vivaui/viva/ui' || p === 'github.com/vivaui/viva/app' || p === 'github.com/vivaui/viva/ui/desktop' || p === 'github.com/vivaui/viva/gfx') continue;
    const q = alias || (p.split('/').pop() || '');
    if (!usedTextForImports.includes(q + '.')) imports.delete(p);
  }
  const importLines = formatImports(imports);
  const businessEmbed = doc.go.businessModel.trim() ? `\t${doc.go.businessModel.trim()}\n` : '';
  const fieldLines = [...fields.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, f]) => `\t${name} ${f.type}`)
    .join('\n');

  const windowThemeBlock = buildPageConfigExtra(doc);
  const runFuncName = `Run${structName.replace(/Form$/, '')}`;

  const chunks: string[] = [];
  chunks.push('// Code generated by vivav. DO NOT EDIT.\n');
  chunks.push(`// Source: ${doc.go.fileBase}.form.json (schemaVersion: ${doc.schemaVersion})\n`);
  chunks.push(`package ${doc.go.package}\n`);
  chunks.push(importLines);
  chunks.push(`var vivavStringLabel = func(s string) string { return s }\n`);
  if (bodyNeedsPlaceholderBitmap()) {
    chunks.push(`func vivavPlaceholderBitmap() gfx.Bitmap {
	const w, h = 64, 64
	pix := make([]byte, w*h*4)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := (y*w + x) * 4
			pix[i] = uint8(235 - y) // B
			pix[i+1] = uint8(215 - x/2) // G
			pix[i+2] = uint8(190 + x/4) // R
			pix[i+3] = 255
		}
	}
	return gfx.Bitmap{Pix: pix, Width: w, Height: h, Stride: w * 4}
}\n`);
  }

  if (allNodes.some((n) => n.type === 'viva.ui.Tree')) {
    chunks.push(`func vivavTreeVisibleIndices(depths []int, expanded []bool, dst []int) []int {
	n := 0
	skipDepth := -1
	for i, d := range depths {
		if skipDepth >= 0 {
			if d > skipDepth {
				continue
			}
			skipDepth = -1
		}
		if n < len(dst) {
			dst[n] = i
		}
		n++
		if i < len(expanded) && !expanded[i] {
			skipDepth = d
		}
	}
	if n > len(dst) {
		return dst
	}
	return dst[:n]
}
`);
  }

  if (needControlHandleType) {
    chunks.push(`// ControlHandle 是控件的程序化访问句柄（存于 XxxForm 字段上，不是 ui.Box）。
// 在 xxx.go 中修改 Label / Disabled / Visible 即可控制控件外观与可用性。
type ControlHandle struct {
	Label    string
	Disabled bool
	Visible  bool
}
`);
  }

  if (senderMode === 'snapshot') {
    chunks.push(`// Sender 描述一次事件的触发者（值快照，可安全保存或比较）。
type Sender struct {
	Name   string
	ID     ui.Identity
	Label  string
	Bounds ui.Rect
	Mods   ui.Modifiers
	Index  int
	Text   string
	Value  float64
}
`);
  } else {
    chunks.push('type EventBox = ui.Box\n');
  }

  chunks.push(`type ${structName} struct {
${businessEmbed}${fieldLines}
}
`);

  chunks.push(`func New${structName}() *${structName} {
	m := &${structName}{}
${initLines.length ? initLines.map((l) => `\t${l}`).join('\n') : '\t_ = m'}
	return m
}
`);

  chunks.push(`func (m *${structName}) AppConfig() app.Config {
	return app.Config{${buildAppConfigFields(doc).join(', ')}}
}
`);

  chunks.push(`func (m *${structName}) PageConfig() ui.PageConfig {
	cfg := ui.PageConfig{View: m.View}
${windowThemeBlock}
	return cfg
}
`);

  chunks.push(`func (m *${structName}) View() {
${viewBody || '\t_ = m'}
}
`);

  chunks.push(`func ${runFuncName}() error {
	m := New${structName}()
	return desktop.Run(m.AppConfig(), m.PageConfig())
}
`);

  const rawCode = chunks.join('\n');
  if (instr && !viewBody.includes('ui.')) {
    // keep ui import used in instrumented helper maps (already map[string]ui.Box)
  }

  function bodyNeedsPlaceholderBitmap(): boolean {
    return viewBody.includes('vivavPlaceholderBitmap()');
  }

  // ---- Closure-scoped helpers ----
  function renderNodeStatements(node: NodeSpec, isRoot: boolean, layoutChainOverride?: string): string {
    const spec = getControlSpec(node.type);
    if (!spec) return `// vivav: 跳过未知控件类型 ${node.type} (${node.name})`;
    if (spec.placement === 'formOverlay' && !isRoot) return ''; // hoisted to View tail
    if (node.props.visible === false && isRoot) {
      // Root never Hide
    }

    const hasDisProp = spec.props.some((p) => p.key === 'disabled');
    const handleDisChain = spec.programmaticHandle && !isRoot && hasDisProp ? `.Disabled(m.${resolveHandleFieldName(node)}.Disabled)` : '';
    const layoutPart = layoutChainOverride !== undefined
      ? layoutChainOverride
      : (spec.placement === 'formOverlay' ? '' : renderLayoutChain(node.layout, isRoot, false));
    const tailChain = layoutPart + renderBoxPropChain(spec, effectivePropsFor(node)) + handleDisChain;

    const ctx = makeBuildContext(node, tailChain);

    if (spec.customBlock) {
      const stmts = spec.customBlock(ctx, tailChain);
      const lines = ['{', stmts];
      if (spec.customBlockBoxVar) {
        if (anchorIds.has(node.id)) lines.push(`${vBoxVar(node.id)} = b`);
        if (instr) lines.push(`VivavNodeBoxes[${goString(node.id)}] = b`);
        lines.push('_ = b');
      }
      lines.push('}');
      return lines.join('\n');
    }

    if (spec.customStatements) {
      const stmts = spec.customStatements(ctx, tailChain);
      const lines = [`{\n${stmts}`];
      if (anchorIds.has(node.id)) lines.push(`\n${vBoxVar(node.id)} = b`);
      lines.push('\n_ = b');
      if (instr) lines.push(`\nVivavNodeBoxes[${goString(node.id)}] = b`);
      lines.push('\n}');
      return lines.join('');
    }

    const baseExpr = spec.customBoxChain
      ? spec.customBoxChain(ctx, tailChain)
      : expandCtorTemplate(spec.ctor, ctx) + tailChain + renderChildrenSuffix(node, spec);

    return emitBoxStatements(node, baseExpr, spec, isRoot);
  }

  function emitBoxStatements(node: NodeSpec, baseExpr: string, spec: ControlSpec, isRoot = false): string {
    const activeEvents = spec.events.filter((ev) => !ev.customOnly && ev.trigger.kind !== 'callbackField' && typeof node.events[ev.id] === 'string' && node.events[ev.id].length > 0);
    const handleOn = Boolean(spec.programmaticHandle) && !isRoot;
    const hiddenStatic = !isRoot && node.props.visible === false && !spec.programmaticHandle;
    const isAnchorTarget = anchorIds.has(node.id);
    const hasEventBlock = activeEvents.length > 0 || instr || handleOn || hiddenStatic || isAnchorTarget;
    if (!hasEventBlock) return baseExpr;
    const lines: string[] = ['{', `b := ${baseExpr}`];
    if (isAnchorTarget) lines.push(`${vBoxVar(node.id)} = b`);
    if (instr) {
      lines.push(`VivavNodeBoxes[${goString(node.id)}] = b`);
      if (spec.slotSurface === 'self') {
        for (const s of node.slots ?? []) {
          lines.push(`VivavSlotBoxes[${goString(node.id + '/' + s.id)}] = b`);
        }
      }
    }
    const evCode = renderEventChecks('b', node, spec);
    if (evCode) lines.push(evCode);
    lines.push('_ = b');
    lines.push('}');
    const block = lines.join('\n');
    if (handleOn) return `if m.${resolveHandleFieldName(node)}.Visible {\n${block}\n}`;
    if (hiddenStatic) return `if false {\n${block}\n}`;
    return block;
  }

  function renderOverlayStatements(node: NodeSpec, forceOpen: boolean): string {
    const spec = getControlSpec(node.type)!;
    let openExpr = `&m.${openFieldName(node)}`;
    if (forceOpen && instr) {
      let ord = overlayForceOrder.get(node.id);
      if (ord === undefined) { ord = overlayForceOrder.size; overlayForceOrder.set(node.id, ord); }
      if (ord < 250) {
        forcedOpenStmts.push(`VivavPreviewOpens[${ord}] = true`);
        openExpr = `&VivavPreviewOpens[${ord}]`;
      }
    }
    const title = goString(String(propVal(node, spec, 'title') ?? '弹窗'));
    const bodyClosure = slotClosureExpr(node, findSlot(node, 'body') ?? defaultSlot(node, 'body'), spec);
    const footerSlot = findSlot(node, 'footer');
    const footerClosure = footerSlot ? nullableSlotClosure(node, footerSlot, spec) : 'nil';

    if (spec.customBlock) {
      const boxProps = renderBoxPropChain(spec, effectivePropsFor(node));
      const ctx = makeBuildContext(node, boxProps, openExpr);
      const stmts = spec.customBlock(ctx, boxProps);
      const extra: string[] = [];
      if (instr) {
        const slotId = (node.slots ?? [])[0]?.id;
        if (slotId) extra.push(`if sb, ok := VivavSlotBoxes[${goString(node.id + '/' + slotId)}]; ok {\nVivavNodeBoxes[${goString(node.id)}] = sb\n}`);
      }
      return [`{\n${stmts}`, ...extra, `}`].join('\n');
    }
    if (spec.id === 'viva.ui.Modal') {
      const w = Number(propVal(node, spec, 'width') ?? 0) || 0;
      const h = Number(propVal(node, spec, 'height') ?? 0) || 0;
      const specFields = [w > 0 ? `Width: ${w}` : '', h > 0 ? `Height: ${h}` : ''].filter(Boolean).join(', ');
      const specExpr = specFields ? `ui.ModalSpec{${specFields}}` : 'ui.ModalSpec{}';
      const call = `ui.Modal(${openExpr}, ${title}, ${specExpr}, ${bodyClosure}, ${footerClosure})`;
      if (instr) {
        // Record body slot surface already recorded inside body closure; for nodeBounds of Modal use body slot surface if present.
        const bodyKey = `${node.id}/body`;
        return `${call}\nif sb, ok := VivavSlotBoxes[${goString(bodyKey)}]; ok {\nVivavNodeBoxes[${goString(node.id)}] = sb\n}`;
      }
      return call;
    }
    if (spec.id === 'viva.ui.Drawer') {
      const sideOpt = spec.props.find((pr) => pr.key === 'side');
      const sideGo = sideOpt && sideOpt.type.kind === 'enum' ? (sideOpt.type.options.find((o) => o.value === propVal(node, spec, 'side'))?.goExpr || 'ui.DrawerRight') : 'ui.DrawerRight';
      const dSpecParts = [`Side: ${sideGo}`];
      if (Number(propVal(node, spec, 'size') ?? 0) > 0) dSpecParts.push(`Size: ${goNumber(Number(propVal(node, spec, 'size')))}`);
      if (propVal(node, spec, 'noClose')) dSpecParts.push('NoClose: true');
      if (propVal(node, spec, 'nonModal')) dSpecParts.push('NonModal: true');
      const call = `ui.Drawer(${openExpr}, ${title}, ui.DrawerSpec{${dSpecParts.join(', ')}}, ${bodyClosure}, ${footerClosure})`;
      if (instr) {
        const bodyKey = `${node.id}/body`;
        return `${call}\nif sb, ok := VivavSlotBoxes[${goString(bodyKey)}]; ok {\nVivavNodeBoxes[${goString(node.id)}] = sb\n}`;
      }
      return call;
    }
    if (spec.customBoxChain || spec.ctor) {
      const boxProps = renderBoxPropChain(spec, effectivePropsFor(node));
      const ctx = makeBuildContext(node, boxProps, openExpr);
      const expr = spec.customBoxChain
        ? spec.customBoxChain(ctx, boxProps)
        : expandCtorTemplate(spec.ctor, ctx) + boxProps + renderChildrenSuffix(node, spec);
      return emitBoxStatements(node, expr, spec);
    }
    return '';
  }

  function renderChildrenSuffix(node: NodeSpec, spec: ControlSpec): string {
    const slots = node.slots ?? [];
    const mainSlot = findSlot(node, 'content') ?? slots.find((s) => s.id !== 'headerExtra' && s.id !== 'footer') ?? slots[0];
    if (!mainSlot) return '';
    if (spec.slotSurface === 'self' || spec.id === 'viva.ui.TextSelectionArea') {
      return `.Children(func() {\n${renderSlotChildren(mainSlot)}\n})`;
    }
    return `.Children(func() {\n${slotClosureInnerStatements(node, mainSlot, spec)}\n})`;
  }

  function slotClosureExpr(node: NodeSpec, slot: SlotInstance, spec: ControlSpec): string {
    return `func() {\n${slotClosureInnerStatements(node, slot, spec)}\n}`;
  }

  function nullableSlotClosure(node: NodeSpec, slot: SlotInstance, spec: ControlSpec): string {
    const inner = renderSlotChildren(slot).trim();
    if (!inner) return 'nil';
    return slotClosureExpr(node, slot, spec);
  }

  function slotClosureInnerStatements(node: NodeSpec, slot: SlotInstance, spec: ControlSpec): string {
    const inner = renderSlotChildren(slot);
    const surfaceChain = buildSlotSurfaceChain(slot);
    const surfaceStmt = surfaceChain + `.Children(func() {\n${inner}\n})`;
    if (instr) {
      // Wrap so slot surface Box is recorded after Children completes (b equivalent local var).
      const key = goString(`${node.id}/${slot.id}`);
      const block = `{\nsb := ${surfaceChain}\nVivavSlotBoxes[${key}] = sb\nsb.Children(func() {\n${inner}\n})\n}`;
      return applyScrollableWrap(block, slot);
    }
    return applyScrollableWrap(surfaceStmt, slot);
  }

  function applyScrollableWrap(innerStmt: string, slot: SlotInstance): string {
    if (!slot.layout.scrollable) return innerStmt;
    return `ui.Scroll().FillWidth().Children(func() {\n${innerStmt}\n})`;
  }

  function buildSlotSurfaceChain(slot: SlotInstance): string {
    const base = slot.layout.direction === 'row' ? 'ui.Row()' : 'ui.Column()';
    const parts: string[] = [];
    const w = slot.layout.width;
    if (typeof w === 'number') parts.push(`.Width(${goNumber(w)})`);
    else parts.push('.FillWidth()');
    const h = slot.layout.height;
    if (typeof h === 'number') parts.push(`.Height(${goNumber(h)})`);
    else if (h === 'fill') parts.push('.FillHeight()');
    else if (slot.layout.mode === 'absolute') parts.push('.Height(160)');
    if (slot.layout.grow) parts.push(`.Grow(${goNumber(slot.layout.grow)})`);
    if (slot.layout.pad) parts.push(`.Pad(${goNumber(slot.layout.pad)})`);
    if (slot.layout.mode === 'flow') {
      if (slot.layout.gap) parts.push(`.Gap(${goNumber(slot.layout.gap)})`);
      if (slot.layout.justify) {
        const j = alignConstExpr(slot.layout.justify, 'justify');
        if (j) parts.push(`.Justify(${j})`);
      }
      if (slot.layout.items) {
        const it = alignConstExpr(slot.layout.items, 'items');
        if (it) parts.push(`.Items(${it})`);
      }
    }
    return base + parts.join('');
  }

  function renderSlotChildren(slot: SlotInstance): string {
    const part = partitionDockChildren(slot.children);
    if (!part.hasDock) {
      return slot.children.map((c) => renderNodeStatements(c, false)).filter((s) => s.trim().length > 0).join('\n');
    }
    const renderGroup = (nodes: NodeSpec[], chainFn: (n: NodeSpec) => string) =>
      nodes.map((n) => {
        const spec = getControlSpec(n.type)!;
        const chain = chainFn(n);
        void spec;
        return renderNodeStatements(n, false, chain);
      }).filter((s) => s.trim().length > 0).join('\n');

    const topStmts = renderGroup(part.top, (n) => `.FillWidth().Height(${dockSizeOf(n, 'height', getControlSpec(n.type)!.defaultSize.height)})`);
    const bottomStmts = renderGroup(part.bottom, (n) => `.FillWidth().Height(${dockSizeOf(n, 'height', getControlSpec(n.type)!.defaultSize.height)})`);
    const leftStmts = renderGroup(part.left, (n) => `.Width(${dockSizeOf(n, 'width', getControlSpec(n.type)!.defaultSize.width)}).FillHeight()`);
    const rightStmts = renderGroup(part.right, (n) => `.Width(${dockSizeOf(n, 'width', getControlSpec(n.type)!.defaultSize.width)}).FillHeight()`);
    const clientStmts = renderGroup(part.client, () => `.Fill().Grow(1)`);

    // Delphi Align semantics: Top/Bottom get priority over Left/Right; Client fills the remainder.
    // Outer vertical Column stacks Top -> Middle(Row) -> Bottom, so Left/Right/Client height is
    // strictly bounded between Top and Bottom. Middle Row places Left -> Client(grow) -> Right.
    const middleInner = [leftStmts, clientStmts, rightStmts].filter((s) => s.trim().length > 0).join('\n');
    const middleRow = `ui.Row().FillWidth().Grow(1).Children(func() {\n${middleInner}\n})`;
    const dockBody = [topStmts, middleRow, bottomStmts].filter((s) => s.trim().length > 0).join('\n');
    const dockBlock = `ui.Column().Fill().Children(func() {\n${dockBody}\n})`;
    const freeStmts = part.free.map((c) => renderNodeStatements(c, false)).filter((s) => s.trim().length > 0).join('\n');
    return [dockBlock, freeStmts].filter((s) => s.trim().length > 0).join('\n');
  }

  function makeBuildContext(node: NodeSpec, tailChain: string, openExpr?: string): NodeBuildContext {
    const spec = getControlSpec(node.type)!;
    const props = effectivePropsFor(node);
    const slotCache = new Map<string, string>();
    const ctx: NodeBuildContext = {
      node,
      openExpr,
      rowDataExpr: rowDataExprScope,
      previewInstr: instr,
      prop: (key) => props[key],
      goProp: (key) => (spec.programmaticHandle && spec.handleLabelProp === key)
        ? `m.${resolveHandleFieldName(node)}.Label`
        : encodeProp(spec.props.find((p) => p.key === key), props[key]),
      fieldIdent: (propKey = 'bindField') => propFieldIdent(node, propKey),
      fieldExpr: (propKey = 'bindField') => `m.${propFieldIdent(node, propKey)}`,
      refFieldExpr: (propKey = 'bindField') => `&m.${propFieldIdent(node, propKey)}`,
      bindRef: (propKey = 'bindField') => `&m.${propFieldIdent(node, propKey)}`,
      choiceLabelFunc: () => 'vivavStringLabel',
      closureForSlot: (slotId) => {
        const slot = findSlot(node, slotId) ?? defaultSlot(node, slotId);
        return slotClosureExpr(node, slot, spec);
      },
      nullableClosureForSlot: (slotId) => {
        const slot = findSlot(node, slotId);
        if (!slot) return 'nil';
        return nullableSlotClosure(node, slot, spec);
      },
      hasSlotChildren: (slotId) => {
        const slot = findSlot(node, slotId);
        return Boolean(slot && slot.children.length > 0);
      },
      renderSlotStatements: (slotId) => {
        if (slotCache.has(slotId)) return slotCache.get(slotId)!;
        const slot = findSlot(node, slotId);
        const out = slot ? slotClosureInnerStatements(node, slot, spec) : '';
        slotCache.set(slotId, out);
        return out;
      },
      renderSlotRaw: (slotId) => {
        const slot = findSlot(node, slotId);
        return slot ? renderSlotChildren(slot) : '';
      },
      withRowScope: (indexExpr, dataExpr, render) => {
        const prevIdx = rowIndexScope;
        const prevData = rowDataExprScope;
        rowIndexScope = indexExpr;
        rowDataExprScope = dataExpr;
        try { return render(); } finally { rowIndexScope = prevIdx; rowDataExprScope = prevData; }
      },
      anchorExpr: () => {
        const ref = node.props.anchorNode;
        if (typeof ref === 'string' && ref.trim() && anchorIds.has(ref.trim())) return vBoxVar(ref.trim());
        if (typeof ref === 'string' && ref.trim()) {
          const found = allNodes.some((x) => x.id === ref.trim());
          if (found) return vBoxVar(ref.trim());
        }
        return vBoxVar(doc.root.id);
      },
      eventBlock: (bVar) => renderEventChecks(bVar, node, spec)
    };
    return ctx;
  }

  function renderEventChecks(bVar: string, node: NodeSpec, spec: ControlSpec): string {
    const lines: string[] = [];
    const boundEvents = spec.events.filter((ev) => !ev.customOnly && ev.trigger.kind !== 'callbackField' && typeof node.events[ev.id] === 'string' && node.events[ev.id].length > 0);
    for (const ev of boundEvents) {
      const method = node.events[ev.id];
      let cond = ev.trigger.expr;
      if (ev.trigger.kind === 'boxChain') cond = cond.replace(/\bb\./g, bVar + '.');
      cond = resolveFieldTokens(cond, node).replace(/\{res\}/g, spec.resultBoxVar || 'res');
      const idxE = ev.indexExpr ? resolveFieldTokens(ev.indexExpr, node) : undefined;
      const txtE = ev.textExpr ? resolveFieldTokens(ev.textExpr, node) : undefined;
      const valE = ev.valueExpr ? resolveFieldTokens(ev.valueExpr, node) : undefined;
      const call = senderMode === 'snapshot' ? buildSenderCall(method, node.name, idxE, txtE, valE) : `m.${method}(${bVar})`;
      if (ev.unpack) {
        const names = ev.unpack.names.map((nm) => nm);
        const ok = ev.unpack.okName || 'ok';
        const guards = names.filter((nm) => nm && nm !== '_').map((nm) => `_ = ${nm}`);
        lines.push(`if ${[...names, ok].join(', ')} := ${cond}; ${ok} {\n${[...guards, call].join('\n')}\n}`);
      } else {
        lines.push(`if ${cond} {\n${call}\n}`);
      }
    }
    return lines.join('\n');
  }

  function buildSenderCall(method: string, ctrlName: string, indexExpr?: string, textExpr?: string, valueExpr?: string): string {
    const idx = indexExpr ?? rowIndexScope ?? '-1';
    const tx = textExpr ?? '""';
    const vx = valueExpr ?? '0';
    return `m.${method}(Sender{\nName: ${goString(ctrlName)}, ID: b.N().ID, Label: b.N().Label, Bounds: b.Rect(), Mods: b.ClickModifiers(), Index: ${idx}, Text: ${tx}, Value: ${vx},\n})`;
  }

  function effectivePropsFor(node: NodeSpec): Record<string, unknown> {
    const spec = getControlSpec(node.type);
    if (!spec) return node.props;
    const out: Record<string, unknown> = {};
    for (const pr of spec.props) out[pr.key] = node.props[pr.key] !== undefined ? node.props[pr.key] : pr.default;
    return out;
  }

  function renderBoxPropChain(spec: ControlSpec, props: Record<string, unknown>): string {
    const emitProps = spec.props.filter((pr) => pr.emitTemplate !== undefined && (pr.target ?? 'box') === 'box');
    const indexed = emitProps.map((pr, i) => ({ pr, i })).sort((a, b) => ((a.pr.order ?? 100) - (b.pr.order ?? 100)) || (a.i - b.i));
    let out = '';
    for (const { pr } of indexed) {
      if ((spec.programmaticHandle && pr.key === 'disabled') || pr.key === 'visible') continue;
      const val = props[pr.key];
      const shouldEmit = pr.emitIf ? pr.emitIf(props) : val !== pr.default;
      if (!shouldEmit) continue;
      const tpl = pr.emitTemplate;
      if (typeof tpl === 'function') {
        out += tpl(val, props);
      } else if (typeof tpl === 'string') {
        const vGo = encodeProp(pr, val);
        out += tpl.replace(/\{value\}/g, vGo).replace(/\{p\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => {
          const other = spec.props.find((x) => x.key === k);
          return encodeProp(other, props[k]);
        });
      }
    }
    return out;
  }

  function renderLayoutChain(layout: NodeLayout, isRoot: boolean, parentIsGrid: boolean): string {
    if (isRoot) return '.Fill()';
    if (layout.mode === 'absolute') {
      const { left, top, width, height, rightOffset, bottomOffset, anchors } = layout;
      let out = '.Absolute()';
      if (anchors.left && anchors.right) out += `.Left(${goNumber(left)}).Right(${goNumber(rightOffset)})`;
      else if (anchors.left) out += `.Left(${goNumber(left)}).Width(${goNumber(width)})`;
      else if (anchors.right) out += `.Right(${goNumber(rightOffset)}).Width(${goNumber(width)})`;
      else out += `.Left(${goNumber(left)}).Width(${goNumber(width)})`;

      if (anchors.top && anchors.bottom) out += `.Top(${goNumber(top)}).Bottom(${goNumber(bottomOffset)})`;
      else if (anchors.top) out += `.Top(${goNumber(top)}).Height(${goNumber(height)})`;
      else if (anchors.bottom) out += `.Bottom(${goNumber(bottomOffset)}).Height(${goNumber(height)})`;
      else out += `.Top(${goNumber(top)}).Height(${goNumber(height)})`;
      return out;
    }
    let out = '';
    if (typeof layout.width === 'number') out += `.Width(${goNumber(layout.width)})`;
    else if (layout.width === 'fill') out += '.FillWidth()';
    if (typeof layout.height === 'number') out += `.Height(${goNumber(layout.height)})`;
    else if (layout.height === 'fill') out += '.FillHeight()';
    if (layout.grow !== undefined && layout.grow !== 0) out += `.Grow(${goNumber(layout.grow)})`;
    if (layout.shrink !== undefined && layout.shrink !== 0) out += `.Shrink(${goNumber(layout.shrink)})`;
    if (layout.alignSelf) {
      const selfExpr = alignConstExpr(layout.alignSelf, 'self');
      if (selfExpr) out += `.Self(${selfExpr})`;
    }
    if (layout.margin && layout.margin.some((v) => v !== 0)) {
      out += `.MarginSides(${layout.margin.map(goNumber).join(', ')})`;
    }
    if (layout.colSpan && layout.colSpan > 1) out += `.ColSpan(${layout.colSpan})`;
    if (layout.rowSpan && layout.rowSpan > 1) out += `.RowSpan(${layout.rowSpan})`;
    return out;
  }

  return { rawCode: chunks.join('\n'), errors };
}

function fieldLinesUsesGfx(fields: Map<string, { type: string }>): boolean {
  for (const f of fields.values()) if (f.type.includes('gfx.')) return true;
  return false;
}

function needsDesktop(_doc: FormDocument): boolean {
  return true;
}

function buildAppConfigFields(doc: FormDocument): string[] {
  const w = doc.window;
  const out = [
    `Title: ${goString(w.title)}`,
    `Width: ${goNumber(w.width)}`,
    `Height: ${goNumber(w.height)}`
  ];
  if (w.minWidth > 0) out.push(`MinWidth: ${goNumber(w.minWidth)}`);
  if (w.minHeight > 0) out.push(`MinHeight: ${goNumber(w.minHeight)}`);
  return out;
}

function buildPageConfigExtra(doc: FormDocument): string {
  const lines: string[] = [];
  if (doc.window.theme === 'light' || doc.window.theme === 'dark') {
    const fn = doc.window.theme === 'light' ? 'ui.LightTheme()' : 'ui.DarkTheme()';
    lines.push(`\tt := ${fn}\n\tcfg.Theme = &t`);
  }
  if (doc.window.background) {
    lines.push(`\tbg := ${goColor(doc.window.background)}\n\tcfg.Background = &bg`);
  }
  return lines.join('\n');
}

function formatImports(imports: Map<string, string>): string {
  // Filter internal marker keys
  const real = [...imports.entries()].filter(([p]) => !p.startsWith('__'));
  real.sort((a, b) => a[0].localeCompare(b[0]));
  const lines = real.map(([path, alias]) => alias ? `\t${alias} ${JSON.stringify(path)}` : `\t${JSON.stringify(path)}`);
  return `import (\n${lines.join('\n')}\n)\n`;
}

function extraImportsForNode(node: NodeSpec): { path: string; alias?: string }[] {
  const out: { path: string; alias?: string }[] = [];
  for (const val of Object.values(node.props)) {
    if (typeof val === 'string' && val.includes('gfx.Icon{') && !getControlSpec(node.type)?.imports?.some((i) => i.path === 'github.com/vivaui/viva/gfx')) {
      out.push({ path: 'github.com/vivaui/viva/gfx' });
    }
  }
  return out;
}

function encodeProp(pr: PropertySpec | undefined, val: unknown): string {
  if (!pr) return goString(String(val ?? ''));
  return encodeValue(pr.type, val, { goKind: pr.goKind, goTypeStr: pr.goTypeStr });
}

function expandCtorTemplate(template: string, ctx: NodeBuildContext): string {
  return template
    .replace(/\{p\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => ctx.goProp(k))
    .replace(/\{args\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => {
      const v = ctx.goProp(k);
      return v.replace(/^\[\]string\{/, '').replace(/\}$/, '');
    })
    .replace(/\{&m\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => `&m.${propFieldIdent(ctx.node, k)}`)
    .replace(/\{m\.([A-Za-z0-9_]+)\}/g, (_m, k: string) => `m.${propFieldIdent(ctx.node, k)}`)
    .replace(/\{([A-Za-z][A-Za-z0-9]*Field)\}/g, (_m, k: string) => propFieldIdent(ctx.node, k));
}

function propFieldIdent(node: NodeSpec, propKey: string): string {
  if (propKey === 'handleField') return resolveHandleFieldName(node);
  if (propKey === 'stateField') return resolveStateFieldName(node);
  if (propKey === 'bindField') return bindFieldName(node);
  if (propKey === 'colorField') { const v = typeof node.props.colorField === 'string' ? node.props.colorField.trim() : ''; return v || `${node.name}Color`; }
  const v = node.props[propKey];
  return typeof v === 'string' && v.trim() ? v.trim() : propKey;
}

function propVal(node: NodeSpec, spec: ControlSpec, key: string): unknown {
  if (node.props[key] !== undefined) return node.props[key];
  return spec.props.find((p) => p.key === key)?.default;
}

function findSlot(node: NodeSpec, slotId: string): SlotInstance | undefined {
  return (node.slots ?? []).find((s) => s.id === slotId);
}

function defaultSlot(node: NodeSpec, slotId: string): SlotInstance {
  return {
    id: slotId,
    layout: { mode: 'flow', direction: slotId === 'footer' ? 'row' : 'column', gap: 8 },
    children: []
  };
}

function alignConstExpr(name: string, kind: 'justify' | 'items' | 'self'): string {
  const validJustify: Record<string, string> = {
    start: 'ui.Start', center: 'ui.Center', end: 'ui.End', between: 'ui.Between'
  };
  const validItems: Record<string, string> = {
    start: 'ui.Start', center: 'ui.Center', end: 'ui.End', stretch: 'ui.Stretch', baseline: 'ui.Baseline'
  };
  const validSelf: Record<string, string> = {
    start: 'ui.Start', center: 'ui.Center', end: 'ui.End', stretch: 'ui.Stretch', baseline: 'ui.Baseline'
  };
  return (kind === 'justify' ? validJustify : kind === 'items' ? validItems : validSelf)[name] ?? '';
}

function effectivePropsStatic(spec: ControlSpec, node: NodeSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pr of spec.props) out[pr.key] = node.props[pr.key] !== undefined ? node.props[pr.key] : pr.default;
  return out;
}
