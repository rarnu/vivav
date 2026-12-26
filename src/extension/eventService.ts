import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getControlSpec, controlStubBodyPrefix } from '../core/registry/specs';
import type { EventSpec } from '../core/registry/types';
import { findNodeLocationInDoc } from '../core/model/geometry';
import {
  findGoMethods, findMethodOnStruct, listCompatibleMethods, planEventStub
} from '../core/goSource/analyzeGo';
import { pathsForFormJson, readPackageSourcesSync } from './projectDetector';
import type { FormDocument, SenderMode } from '../core/types';

export function senderParamType(mode: SenderMode): string {
  return mode === 'snapshot' ? 'Sender' : 'EventBox';
}

export async function listCompatibleHandlerNames(doc: FormDocument, formJsonPath: string, mode: SenderMode): Promise<string[]> {
  const paths = pathsForFormJson(formJsonPath);
  const sources = readPackageSourcesSync(paths.dir);
  const files = sources.map((s) => ({ fileName: s.fileName, text: s.text }));
  return listCompatibleMethods(files, doc.go.structName, senderParamType(mode)).map((x) => x.method.name);
}

export async function triggerEventAction(opts: {
  doc: FormDocument;
  docUri: vscode.Uri;
  nodeId: string;
  eventId: string;
  action: 'activate' | 'clear' | 'bindName';
  methodName?: string;
  mode: SenderMode;
  onJsonCommit: (nextDoc: FormDocument) => Promise<boolean>;
}): Promise<void> {
  const { doc, action, mode, docUri, nodeId, eventId, onJsonCommit } = opts;
  const paths = pathsForFormJson(docUri.fsPath);
  const node = findNodeLocationInDoc(doc, nodeId)?.node;
  if (!node) {
    void vscode.window.showWarningMessage('未找到选中的控件节点');
    return;
  }
  const spec = getControlSpec(node.type);
  const ev = spec?.events.find((e) => e.id === eventId);
  if (!ev) {
    void vscode.window.showWarningMessage('该控件不支持此事件');
    return;
  }

  if (action === 'clear') {
    const copyEvents = { ...node.events };
    delete copyEvents[eventId];
    const next = cloneWithNodeEvents(doc, nodeId, copyEvents);
    await onJsonCommit(next);
    return;
  }

  const paramType = senderParamType(mode);

  if (action === 'bindName' && opts.methodName) {
    const targetMethod = opts.methodName.trim();
    if (!targetMethod) return;
    // Verify method exists on struct with compatible signature (or create if missing? Only bind existing here)
    const sources = readPackageSourcesSync(paths.dir);
    const allOnStruct = sources.flatMap((s) => findGoMethods(s.text).filter((m) => m.receiverType === doc.go.structName && m.name === targetMethod));
    if (allOnStruct.length === 0) {
      void vscode.window.showWarningMessage(`在 *${doc.go.structName} 上未找到方法 ${targetMethod}（可在值框双击生成）`);
      return;
    }
    const next = cloneWithNodeEvents(doc, nodeId, { ...node.events, [eventId]: targetMethod });
    await onJsonCommit(next);
    await openMethodAtOffset(paths.logicGoUri, targetMethod, doc.go.structName);
    return;
  }

  // action === 'activate' (double-click or ... button)
  const currentBound = node.events[eventId];
  if (currentBound) {
    const sources = readPackageSourcesSync(paths.dir);
    const matches: { uri: vscode.Uri; text: string; start: number; paramTypes: string[]; paramRange: { start: number; end: number }; receiverName: string }[] = [];
    for (const s of sources) {
      for (const m of findGoMethods(s.text)) {
        if (m.receiverType === doc.go.structName && m.name === currentBound) {
          matches.push({ uri: s.uri, text: s.text, start: m.bodyStart, paramTypes: m.paramTypes, paramRange: m.paramRange, receiverName: m.receiverName });
        }
      }
    }
    if (matches.length === 0) {
      const choice = await vscode.window.showInformationMessage(
        `事件方法 ${currentBound} 在 ${doc.go.structName} 上不存在`,
        '重新生成方法桩', '解除事件绑定'
      );
      if (choice === '解除事件绑定') {
        await triggerEventAction({ ...opts, action: 'clear' });
        return;
      }
      // fall through to append fresh stub with currentBound name
    } else {
      const target = matches[0];
      const expected = paramType;
      const expTypes = ev.handlerParams ? ev.handlerParams.types : [expected];
      const expSig = ev.handlerParams ? ev.handlerParams.sig : `sender ${expected}`;
      const sigOk = target.paramTypes.length === expTypes.length && target.paramTypes.every((t, i) => t === expTypes[i]);
      if (!sigOk) {
        const pick = await vscode.window.showWarningMessage(
          `方法 ${currentBound} 的参数签名为 (${target.paramTypes.join(', ')})，与事件期望的 (${expSig}) 不一致`,
          '仅修改该方法签名行', '仍然打开'
        );
        if (pick === '仅修改该方法签名行') {
          const tdoc = await vscode.workspace.openTextDocument(target.uri);
          const we = new vscode.WorkspaceEdit();
          const startPos = tdoc.positionAt(target.paramRange.start);
          const endPos = tdoc.positionAt(target.paramRange.end);
          we.replace(target.uri, new vscode.Range(startPos, endPos), expSig);
          await vscode.workspace.applyEdit(we);
          await tdoc.save();
          await openAtPosition(target.uri, tdoc.positionAt(target.paramRange.start));
          return;
        }
      }
      await openMethodAtOffset(target.uri, currentBound, doc.go.structName);
      return;
    }
  }

  // Generate a brand-new handler method name that doesn't collide on struct
  const baseName = currentBound || `${node.name}${ev.defaultSuffix}`;
  const methodName = pickUniqueMethodName(paths.dir, doc.go.structName, baseName);
  await createStubAndBind(opts, methodName, paramType, paths.logicGoUri, paths.logicGoPath, node, ev);
}

