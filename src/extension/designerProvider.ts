import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SessionCoordinator } from './sessionCoordinator';

export const VIEW_TYPE = 'vivav.formDesigner';

export class FormDesignerProvider implements vscode.CustomTextEditorProvider {
  static register(context: vscode.ExtensionContext, coordinator: SessionCoordinator): vscode.Disposable {
    const provider = new FormDesignerProvider(coordinator);
    return vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false
    });
  }

  constructor(private coordinator: SessionCoordinator) {}

  resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): void {
    const base = path.basename(document.uri.fsPath).replace(/\.form\.json$/, '');
    webviewPanel.title = `${base} · 设计`;
    const disposeRegistration = this.coordinator.registerDesigner(document.uri, webviewPanel.webview);
    const stateSub = webviewPanel.onDidChangeViewState(() => {
      if (webviewPanel.active) this.coordinator.setActiveSession(document.uri.toString());
    });
    webviewPanel.onDidDispose(() => {
      disposeRegistration();
      stateSub.dispose();
    });
  }
}
