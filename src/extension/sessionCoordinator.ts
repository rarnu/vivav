import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type {
  FormDocument, SenderMode
} from '../core/types';
import { parseFormDocumentJson, serializeFormDocument } from '../core/schema';
import { findNodeLocationInDoc } from '../core/model/geometry';
import { effectiveProps, FUNCTIONAL_GROUPS, DOC_CATEGORIES, FUNCTIONAL_PALETTE_ITEMS, DOC_PALETTE_ITEMS } from '../core/registry';
import { getControlSpec } from '../core/registry/specs';
import {
  alignNodes, insertFromPalette, moveNodesByDelta, pasteClipboard, removeNodes,
  reparentNodes, reorderZ, resizeNode, setDesignFlag, toggleLock, unbindEvent,
  updateNodeLayoutFlow, updateProps, updateSlotLayout, updateWindow, makeClipboardPayload, reorderDockGroup
} from '../core/model/commands';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import { PreviewEngine, docUriToKey, type PreviewFrame } from '../core/preview/previewEngine';
import { bindEvent, pasteClipboard as pasteClipCmd } from '../core/model/commands';
import type { GeometryMaps } from '../core/model/geometry';
import type {
  DesignerToHostMessage, HostToDesignerMessage, HostToInspectorMessage, HostToPaletteMessage,
  InspectorStatePayload, InspectorToHostMessage, PaletteToHostMessage, PaletteItemView, SelectedNodePayload
} from '../shared/protocol';
import { getControlSpec as getSpec } from '../core/registry/specs';
import { pathsForFormJson, resolveGoTools } from './projectDetector';
import { triggerEventAction } from './eventService';
import { buildWebviewHtml } from './webviewHtml';

interface SessionEntry {
  docUri: string; // uri.toString()
  uri: vscode.Uri;
  formKey: string;
  document: vscode.TextDocument;
  doc: FormDocument | null;
  parseErrors: string[];
  selectedIds: string[];
  webview?: vscode.Webview;
  lastFrame?: PreviewFrame;
  lastPreviewStatus: 'idle' | 'building' | 'ready' | 'error';
  lastPreviewMessage?: string;
  geometry?: GeometryMaps;
  lastCode: string;
  codegenTimer?: NodeJS.Timeout;
  past: FormDocument[];
  future: FormDocument[];
  lastContinuousAt: number;
  dirtyPreview: boolean;
}

export class SessionCoordinator {
  private sessions = new Map<string, SessionEntry>();
  private activeDocUri?: string;
  private clipboardPayload: ReturnType<typeof makeClipboardPayload> | null = null;
  public showOverlayEdit = true;
  public autoSyncPreview = true;

  private designerViews = new Set<vscode.Webview>();
  private paletteView?: vscode.Webview;
  private inspectorView?: vscode.Webview;
  private preview: PreviewEngine;
  private codegenTimers = new Map<string, NodeJS.Timeout>();
  public onStructureChanged: () => void = () => {};
  public onActiveFormChanged: () => void = () => {};
  private diag: vscode.DiagnosticCollection;
  public output: vscode.OutputChannel;
  private senderMode: SenderMode;

