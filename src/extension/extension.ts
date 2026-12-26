import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { SessionCoordinator } from './sessionCoordinator';
import { FormDesignerProvider, VIEW_TYPE } from './designerProvider';
import { PaletteViewProvider } from './paletteView';
import { InspectorViewProvider } from './inspectorView';
import { StructureTreeProvider } from './structureView';
import { detectPackageName, pathsForFormJson, pathsFromUri, resolveGoTools } from './projectDetector';
import { createDefaultDocument } from '../core/registry/factory';
import { applyMetaFile } from '../core/registry';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatGoSource, generateFormGo } from '../core/codegen/generate';
import { parseFormDocumentJson, serializeFormDocument } from '../core/schema';
import { pascalCase } from '../core/utils';
import type { FormDocument } from '../core/types';

let coordinator: SessionCoordinator | undefined;
const execFileAsync = promisify(execFile);

function metaStorageFile(context: vscode.ExtensionContext): string {
  return path.join(context.globalStorageUri.fsPath, 'viva-meta.json');
}

function loadSavedMetaIfAny(context: vscode.ExtensionContext): void {
  try {
    const file = metaStorageFile(context);
    if (fs.existsSync(file)) {
      const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
      applyMetaFile(meta);
    }
  } catch (err) {
    console.warn('vivav: failed to load cached viva-meta.json:', err);
  }
}

async function syncVivaMetadata(context: vscode.ExtensionContext, coord: SessionCoordinator): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('vivav');
  let vivaPath = cfg.get<string>('viva.sourcePath', '').trim() || process.env.VIVA_LOCAL_PATH || '';
  if (!vivaPath) {
    const input = await vscode.window.showInputBox({
      prompt: '请输入本地 Viva 源码仓库路径（包含 internal/componentdemo 与 ui 目录）',
      value: '/Users/rarnu/Code/github/viva',
      ignoreFocusOut: true
    });
    if (!input) return;
    vivaPath = input.trim();
  }
  const extractorDir = path.join(context.extensionPath, 'tools', 'extract-meta');
  if (!fs.existsSync(path.join(extractorDir, 'go.mod'))) {
    void vscode.window.showErrorMessage(`未找到元数据提取器源码目录：${extractorDir}`);
    return;
  }
  const outFile = metaStorageFile(context);
  await fs.promises.mkdir(path.dirname(outFile), { recursive: true });
  const goBin = cfg.get<string>('go.path', '').trim() || 'go';
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Vivav: 正在解析 Viva 源码并提取控件元数据…' }, async () => {
      const { stderr } = await execFileAsync(goBin, ['run', '.', '-viva', vivaPath, '-out', outFile], {
        cwd: extractorDir, timeout: 180000, maxBuffer: 16 * 1024 * 1024
      });
      if (stderr && stderr.trim()) coord.output.appendLine(`[extract-meta] ${stderr.trim()}`);
    });
    const meta = JSON.parse(await fs.promises.readFile(outFile, 'utf8'));
    const nativeMetaCount = applyMetaFile(meta);
    await cfg.update('viva.sourcePath', vivaPath, vscode.ConfigurationTarget.Global);
    coord.refreshMetaConsumers();
    void vscode.window.showInformationMessage(`Vivav 元数据已同步（Viva commit ${meta.vivaCommit}）：当前自动元数据控件 ${nativeMetaCount} 个，组件面板与属性/事件规则已更新。`);
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    void vscode.window.showErrorMessage(`Viva 元数据提取失败：${(e.stderr || e.message || String(err)).slice(0, 500)}`);
  }
}

