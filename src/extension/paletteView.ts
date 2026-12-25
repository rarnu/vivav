import * as vscode from 'vscode';
import type { SessionCoordinator } from './sessionCoordinator';

export class PaletteViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'vivav.toolPalette';

  constructor(private coordinator: SessionCoordinator, private extensionUri: vscode.Uri) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    void this.extensionUri;
    this.coordinator.registerPaletteView(webviewView.webview);
  }
}
