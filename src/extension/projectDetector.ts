import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';

export interface FormFilePaths {
  fileBase: string;
  dir: string;
  formJsonPath: string;
  formJsonUri: vscode.Uri;
  formGoPath: string;
  formGoUri: vscode.Uri;
  logicGoPath: string;
  logicGoUri: vscode.Uri;
}

export function pathsForFormJson(formJsonPath: string): FormFilePaths {
  const abs = path.resolve(formJsonPath);
  const dir = path.dirname(abs);
  const filename = path.basename(abs);
  const fileBase = filename.endsWith('.form.json') ? filename.slice(0, -'.form.json'.length) : filename;
  const formGoPath = path.join(dir, `${fileBase}_form.go`);
  const logicGoPath = path.join(dir, `${fileBase}.go`);
  return {
    fileBase, dir, formJsonPath: abs, formJsonUri: vscode.Uri.file(abs),
    formGoPath, formGoUri: vscode.Uri.file(formGoPath),
    logicGoPath, logicGoUri: vscode.Uri.file(logicGoPath)
  };
}

export function pathsFromUri(uri: vscode.Uri): FormFilePaths | null {
  const p = uri.fsPath;
  const base = path.basename(p);
  if (base.endsWith('.form.json')) return pathsForFormJson(p);
  if (base.endsWith('_form.go')) {
    const fileBase = base.slice(0, -'_form.go'.length);
    return pathsForFormJson(path.join(path.dirname(p), `${fileBase}.form.json`));
  }
  return null;
}

export function detectPackageName(dir: string, fallback = 'main'): string {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')).sort();
    for (const f of files) {
      const txt = fs.readFileSync(path.join(dir, f), 'utf8');
      const m = /^package\s+([A-Za-z_][A-Za-z0-9_]*)/m.exec(txt);
      if (m) return m[1];
    }
  } catch { /* ignore */ }
  return fallback;
}

let cachedGofmt: string | undefined;

export function resolveGoTools(): { goBin: string; gofmtBin: string } {
  const cfg = vscode.workspace.getConfiguration('vivav');
  const goCfg = cfg.get<string>('go.path', '').trim();
  const gofmtCfg = cfg.get<string>('gofmt.path', '').trim();
  let goBin = goCfg || 'go';
  let gofmtBin = gofmtCfg;

  if (!gofmtBin) {
    const goExtCfg = vscode.workspace.getConfiguration('go').get<string>('goroot', '');
    if (goExtCfg) {
      const cand = path.join(goExtCfg, 'bin', process.platform === 'win32' ? 'gofmt.exe' : 'gofmt');
      if (fs.existsSync(cand)) {
        gofmtBin = cand;
        if (!goCfg) goBin = path.join(goExtCfg, 'bin', process.platform === 'win32' ? 'go.exe' : 'go');
      }
    }
  }
  if (!gofmtBin) {
    if (cachedGofmt && fs.existsSync(cachedGofmt)) {
      gofmtBin = cachedGofmt;
    } else {
      try {
        const goroot = execFileSync(goBin, ['env', 'GOROOT'], { encoding: 'utf8' }).trim();
        const cand = path.join(goroot, 'bin', process.platform === 'win32' ? 'gofmt.exe' : 'gofmt');
        if (fs.existsSync(cand)) {
          cachedGofmt = cand;
          gofmtBin = cand;
        } else {
          gofmtBin = 'gofmt';
        }
      } catch {
        gofmtBin = 'gofmt';
      }
    }
  }
  return { goBin, gofmtBin };
}

export function readPackageSourcesSync(dir: string, structSkipDir?: string): { fileName: string; uri: vscode.Uri; text: string }[] {
  const map = new Map<string, { fileName: string; uri: vscode.Uri; text: string }>();
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.go') || f.endsWith('_test.go')) continue;
      const p = path.join(dir, f);
      map.set(p, { fileName: f, uri: vscode.Uri.file(p), text: fs.readFileSync(p, 'utf8') });
    }
  } catch { /* ignore */ }
  for (const doc of vscode.workspace.textDocuments) {
    const fsPath = doc.uri.fsPath;
    if (path.dirname(fsPath) === dir && fsPath.endsWith('.go') && !fsPath.endsWith('_test.go')) {
      map.set(fsPath, { fileName: path.basename(fsPath), uri: doc.uri, text: doc.getText() });
    }
  }
  return [...map.values()].sort((a, b) => a.fileName.localeCompare(b.fileName));
}