export function activate(context: vscode.ExtensionContext): { coordinator: SessionCoordinator } {
  loadSavedMetaIfAny(context);
  coordinator = new SessionCoordinator(context.extensionUri);
  const coord = coordinator;

  FormDesignerProvider.register(context, coord);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(PaletteViewProvider.viewType, new PaletteViewProvider(coord, context.extensionUri), {
      webviewOptions: { retainContextWhenHidden: true }
    }),
    vscode.window.registerWebviewViewProvider(InspectorViewProvider.viewType, new InspectorViewProvider(coord), {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  const structureProvider = new StructureTreeProvider(coord);
  context.subscriptions.push(
    vscode.window.createTreeView('vivav.structure', { treeDataProvider: structureProvider, showCollapseAll: true })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('vivav.newForm', (uri?: vscode.Uri) => createNewFormWizard(coord, uri)),
    vscode.commands.registerCommand('vivav.openDesigner', (uri?: vscode.Uri) => openDesignerCommand(coord, uri)),
    vscode.commands.registerCommand('vivav.regenerate', async (uri?: vscode.Uri) => {
      const st = uri ? coord.getEntry(uri.toString()) : coord.getActiveEntry();
      if (st?.doc) {
        const code = generateCleanCode(st.doc);
        if (code) {
          const p = pathsForFormJson(st.uri.fsPath);
          await vscode.workspace.fs.writeFile(p.formGoUri, Buffer.from(code, 'utf8'));
          void vscode.window.showInformationMessage(`已重新生成 ${path.basename(p.formGoPath)}`);
        }
      } else {
        await coord.forceRegenerateAllOpen();
      }
    }),
    vscode.commands.registerCommand('vivav.openGoFile', async (uri?: vscode.Uri) => openPairedGo(uri, coord, 'logic')),
    vscode.commands.registerCommand('vivav.openFormGoFile', async (uri?: vscode.Uri) => openPairedGo(uri, coord, 'form')),
    vscode.commands.registerCommand('vivav.runVivaDev', () => {
      const st = coord.getActiveEntry();
      if (st) coord.runVivaDev(st);
      else void vscode.window.showInformationMessage('请先打开一个 .form.json 设计文件');
    }),
    vscode.commands.registerCommand('vivav.cleanPreviewCache', async () => {
      await coord.cleanPreviewCacheDirs();
      void vscode.window.showInformationMessage('Vivav 预览缓存已清理（已打开的表单预览会在下次修改时重建）');
    }),
    vscode.commands.registerCommand('vivav.structureSelect', (nodeId: string) => {
      coord.selectNodes([nodeId]);
    }),
    vscode.commands.registerCommand('vivav.syncVivaMeta', () => syncVivaMetadata(context, coord))
  );

  // Auto-rebuild xxx_form.go when user deletes it
  const watcher = vscode.workspace.createFileSystemWatcher('**/*_form.go');
  watcher.onDidDelete(async (uri) => {
    if (uri.fsPath.includes(`${path.sep}.vivav${path.sep}`) || uri.fsPath.includes('/.vivav/')) return;
    const autoSync = vscode.workspace.getConfiguration('vivav').get<boolean>('codegen.autoSync', true);
    if (!autoSync) return;
    const paths = pathsFromUri(uri);
    if (!paths || !fs.existsSync(paths.formJsonPath)) return;
    try {
      const text = fs.readFileSync(paths.formJsonPath, 'utf8');
      const parsed = parseFormDocumentJson(text);
      if (!parsed.doc) return;
      const code = generateCleanCode(parsed.doc);
      if (code && !fs.existsSync(paths.formGoPath)) {
        await vscode.workspace.fs.writeFile(paths.formGoUri, Buffer.from(code, 'utf8'));
        void vscode.window.showInformationMessage(`vivav: 已根据 ${path.basename(paths.formJsonPath)} 重建 ${path.basename(paths.formGoPath)}`);
      }
    } catch (err) {
      coord.output.appendLine(`自动重建失败: ${(err as Error).message}`);
    }
  });
  context.subscriptions.push(watcher, { dispose: () => coord.dispose() });
  return { coordinator: coord };
}

export function deactivate(): void {
  coordinator?.dispose();
  coordinator = undefined;
}

function generateCleanCode(doc: FormDocument): string | null {
  const { gofmtBin } = resolveGoTools();
  const senderMode = vscode.workspace.getConfiguration('vivav').get<string>('events.senderMode', 'snapshot') === 'box' ? 'box' : 'snapshot';
  const gen = generateFormGo(doc, { senderMode });
  if (gen.errors.length) {
    void vscode.window.showErrorMessage('Vivav 代码生成校验失败: ' + gen.errors.join('; '));
    return null;
  }
  const f = formatGoSource(gen.rawCode, gofmtBin);
  if (f.error) {
    void vscode.window.showErrorMessage('Vivav 生成代码 gofmt 失败: ' + f.error);
    return null;
  }
  return f.code;
}

async function createNewFormWizard(coord: SessionCoordinator, uri?: vscode.Uri): Promise<void> {
  void coord;
  const folders = vscode.workspace.workspaceFolders || [];
  let dir = '';
  if (uri) {
    let isDir = false;
    try { const st = await vscode.workspace.fs.stat(uri); isDir = (st.type & vscode.FileType.Directory) !== 0; } catch { isDir = false; }
    dir = isDir ? uri.fsPath : path.dirname(uri.fsPath);
  }
  if (!dir) {
    const items: vscode.QuickPickItem[] = [];
    if (folders[0]) items.push({ label: `$(folder) 工作区根目录 (${folders[0].name})`, description: folders[0].uri.fsPath, detail: '__root__' });
    items.push({ label: '$(folder-opened) 选择其它文件夹...', detail: '__pick__' });
    const pick = await vscode.window.showQuickPick(items, { prompt: '选择新表单的存放目录' });
    if (!pick) return;
    if (pick.detail === '__pick__') {
      const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, defaultUri: folders[0].uri });
      if (!chosen?.[0]) return;
      dir = chosen[0].fsPath;
    } else {
      dir = folders[0]!.uri.fsPath;
    }
  }

  const defaultBase = uniqueBaseName(dir, 'form');
  const baseInput = await vscode.window.showInputBox({
    prompt: '文件名基名（将生成 xxx.form.json、xxx_form.go、xxx.go）',
    value: defaultBase,
    validateInput: (v) => /^[a-z][a-z0-9_]*$/.test(v) ? undefined : '请输入小写字母开头的蛇形命名（如 user_login）'
  });
  if (!baseInput) return;
  const fileBase = baseInput.trim();

  const formJsonPath = path.join(dir, `${fileBase}.form.json`);
  if (fs.existsSync(formJsonPath)) {
    void vscode.window.showErrorMessage(`${fileBase}.form.json 已存在`);
    return;
  }

  const defaultStruct = `${pascalCase(fileBase)}Form`;
  const structInput = await vscode.window.showInputBox({
    prompt: '窗体结构体名称（导出 Go 类型）',
    value: defaultStruct,
    validateInput: (v) => /^[A-Z][A-Za-z0-9_]*$/.test(v) ? undefined : '请输入以大写字母开头的合法 Go 类型名'
  });
  if (!structInput) return;
  const structName = structInput.trim();

  const titleInput = await vscode.window.showInputBox({ prompt: '窗口初始标题', value: structName.replace(/Form$/, '') });
  if (titleInput === undefined) return;

  const pkgName = detectPackageName(dir, 'main');
  const businessModel = `${structName.replace(/Form$/, '')}Model`;
  const doc = createDefaultDocument({
    structName, fileBase, packageName: pkgName, businessModel, title: titleInput || structName
  });
  await writeNewFormFiles(dir, doc, true);
  const formUri = vscode.Uri.file(formJsonPath);
  await vscode.commands.executeCommand('vscode.openWith', formUri, VIEW_TYPE, { viewColumn: vscode.ViewColumn.One });
}