async function createStubAndBind(
  opts: { doc: FormDocument; nodeId: string; eventId: string; onJsonCommit: (d: FormDocument) => Promise<boolean> },
  methodName: string,
  paramType: string,
  logicUri: vscode.Uri,
  logicPath: string,
  targetNode?: import('../core/types').NodeSpec,
  evSpec?: EventSpec
): Promise<void> {
  const { doc, nodeId, eventId, onJsonCommit } = opts;
  let logicDoc: vscode.TextDocument;
  if (fs.existsSync(logicPath)) {
    logicDoc = await vscode.workspace.openTextDocument(logicUri);
  } else {
    const pkg = doc.go.package || 'main';
    await vscode.workspace.fs.writeFile(logicUri, Buffer.from(`package ${pkg}\n`, 'utf8'));
    logicDoc = await vscode.workspace.openTextDocument(logicUri);
  }
  const src = logicDoc.getText();
  const plan = planEventStub(src, doc.go.structName, methodName, paramType, targetNode ? controlStubBodyPrefix(targetNode) : '', evSpec?.handlerParams);

  const nextJson = cloneWithNodeEvents(doc, nodeId, { ...findNodeLocationInDoc(doc, nodeId)!.node.events, [eventId]: methodName });

  if (plan.kind === 'append') {
    const we = new vscode.WorkspaceEdit();
    we.insert(logicUri, logicDoc.positionAt(src.length), plan.text);
    // Apply logic insert first through a combined edit handled by caller JSON helper is complex across docs;
    // apply WorkspaceEdit containing logic insert, then commit JSON separately (user undo still clean per file).
    await vscode.workspace.applyEdit(we);
    await logicDoc.save();
    await onJsonCommit(nextJson);
    await openAtOffsetInsideMethod(logicUri, doc.go.structName, methodName);
    return;
  }
  if (plan.kind === 'exists') {
    await onJsonCommit(nextJson);
    await openMethodAtOffset(logicUri, methodName, doc.go.structName);
    return;
  }
  // mismatch on method we wanted to create (different signature with same name found on struct): pick another name or offer replace
  const pick = await vscode.window.showWarningMessage(
    `方法 ${methodName} 已存在但签名不同 (${plan.method.paramTypes.join(', ')})`,
    '仅修改其签名并绑定', '自动换一个方法名'
  );
  if (pick === '仅修改其签名并绑定') {
    const we = new vscode.WorkspaceEdit();
    we.replace(logicUri, new vscode.Range(logicDoc.positionAt(plan.method.paramRange.start), logicDoc.positionAt(plan.method.paramRange.end)), `sender ${paramType}`);
    await vscode.workspace.applyEdit(we);
    await logicDoc.save();
    await onJsonCommit(nextJson);
    await openMethodAtOffset(logicUri, methodName, doc.go.structName);
  } else {
    const altName = pickUniqueMethodName(pathsDirOf(logicUri), doc.go.structName, `${methodName}2`);
    await createStubAndBind(opts, altName, paramType, logicUri, logicPath, targetNode);
  }
}

function pathsDirOf(u: vscode.Uri): string { return path.dirname(u.fsPath); }

function cloneWithNodeEvents(doc: FormDocument, nodeId: string, events: Record<string, string>): FormDocument {
  const copy: FormDocument = JSON.parse(JSON.stringify(doc));
  const visit = (n: typeof copy.root): boolean => {
    if (n.id === nodeId) { n.events = events; return true; }
    for (const s of n.slots ?? []) for (const c of s.children) if (visit(c)) return true;
    return false;
  };
  if (!visit(copy.root)) {
    for (const nv of copy.nonVisual) if (visit(nv)) break;
  }
  return copy;
}

function pickUniqueMethodName(dir: string, structName: string, base: string): string {
  const sources = readPackageSourcesSync(dir);
  const names = new Set<string>();
  for (const s of sources) {
    for (const m of findGoMethods(s.text)) if (m.receiverType === structName) names.add(m.name);
  }
  if (!names.has(base)) return base;
  for (let i = 2; i < 10000; i++) {
    const cand = `${base}${i}`;
    if (!names.has(cand)) return cand;
  }
  return `${base}_${Date.now()}`;
}

async function openAtPosition(uri: vscode.Uri, pos: vscode.Position): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.Beside,
    preview: false,
    selection: new vscode.Range(pos, pos)
  });
}

async function openMethodAtOffset(uri: vscode.Uri, methodName: string, structName: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const text = doc.getText();
  const m = findMethodOnStruct(text, structName, methodName);
  const offset = m ? m.bodyStart : 0;
  await openAtPosition(uri, doc.positionAt(offset));
}

async function openAtOffsetInsideMethod(uri: vscode.Uri, structName: string, methodName: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const text = doc.getText();
  const m = findMethodOnStruct(text, structName, methodName);
  const lastTab = m ? text.lastIndexOf('\n\t', m.bodyEnd) : -1;
  const offset = m ? (lastTab >= m.bodyStart ? lastTab + 2 : m.bodyStart + 1) : 0;
  await openAtPosition(uri, doc.positionAt(offset));
}