  constructor(private extensionUri: vscode.Uri) {
    this.diag = vscode.languages.createDiagnosticCollection('vivav');
    this.output = vscode.window.createOutputChannel('Vivav');
    this.senderMode = vscode.workspace.getConfiguration('vivav').get<string>('events.senderMode', 'snapshot') === 'box' ? 'box' : 'snapshot';
    const { goBin, gofmtBin } = resolveGoTools();
    this.preview = new PreviewEngine({
      goBin, gofmtBin,
      senderMode: this.senderMode,
      debounceMs: vscode.workspace.getConfiguration('vivav').get<number>('preview.debounceMs', 180),
      scale: 1,
      onFrame: (key, frame) => {
        const st = this.findSessionByFormKey(key);
        if (!st) return;
        st.lastFrame = frame;
        st.geometry = { nodeBounds: frame.nodeBounds || {}, slotSurfaces: frame.slotSurfaces || {} };
        st.lastPreviewStatus = 'ready';
        this.postToDesigner(st, { type: 'previewFrame', frame });
        this.postToDesigner(st, { type: 'previewStatus', status: 'ready' });
      },
      onStatus: (key, status, message) => {
        const st = this.findSessionByFormKey(key);
        if (!st) return;
        st.lastPreviewStatus = status;
        st.lastPreviewMessage = message;
        this.postToDesigner(st, { type: 'previewStatus', status, message });
      },
      onLog: (_key, line) => {
        this.output.appendLine(line);
      },
      onDiagnostics: (key, errs) => {
        const st = this.findSessionByFormKey(key);
        if (!st) return;
        const dir = path.dirname(st.uri.fsPath);
        const byFile = new Map<string, vscode.Diagnostic[]>();
        for (const e of errs) {
          const abs = path.isAbsolute(e.file) ? e.file : path.resolve(dir, e.file);
          const uri = vscode.Uri.file(abs);
          const d = new vscode.Diagnostic(
            new vscode.Range(Math.max(0, e.line - 1), Math.max(0, e.col - 1), Math.max(0, e.line - 1), Math.max(0, e.col + 1)),
            e.message, vscode.DiagnosticSeverity.Error
          );
          d.source = 'vivav preview';
          const list = byFile.get(uri.toString()) || [];
          list.push(d);
          byFile.set(uri.toString(), list);
        }
        this.diag.clear();
        for (const [k, list] of byFile) this.diag.set(vscode.Uri.parse(k), list);
      }
    });

    vscode.workspace.onDidChangeTextDocument((e) => this.onTextDocumentChanged(e));
    vscode.workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      const st = this.sessions.get(key);
      if (st && !doc.isDirty) {
        // Document closed (e.g. designer tab closed) -> release preview process for it.
        const stillOpen = vscode.workspace.textDocuments.some((d) => d.uri.toString() === key);
        if (!stillOpen) this.closeSession(key);
      }
    });
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (!ed) return;
      const st = this.sessions.get(ed.document.uri.toString());
      if (st) this.setActiveSession(st.docUri);
    });
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.uri.fsPath.endsWith('.form.json')) {
        const st = this.sessions.get(doc.uri.toString());
        if (st) this.runCodegenAndMaybePreview(st, true);
      } else if (doc.uri.fsPath.endsWith('.go') && !doc.uri.fsPath.endsWith('_form.go')) {
        // Logic code saved -> refresh live preview so new handler code runs in run-preview
        const dir = path.dirname(doc.uri.fsPath);
        for (const st of this.sessions.values()) {
          if (path.dirname(st.uri.fsPath) === dir) {
            this.preview.scheduleUpdate(st.uri.toString(), st.doc!, st.doc ? this.overlayIdsToOpen(st) : undefined);
          }
        }
      }
    });
  }

  private overlayIdsToOpen(st: SessionEntry): string[] | undefined {
    if (this.showOverlayEdit) return undefined;
    return [];
  }

  private findSessionByFormKey(key: string): SessionEntry | undefined {
    for (const st of this.sessions.values()) if (st.formKey === key) return st;
    return undefined;
  }

  getActiveEntry(): SessionEntry | undefined {
    return this.activeDocUri ? this.sessions.get(this.activeDocUri) : undefined;
  }

  getEntry(docUri: string): SessionEntry | undefined {
    return this.sessions.get(docUri);
  }

  getAllEntries(): SessionEntry[] {
    return [...this.sessions.values()];
  }

  setActiveSession(docUri: string): void {
    if (!this.sessions.has(docUri)) return;
    if (this.activeDocUri === docUri) return;
    this.activeDocUri = docUri;
    this.onActiveFormChanged();
    this.pushInspectorState();
    this.pushPaletteState();
    this.onStructureChanged();
    const st = this.sessions.get(docUri)!;
    if (!st.webview) {
      // Preview warm restart for foreground tab if needed (PreviewEngine already keeps its own session)
    }
  }

  registerDesigner(uri: vscode.Uri, webview: vscode.Webview): () => void {
    const docUri = uri.toString();
    let st = this.sessions.get(docUri);
    const vsDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === docUri);
    if (!vsDoc) throw new Error('TextDocument not open for custom editor');
    if (!st) {
      const parsed = parseFormDocumentJson(vsDoc.getText());
      st = {
        docUri, uri, formKey: docUriToKey(docUri), document: vsDoc,
        doc: parsed.doc ?? null, parseErrors: parsed.errors,
        selectedIds: [], webview,
        lastPreviewStatus: 'idle', lastCode: '', past: [], future: [], lastContinuousAt: 0,
        dirtyPreview: true
      };
      this.sessions.set(docUri, st);
      if (st.doc) {
        const gen = this.generateClean(st.doc);
        st.lastCode = gen ?? '';
      }
    } else {
      st.webview = webview;
      st.document = vsDoc;
      if (!st.doc) {
        const parsed = parseFormDocumentJson(vsDoc.getText());
        st.doc = parsed.doc ?? null;
        st.parseErrors = parsed.errors;
      }
    }
    webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    webview.html = buildWebviewHtml(webview, this.extensionUri, 'designer', 'Vivav Form Designer');
    webview.onDidReceiveMessage((msg: DesignerToHostMessage) => void this.handleDesignerMessage(st!.docUri, msg));
    this.setActiveSession(docUri);

    if (st.doc) {
      this.runCodegenAndMaybePreview(st, true);
      if (this.autoSyncPreview) this.preview.scheduleUpdate(st.uri.toString(), st.doc, this.overlayIdsToOpen(st));
    }
    return () => {
      if (st!.webview === webview) st!.webview = undefined;
    };
  }

  private closeSession(docUri: string): void {
    const st = this.sessions.get(docUri);
    if (!st) return;
    if (st.codegenTimer) clearTimeout(st.codegenTimer);
    this.preview.closeForm(docUri);
    this.sessions.delete(docUri);
    if (this.activeDocUri === docUri) {
      this.activeDocUri = this.sessions.keys().next().value;
      this.onActiveFormChanged();
      this.pushInspectorState();
      this.onStructureChanged();
    }
  }

  private generateClean(doc: FormDocument): string | null {
    const { gofmtBin } = resolveGoTools();
    const gen = generateFormGo(doc, { senderMode: this.senderMode });
    if (gen.errors.length) {
      this.output.appendLine('Codegen validation errors:\n' + gen.errors.join('\n'));
      return null;
    }
    const f = formatGoSource(gen.rawCode, gofmtBin);
    if (f.error) {
      this.output.appendLine('gofmt error:\n' + f.error);
      return null;
    }
    return f.code;
  }

  private runCodegenAndMaybePreview(st: SessionEntry, forceNow = false): void {
    if (!st.doc) return;
    const cfg = vscode.workspace.getConfiguration('vivav');
    const autoSync = cfg.get<boolean>('codegen.autoSync', true);
    const delay = forceNow ? 0 : cfg.get<number>('codegen.debounceMs', 100);
    const existing = this.codegenTimers.get(st.docUri);
    if (existing) clearTimeout(existing);
    const run = async () => {
      this.codegenTimers.delete(st.docUri);
      if (!st.doc) return;
      const code = this.generateClean(st.doc);
      if (code === null) return;
      const paths = pathsForFormJson(st.uri.fsPath);
      const existed = fs.existsSync(paths.formGoPath);
      const changed = code !== st.lastCode || !existed;
      st.lastCode = code;
      if (autoSync && changed) {
        try {
          await vscode.workspace.fs.writeFile(paths.formGoUri, Buffer.from(code, 'utf8'));
        } catch (err) {
          this.output.appendLine(`写入 ${paths.formGoPath} 失败: ${(err as Error).message}`);
          return;
        }
      }
      if (this.autoSyncPreview && (changed || forceNow)) {
        this.preview.scheduleUpdate(st.uri.toString(), st.doc!, this.overlayIdsToOpen(st));
      }
    };
    if (delay <= 0) void run();
    else this.codegenTimerSet(st.docUri, setTimeout(() => void run(), delay));
  }

  private codegenTimerSet(key: string, t: NodeJS.Timeout): void {
    this.codegenTimers.set(key, t);
  }

  private onTextDocumentChanged(e: vscode.TextDocumentChangeEvent): void {
    const key = e.document.uri.toString();
    const st = this.sessions.get(key);
    if (!st || e.contentChanges.length === 0) return;
    st.document = e.document;
    const parsed = parseFormDocumentJson(e.document.getText());
    st.parseErrors = parsed.errors;
    if (parsed.doc) {
      st.doc = parsed.doc;
      // Prune selection to existing node ids
      const validIds = new Set<string>();
      for (const n of allNodesOfDoc(st.doc)) validIds.add(n.id);
      const pruned = st.selectedIds.filter((id) => validIds.has(id));
      st.selectedIds = pruned;
      this.sendDesignerState(st);
      this.pushInspectorStateIfActive(st);
      this.pushStructureIfActive(st);
      this.runCodegenAndMaybePreview(st, false);
    } else {
      // Invalid JSON: keep last valid model on canvas, show error banner
      this.sendDesignerState(st);
    }
  }

  private sendDesignerState(st: SessionEntry): void {
    const msg: HostToDesignerMessage = {
      type: 'designerState',
      docUri: st.docUri,
      doc: st.doc,
      parseErrors: st.parseErrors,
      selectedIds: st.selectedIds,
      autoSyncPreview: this.autoSyncPreview
    };
    this.postToDesigner(st, msg);
  }

  private postToDesigner(st: SessionEntry, msg: HostToDesignerMessage): void {
    st.webview?.postMessage(msg);
  }

  registerPaletteView(webview: vscode.Webview): void {
    this.paletteView = webview;
    webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    webview.html = buildWebviewHtml(webview, this.extensionUri, 'palette', 'Tool Palette');
    webview.onDidReceiveMessage((m: PaletteToHostMessage) => void this.handlePaletteMessage(m));
    this.pushPaletteState();
  }

  registerInspectorView(webview: vscode.Webview): void {
    this.inspectorView = webview;
    webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    webview.html = buildWebviewHtml(webview, this.extensionUri, 'inspector', 'Object Inspector');
    webview.onDidReceiveMessage((m: InspectorToHostMessage) => void this.handleInspectorMessage(m));
    this.pushInspectorState();
  }

  refreshMetaConsumers(): void {
    this.pushPaletteState();
    this.pushInspectorState();
  }

  private pushPaletteState(): void {
    if (!this.paletteView) return;
    const toView = (item: (typeof FUNCTIONAL_PALETTE_ITEMS)[number]): PaletteItemView => {
      const spec = getSpec(item.controlSpecId);
      return {
        id: item.id, controlSpecId: item.controlSpecId, titleZh: item.titleZh, titleEn: item.titleEn,
        icon: item.icon, badge: item.badge, origin: item.origin, functionalGroup: item.functionalGroup,
        docCategory: item.docCategory, catalogId: item.catalogId, presetProps: item.presetProps,
        keywords: item.keywords, isContainer: Boolean(spec?.slots?.length)
      };
    };
    const msg: HostToPaletteMessage = {
      type: 'paletteInit',
      functionalItems: FUNCTIONAL_PALETTE_ITEMS.map(toView),
      docItems: DOC_PALETTE_ITEMS.map(toView),
      groups: FUNCTIONAL_GROUPS,
      docCategories: DOC_CATEGORIES.map((d) => ({ id: d.id, title: d.title })),
      hasActiveForm: Boolean(this.getActiveEntry())
    };
    this.paletteView.postMessage(msg);
  }

  private pushStructureIfActive(st: SessionEntry): void {
    if (this.activeDocUri === st.docUri) this.onStructureChanged();
  }

  private pushInspectorStateIfActive(st: SessionEntry): void {
    if (this.activeDocUri === st.docUri) this.pushInspectorState();
  }

  pushInspectorState(): void {
    if (!this.inspectorView) return;
    const st = this.getActiveEntry();
    if (!st || !st.doc) return;
    const payload = this.buildInspectorPayload(st);
    const msg: HostToInspectorMessage = { type: 'inspectorState', state: payload };
    this.inspectorView.postMessage(msg);
  }

  private buildInspectorPayload(st: SessionEntry): InspectorStatePayload {
    const doc = st.doc!;
    const specMap = new Map<string, SelectedNodePayload['properties']>();
    const buildNodePayload = (node: import('../core/types').NodeSpec): SelectedNodePayload => {
      const spec = getSpec(node.type)!;
      const key = node.type;
      let propViews = specMap.get(key);
      if (!propViews) {
        propViews = spec.props.map((p) => ({
          key: p.key, label: p.label, category: p.category, type: p.type, default: p.default,
          description: p.description, dependsOn: p.dependsOn
        }));
        if (spec.placement !== 'formOverlay') {
          propViews.push({
            key: 'align', label: '对齐方式 (Align)', category: '位置与尺寸',
            type: {
              kind: 'enum',
              options: [
                { value: 'none', label: 'alNone 无（普通布局）' },
                { value: 'top', label: 'alTop 顶部停靠（横向占满）' },
                { value: 'bottom', label: 'alBottom 底部停靠（横向占满）' },
                { value: 'left', label: 'alLeft 左侧停靠（纵向占满剩余高）' },
                { value: 'right', label: 'alRight 右侧停靠（纵向占满剩余高）' },
                { value: 'client', label: 'alClient 填满剩余空间' }
              ]
            },
            default: 'none'
          });
        }
        specMap.set(key, propViews);
      }
      const vals = effectiveProps(spec, node);
      if (spec.placement !== 'formOverlay') vals.align = typeof node.props.align === 'string' ? node.props.align : 'none';
      return {
        id: node.id, name: node.name, type: node.type, titleZh: spec.titleZh,
        isContainer: Boolean(spec.slots?.length), placement: spec.placement || 'child',
        layout: JSON.parse(JSON.stringify(node.layout)),
        properties: propViews,
        values: JSON.parse(JSON.stringify(vals)),
        events: spec.events.map((ev) => ({
          id: ev.id, label: ev.label, description: ev.description,
          bound: node.events[ev.id] || '',
          defaultMethodName: `${node.name}${ev.defaultSuffix}`
        })),
        slots: (node.slots ?? []).map((s) => ({
          id: s.id, label: s.label || s.id, layout: JSON.parse(JSON.stringify(s.layout)), childCount: s.children.length
        }))
      };
    };

    const selected: SelectedNodePayload[] = [];
    const allNodes = allNodesOfDoc(doc);
    for (const id of st.selectedIds) {
      const n = allNodes.find((x) => x.id === id);
      if (n) selected.push(buildNodePayload(n));
    }

    const senderMode: SenderMode = this.senderMode;
    const paths = pathsForFormJson(st.uri.fsPath);
    // Sync-compatible method names: compute via pure parser on disk + open docs
    const compatible = listCompatibleSync(paths.dir, doc.go.structName, senderMode);

    const nodeOptions: { id: string; label: string }[] = [];
    for (const n of allNodes) nodeOptions.push({ id: n.id, label: `${n.name} (${getSpec(n.type)?.title || n.type})` });

    return {
      docUri: st.docUri, formWindow: JSON.parse(JSON.stringify(doc.window)),
      nodes: selected, compatibleMethods: compatible, nodeOptions, senderMode
    };
  }

  private async commitJson(docUri: string, nextDoc: FormDocument, continuous = false): Promise<boolean> {
    const st = this.sessions.get(docUri);
    if (!st || !st.doc) return false;
    const now = Date.now();
    const coalesce = continuous && (now - st.lastContinuousAt < 600);
    if (!coalesce) {
      st.past.push(st.doc);
      if (st.past.length > 100) st.past.shift();
    }
    st.future = [];
    st.lastContinuousAt = continuous ? now : 0;
    st.doc = nextDoc;

    const doc = st.document;
    const text = serializeFormDocument(nextDoc);
    const we = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
    we.replace(doc.uri, fullRange, text);
    const ok = await vscode.workspace.applyEdit(we);
    const autoSave = vscode.workspace.getConfiguration('vivav').get<boolean>('design.autoSave', true);
    if (ok && autoSave) await st.document.save();
    return ok;
  }

  async undoActiveForm(): Promise<void> {
    const st = this.getActiveEntry();
    if (!st || !st.doc || st.past.length === 0) {
      await vscode.commands.executeCommand('undo');
      return;
    }
    const prev = st.past.pop()!;
    st.future.push(st.doc);
    await this.applyHistoryJson(st, prev);
  }

  async redoActiveForm(): Promise<void> {
    const st = this.getActiveEntry();
    if (!st || !st.doc || st.future.length === 0) return;
    const next = st.future.pop()!;
    st.past.push(st.doc);
    await this.applyHistoryJson(st, next);
  }

  private async applyHistoryJson(st: SessionEntry, target: FormDocument): Promise<void> {
    const doc = st.document;
    const text = serializeFormDocument(target);
    const we = new vscode.WorkspaceEdit();
    we.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
    st.doc = target;
    await vscode.workspace.applyEdit(we);
    if (vscode.workspace.getConfiguration('vivav').get<boolean>('design.autoSave', true)) await st.document.save();
  }

  private async handlePaletteMessage(m: PaletteToHostMessage): Promise<void> {
    if (m.type === 'ready') { this.pushPaletteState(); return; }
    const active = this.getActiveEntry();
    if (!active || !active.doc) return;
    if (m.type === 'paletteDragStart') {
      this.postToDesigner(active, { type: 'paletteDrag', paletteItemId: m.paletteItemId });
    } else if (m.type === 'paletteDragEnd') {
      this.postToDesigner(active, { type: 'paletteDrag', paletteItemId: null });
    } else if (m.type === 'palettePlaceAt') {
      // Place at center of root slot or selected container slot
      let parentId = active.doc.root.id;
      let slotId = active.doc.root.slots?.[0]?.id || 'content';
      if (active.selectedIds.length === 1) {
        const n = findNodeLocationInDoc(active.doc, active.selectedIds[0])?.node;
        if (n?.slots?.length) {
          parentId = n.id;
          slotId = n.slots.find((s) => s.id === 'content' || s.id === 'body')?.id || n.slots[0].id;
        }
      }
      const r = insertFromPalette(active.doc, {
        paletteItemId: m.paletteItemId, targetParentId: parentId, targetSlotId: slotId,
        localPoint: { left: 32, top: 32 }
      });
      if (!r.error) {
        await this.commitJson(active.docUri, r.doc);
        active.selectedIds = [r.nodeId];
        this.pushInspectorState();
      }
    }
  }

  private async handleInspectorMessage(m: InspectorToHostMessage): Promise<void> {
    if (m.type === 'ready') { this.pushInspectorState(); return; }
    if (m.type === 'focusDesignerNode') { this.selectNodes([m.nodeId]); return; }
    const targetSt = this.getActiveEntry();
    if (!targetSt || !targetSt.doc) return;
    const next = await this.applyCommonModelMessage(targetSt, m as unknown as DesignerToHostMessage);
    if (next) {
      await this.commitJson(targetSt.docUri, next.doc, next.continuous);
      if (next.toast) this.inspectorView?.postMessage({ type: 'toast', message: next.toast });
    }
  }

  async handleDesignerMessage(docUri: string, m: DesignerToHostMessage): Promise<void> {
    const st = this.sessions.get(docUri);
    if (!st) return;
    if (m.type === 'ready') {
      this.sendDesignerState(st);
      if (st.lastFrame) this.postToDesigner(st, { type: 'previewFrame', frame: st.lastFrame });
      this.postToDesigner(st, { type: 'previewStatus', status: st.lastPreviewStatus, message: st.lastPreviewMessage });
      return;
    }
    if (m.type === 'selectionChange') {
      st.selectedIds = m.selectedIds;
      this.pushInspectorStateIfActive(st);
      this.pushStructureIfActive(st);
      return;
    }
    if (m.type === 'undo') { await this.undoActiveForm(); return; }
    if (m.type === 'redo') { await this.redoActiveForm(); return; }
    if (m.type === 'openOutput') { this.output.show(true); return; }
    if (m.type === 'openFile') {
      const paths = pathsForFormJson(st.uri.fsPath);
      const target = m.kind === 'logic' ? paths.logicGoUri : paths.formGoUri;
      try {
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Active, preview: false });
      } catch {
        void vscode.window.showInformationMessage('对应 Go 文件不存在');
      }
      return;
    }
    if (m.type === 'runVivaDev') { this.runVivaDev(st); return; }
    if (m.type === 'regenerate') {
      st.lastCode = '';
      this.runCodegenAndMaybePreview(st, true);
      if (st.doc) await this.preview.updateNow(st.uri.toString(), st.doc, this.overlayIdsToOpen(st));
      return;
    }
    if (m.type === 'previewInput') {
      if (st.formKey) await this.preview.sendInput(st.formKey, m.action, m.args);
      return;
    }
    if (m.type === 'previewResize') {
      if (st.formKey) await this.preview.resizePreview(st.formKey, m.width, m.height);
      return;
    }
    if (m.type === 'previewTheme') {
      if (st.formKey) await this.preview.setPreviewTheme(st.formKey, m.theme);
      return;
    }
    if (m.type === 'previewLayoutCheck') {
      const probs = (await this.preview.layoutCheck(st.formKey)) || [];
      this.postToDesigner(st, { type: 'layoutCheckResult', problems: probs });
      return;
    }
    if (m.type === 'showOverlayEditChanged') {
      this.showOverlayEdit = m.show;
      if (st.doc) await this.preview.updateNow(st.uri.toString(), st.doc, this.overlayIdsToOpen(st));
      return;
    }
    if (m.type === 'triggerEvent') {
      if (!st.doc) return;
      await triggerEventAction({
        doc: st.doc, docUri: st.uri, nodeId: m.nodeId, eventId: m.eventId,
        action: m.action, methodName: (m as { methodName?: string }).methodName, mode: this.senderMode,
        onJsonCommit: (next) => this.commitJson(st.docUri, next)
      });
      return;
    }
    if (m.type === 'bindEventName') {
      if (!st.doc) return;
      const res = bindEvent(st.doc, m.nodeId, m.eventId, m.methodName);
      if (res.error) this.postToDesigner(st, { type: 'toast', message: res.error });
      else await this.commitJson(st.docUri, res.doc);
      return;
    }

    const res = await this.applyCommonModelMessage(st, m);
    if (res) {
      if (res.toast) this.postToDesigner(st, { type: 'toast', message: res.toast });
      await this.commitJson(st.docUri, res.doc, res.continuous);
      if (res.selectIds) {
        st.selectedIds = res.selectIds;
        this.pushInspectorStateIfActive(st);
      }
    }
  }

  private async applyCommonModelMessage(st: SessionEntry, m: DesignerToHostMessage | InspectorToHostMessage): Promise<{ doc: FormDocument; continuous?: boolean; toast?: string; selectIds?: string[] } | null> {
    const doc = st.doc;
    if (!doc) return null;
    switch (m.type) {
      case 'insertPaletteItem': {
        const r = insertFromPalette(doc, {
          paletteItemId: m.paletteItemId, targetParentId: m.targetParentId, targetSlotId: m.targetSlotId,
          index: m.index, localPoint: m.localPoint, slotWidth: m.slotWidth, slotHeight: m.slotHeight
        });
        if (r.error) return { doc, toast: r.error };
        return { doc: r.doc, selectIds: [r.nodeId] };
      }
      case 'moveNodes':
        return { doc: moveNodesByDelta(doc, m.ids, m.dx, m.dy, st.geometry, m.snap !== false) };
      case 'resizeNode':
        return { doc: resizeNode(doc, m.nodeId, m.patch as Parameters<typeof resizeNode>[2], st.geometry) };
      case 'updateNodeLayoutFlow':
        return { doc: updateNodeLayoutFlow(doc, m.nodeIds, m.patch) };
      case 'reparentNodes':
        return {
          doc: reparentNodes(doc, m.ids, m.targetParentId, m.targetSlotId, m.index, m.dropLocals, m.slotWidth !== undefined && m.slotHeight !== undefined ? { width: m.slotWidth, height: m.slotHeight } : undefined)
        };
      case 'duplicateNodes': {
        const payload = makeClipboardPayload(doc, m.ids);
        const { doc: next, pastedIds } = pasteClipCmd(doc, payload);
        return { doc: next, selectIds: pastedIds };
      }
      case 'updateProps': {
        const r = updateProps(doc, m.nodeIds, m.patch);
        if (r.error) return { doc, toast: r.error };
        return { doc: r.doc, continuous: m.continuous };
      }
      case 'updateWindow':
        return { doc: updateWindow(doc, m.patch as Partial<FormDocument['window']>), continuous: m.continuous };
      case 'updateSlotLayout':
        return { doc: updateSlotLayout(doc, m.nodeId, m.slotId, m.patch) };
      case 'removeNodes': {
        const next = removeNodes(doc, m.ids);
        return { doc: next, selectIds: [] };
      }
      case 'toggleLock':
        return { doc: toggleLock(doc, m.ids) };
      case 'setDesignFlag':
        return { doc: setDesignFlag(doc, m.patch as Partial<FormDocument['design']>) };
      case 'alignNodes':
        return { doc: alignNodes(doc, m.ids, m.mode, m.rects) };
      case 'reorderZ':
        return { doc: reorderZ(doc, m.ids, m.action) };
      case 'reorderDock': {
        const next = reorderDockGroup(doc, m.ids, m.targetGroupIndex);
        return { doc: next };
      }
      case 'copyNodes': {
        const payload = makeClipboardPayload(doc, m.ids);
        this.clipboardPayload = payload;
        await vscode.env.clipboard.writeText(JSON.stringify(payload));
        return { doc, toast: `已复制 ${payload.nodes.length} 个控件` };
      }
      case 'pasteNodes': {
        let payload = this.clipboardPayload;
        try {
          const txt = await vscode.env.clipboard.readText();
          const parsed = JSON.parse(txt);
          if (parsed && parsed.kind === 'vivav/nodes' && Array.isArray(parsed.nodes)) payload = parsed;
        } catch { /* use memory payload */ }
        if (!payload || !payload.nodes.length) return { doc, toast: '剪贴板中没有 Vivav 控件数据' };
        const { doc: next, pastedIds } = pasteClipboard(doc, payload);
        return { doc: next, selectIds: pastedIds };
      }
      case 'triggerEvent': {
        await triggerEventAction({
          doc, docUri: st.uri, nodeId: m.nodeId, eventId: m.eventId, action: m.action, methodName: (m as { methodName?: string }).methodName, mode: this.senderMode,
          onJsonCommit: (next) => this.commitJson(st.docUri, next)
        });
        return null;
      }
      case 'bindEventName': {
        const r = bindEvent(doc, m.nodeId, m.eventId, m.methodName);
        if (r.error) return { doc, toast: r.error };
        return { doc: r.doc };
      }
      default:
        return null;
    }
  }

  selectNodes(ids: string[]): void {
    const st = this.getActiveEntry();
    if (!st) return;
    st.selectedIds = ids;
    this.sendDesignerState(st);
    this.pushInspectorState();
    this.onStructureChanged();
  }

  runVivaDev(st: SessionEntry): void {
    if (!st.doc) return;
    const { goBin } = resolveGoTools();
    void goBin;
    const vivaBin = vscode.workspace.getConfiguration('vivav').get<string>('viva.path', 'viva') || 'viva';
    const formDir = path.dirname(st.uri.fsPath);
    // Find go.mod root
    let dir = formDir;
    while (dir !== path.dirname(dir) && !fs.existsSync(path.join(dir, 'go.mod'))) dir = path.dirname(dir);
    const moduleDir = fs.existsSync(path.join(dir, 'go.mod')) ? dir : formDir;
    const rel = path.relative(moduleDir, formDir).split(path.sep).join('/');
    const target = rel ? `./${rel}` : '.';
    const terminal = vscode.window.createTerminal({ name: 'Viva Dev', cwd: moduleDir });
    terminal.show();
    terminal.sendText(`${vivaBin} dev ${target}`);
  }

  async forceRegenerateAllOpen(): Promise<void> {
    for (const st of this.sessions.values()) {
      if (st.doc) {
        st.lastCode = '';
        this.runCodegenAndMaybePreview(st, true);
      }
    }
  }

  async cleanPreviewCacheDirs(): Promise<void> {
    this.preview.closeAllSessions();
    for (const folder of vscode.workspace.workspaceFolders || []) {
      const vivavDir = vscode.Uri.joinPath(folder.uri, '.vivav');
      try {
        const entries = await vscode.workspace.fs.readDirectory(vivavDir);
        for (const [name] of entries) {
          if (name.startsWith('preview-')) {
            await vscode.workspace.fs.delete(vscode.Uri.joinPath(vivavDir, name), { recursive: true });
          }
        }
      } catch { /* absent */ }
    }
  }

  dispose(): void {
    this.preview.dispose();
    for (const t of this.codegenTimers.values()) clearTimeout(t);
    this.codegenTimers.clear();
    this.diag.dispose();
    this.output.dispose();
  }
}


import { findGoMethods, listCompatibleMethods } from '../core/goSource/analyzeGo';
import { readPackageSourcesSync } from './projectDetector';

function listCompatibleSync(dir: string, structName: string, mode: SenderMode): string[] {
  const param = mode === 'snapshot' ? 'Sender' : 'EventBox';
  const files = readPackageSourcesSync(dir).map((s) => ({ fileName: s.fileName, text: s.text }));
  return listCompatibleMethods(files, structName, param).map((m) => m.method.name);
}

function allNodesOfDoc(doc: FormDocument): import('../core/types').NodeSpec[] {
  const out: import('../core/types').NodeSpec[] = [];
  const walk = (n: import('../core/types').NodeSpec) => {
    out.push(n);
    for (const s of n.slots ?? []) s.children.forEach(walk);
  };
  walk(doc.root);
  for (const nv of doc.nonVisual) walk(nv);
  return out;
}

export function selectNodesInCoordinator(coord: SessionCoordinator, ids: string[]): void {
  coord.selectNodes(ids);
}
