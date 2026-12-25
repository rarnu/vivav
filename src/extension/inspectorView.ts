import * as vscode from 'vscode';
import type { SessionCoordinator } from './sessionCoordinator';

export class InspectorViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'vivav.inspector';

  constructor(private coordinator: SessionCoordinator) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.coordinator.registerInspectorView(webviewView.webview);
  }
}
