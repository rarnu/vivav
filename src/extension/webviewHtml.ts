import * as vscode from 'vscode';
import * as path from 'node:path';

export function buildWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  entryName: 'designer' | 'palette' | 'inspector',
  title: string
): string {
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'dist', 'webview', entryName, 'main.js')
  );
  let cssUri: vscode.Uri | undefined;
  const cssPath = path.join(extensionUri.fsPath, 'dist', 'webview', entryName, 'main.css');
  try {
    if (require('node:fs').existsSync(cssPath)) {
      cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', entryName, 'main.css'));
    }
  } catch { /* optional css */ }

  const nonce = makeNonce();
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `font-src ${webview.cspSource}`
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  ${cssUri ? `<link rel="stylesheet" href="${cssUri.toString()}" />` : ''}
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
}

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}