async function writeNewFormFiles(dir: string, doc: FormDocument, createLogicIfMissing: boolean): Promise<void> {
  const paths = pathsForFormJson(path.join(dir, `${doc.go.fileBase}.form.json`));
  fs.mkdirSync(dir, { recursive: true });
  await vscode.workspace.fs.writeFile(paths.formJsonUri, Buffer.from(serializeFormDocument(doc), 'utf8'));
  const code = generateCleanCode(doc);
  if (code) await vscode.workspace.fs.writeFile(paths.formGoUri, Buffer.from(code, 'utf8'));
  if (createLogicIfMissing && !fs.existsSync(paths.logicGoPath)) {
    const modelDecl = doc.go.businessModel ? `\ntype ${doc.go.businessModel} struct{}\n` : '';
    await vscode.workspace.fs.writeFile(paths.logicGoUri, Buffer.from(`package ${doc.go.package}\n${modelDecl}`, 'utf8'));
  }
}

function uniqueBaseName(dir: string, base: string): string {
  if (!fs.existsSync(path.join(dir, `${base}.form.json`))) return base;
  for (let i = 1; i < 1000; i++) {
    if (!fs.existsSync(path.join(dir, `${base}${i}.form.json`))) return `${base}${i}`;
  }
  return `${base}_${Date.now()}`;
}

async function openDesignerCommand(coord: SessionCoordinator, uri?: vscode.Uri): Promise<void> {
  let targetUri: vscode.Uri | undefined = uri;
  if (targetUri && path.basename(targetUri.fsPath) === '...') targetUri = undefined;
  if (!targetUri) {
    const active = vscode.window.activeTextEditor?.document.uri;
    if (active) targetUri = active;
  }
  let paths = targetUri ? pathsFromUri(targetUri) : null;
  if (!paths) {
    const active = coord.getActiveEntry();
    if (active) {
      await vscode.commands.executeCommand('vscode.openWith', active.uri, VIEW_TYPE);
      return;
    }
    void vscode.window.showInformationMessage('请选择一个 .form.json 或 xxx_form.go 文件');
    return;
  }
  if (!fs.existsSync(paths.formJsonPath)) {
    const create = await vscode.window.showInformationMessage(`未找到 ${path.basename(paths.formJsonPath)}，是否创建默认设计文件？`, '创建');
    if (create !== '创建') return;
    const pkgName = detectPackageName(paths.dir, 'main');
    const structName = `${pascalCase(paths.fileBase)}Form`;
    const doc = createDefaultDocument({ structName, fileBase: paths.fileBase, packageName: pkgName, businessModel: '' });
    await writeNewFormFiles(paths.dir, doc, false);
  }
  await vscode.commands.executeCommand('vscode.openWith', paths.formJsonUri, VIEW_TYPE, { viewColumn: vscode.ViewColumn.One });
}

async function openPairedGo(uri: vscode.Uri | undefined, coord: SessionCoordinator, kind: 'logic' | 'form'): Promise<void> {
  let paths = uri ? pathsFromUri(uri) : null;
  if (!paths) {
    const active = coord.getActiveEntry();
    if (active) paths = pathsForFormJson(active.uri.fsPath);
  }
  if (!paths) return;
  const target = kind === 'logic' ? paths.logicGoUri : paths.formGoUri;
  try {
    const doc = await vscode.workspace.openTextDocument(target);
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
  } catch {
    void vscode.window.showInformationMessage('文件不存在: ' + path.basename(target.fsPath));
  }
}

