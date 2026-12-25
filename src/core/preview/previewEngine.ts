import * as fs from 'node:fs';
import * as path from 'node:path';
import * as net from 'node:net';
import * as crypto from 'node:crypto';
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { FormDocument, SenderMode } from '../types';
import { formatGoSource, generateFormGo } from '../codegen/generate';
import { tokenizeGo } from '../goSource/analyzeGo';
import { buildOverlayPackageFile } from './bridgeTemplate';
import type { GeometryMaps, Rect } from '../model/geometry';

export interface PreviewFrame {
  pngBase64: string;
  width: number;
  height: number;
  nodeBounds: Record<string, Rect>;
  slotSurfaces: Record<string, Rect>;
  texts: string[];
  layoutProblems?: { kind: string; text: string; x: number; y: number; w: number; h: number }[];
}

export interface PreviewEngineOptions {
  goBin?: string;
  gofmtBin?: string;
  scale?: number;
  senderMode?: SenderMode;
  debounceMs?: number;
  onFrame?: (formKey: string, frame: PreviewFrame) => void;
  onStatus?: (formKey: string, status: 'idle' | 'building' | 'ready' | 'error', message?: string) => void;
  onLog?: (formKey: string, line: string) => void;
  onDiagnostics?: (formKey: string, errors: { file: string; line: number; col: number; message: string }[]) => void;
}

export interface PreviewSessionHandle {
  readonly key: string;
  readonly formDir: string;
  readonly moduleDir: string;
  readonly formUri: string;
}

interface ActiveWorker {
  process: ChildProcessWithoutNullStreams;
  socket: net.Socket;
  nextId: number;
  pending: Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
  buffer: Buffer;
  alive: boolean;
  geometry: GeometryMaps;
  lastFrame?: PreviewFrame;
}

export class PreviewEngine {
  private options: Required<Omit<PreviewEngineOptions, 'onFrame' | 'onStatus' | 'onLog' | 'onDiagnostics'>> & PreviewEngineOptions;
  private sessions = new Map<string, {
    formKey: string;
    doc: FormDocument;
    openOverlayIds?: Set<string>;
    active?: ActiveWorker;
    building?: boolean;
    pendingDoc?: FormDocument;
    pendingOpenIds?: string[];
    debounceTimer?: NodeJS.Timeout;
    disposed: boolean;
    buildSeq: number;
    cacheDir?: string;
  }>();
  private disposed = false;
  private allChildren = new Set<ChildProcessWithoutNullStreams>();

  constructor(options: PreviewEngineOptions = {}) {
    this.options = {
      goBin: options.goBin || 'go',
      gofmtBin: options.gofmtBin || 'gofmt',
      scale: options.scale || 1,
      senderMode: options.senderMode || 'snapshot',
      debounceMs: options.debounceMs ?? 180,
      ...options
    };
  }

  setSenderMode(mode: SenderMode): void {
    this.options.senderMode = mode;
  }

  getLastFrame(formKey: string): PreviewFrame | undefined {
    return this.sessions.get(formKey)?.active?.lastFrame;
  }

  getGeometry(formKey: string): GeometryMaps | undefined {
    const g = this.sessions.get(formKey)?.active?.geometry;
    return g ? { nodeBounds: { ...g.nodeBounds }, slotSurfaces: { ...g.slotSurfaces } } : undefined;
  }

  scheduleUpdate(formUri: string, doc: FormDocument, openOverlayIds?: string[]): void {
    if (this.disposed) return;
    const formKey = docUriToKey(formUri);
    let st = this.sessions.get(formKey);
    if (!st) {
      st = { formKey, doc, openOverlayIds: openOverlayIds === undefined ? undefined : new Set(openOverlayIds), disposed: false, buildSeq: 0 };
      this.sessions.set(formKey, st);
    }
    st.doc = doc;
    st.openOverlayIds = openOverlayIds === undefined ? undefined : new Set(openOverlayIds);
    if (st.debounceTimer) clearTimeout(st.debounceTimer);
    st.debounceTimer = setTimeout(() => {
      st.debounceTimer = undefined;
      void this.pump(st!);
    }, this.options.debounceMs);
  }

  updateNow(formUri: string, doc: FormDocument, openOverlayIds?: string[]): Promise<void> {
    const formKey = docUriToKey(formUri);
    let st = this.sessions.get(formKey);
    if (!st) {
      st = { formKey, doc, openOverlayIds: openOverlayIds === undefined ? undefined : new Set(openOverlayIds), disposed: false, buildSeq: 0 };
      this.sessions.set(formKey, st);
    } else {
      st.doc = doc;
      st.openOverlayIds = openOverlayIds === undefined ? undefined : new Set(openOverlayIds);
    }
    if (st.debounceTimer) { clearTimeout(st.debounceTimer); st.debounceTimer = undefined; }
    return this.pump(st, true);
  }

  private async pump(st: NonNullable<ReturnType<PreviewEngine['getStateInternal']>>, waitForIdle = false): Promise<void> {
    if (this.disposed || st.disposed) return;
    if (st.building) {
      st.pendingDoc = st.doc;
      st.pendingOpenIds = st.openOverlayIds ? [...st.openOverlayIds] : undefined;
      if (!waitForIdle) return;
      return new Promise<void>((resolve) => {
        const check = () => {
          if (!st.building) resolve(); else setTimeout(check, 60);
        };
        check();
      });
    }
    st.building = true;
    st.pendingDoc = st.doc;
    st.pendingOpenIds = st.openOverlayIds ? [...st.openOverlayIds] : undefined;
    try {
      while (st.pendingDoc && !st.disposed && !this.disposed) {
        const nextDoc = st.pendingDoc;
        const openIds = st.pendingOpenIds ?? (st.openOverlayIds ? [...st.openOverlayIds] : undefined);
        st.pendingDoc = undefined;
        st.pendingOpenIds = undefined;
        const seq = ++st.buildSeq;
        this.options.onStatus?.(st.formKey, 'building');
        try {
          await this.buildAndSwap(st, nextDoc, openIds, seq);
          if (seq === st.buildSeq) this.options.onStatus?.(st.formKey, 'ready');
        } catch (err) {
          const message = (err as Error).message || String(err);
          this.options.onLog?.(st.formKey, message);
          this.options.onStatus?.(st.formKey, 'error', message);
          this.options.onDiagnostics?.(st.formKey, parseGoBuildErrors(message));
        }
      }
    } finally {
      st.building = false;
    }
  }

  private getStateInternal() { return null as unknown as { formKey: string; doc: FormDocument; openOverlayIds?: Set<string>; active?: ActiveWorker; building?: boolean; pendingDoc?: FormDocument; pendingOpenIds?: string[]; disposed: boolean; buildSeq: number; cacheDir?: string } | undefined; }

  private async buildAndSwap(st: NonNullable<ReturnType<PreviewEngine['getStateInternal']>>, doc: FormDocument, openOverlayIds: string[] | undefined, seq: number): Promise<void> {
    const formDir = fs.realpathSync(findFormDirForDoc(st, doc));
    const moduleInfo = findModuleRoot(formDir, this.options.goBin);
    const moduleDir = fs.realpathSync(moduleInfo.moduleDir);
    const relDir = normalizeSlashes(path.relative(moduleDir, formDir));
    const hash = crypto.createHash('sha1').update(st.formKey).digest('hex').slice(0, 12);
    const cacheDir = path.join(moduleDir, '.vivav', `preview-${hash}`);
    ensureSelfIgnoredDir(path.join(moduleDir, '.vivav'));
    fs.mkdirSync(cacheDir, { recursive: true });
    st.cacheDir = cacheDir;

    // Compute list of ids of formOverlay nodes to show open in design preview

    const overlayNodes = collectFormOverlays(doc);
    const effectiveOpenIds = openOverlayIds !== undefined ? openOverlayIds : overlayNodes.map((n) => n.id);

    const gen = generateFormGo(doc, {
      senderMode: this.options.senderMode,
      previewInstrumentation: true,
      openOverlayIds: effectiveOpenIds
    });
    if (gen.errors.length) throw new Error('代码生成校验失败:\n' + gen.errors.join('\n'));
    const formatted = formatGoSource(gen.rawCode, this.options.gofmtBin);
    if (formatted.error) throw new Error('生成代码 gofmt 失败:\n' + formatted.error);
    const genDir = path.join(cacheDir, 'gen');
    fs.mkdirSync(genDir, { recursive: true });
    const hash12 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

    const formBackingName = `form_form_${hash12(formatted.code)}.go`;
    writeIfChanged(path.join(genDir, formBackingName), formatted.code);

    const overlayReplace: Record<string, string> = {};
    const virtualFormGo = path.join(formDir, `${doc.go.fileBase}_form.go`);
    overlayReplace[virtualFormGo] = fs.realpathSync(path.join(genDir, formBackingName));

    const isMainPkg = doc.go.package === 'main';
    const bridgeSrc = buildOverlayPackageFile({
      pkgName: doc.go.package, structName: doc.go.structName, isMainPkg, includeMain: isMainPkg
    });
    const bridgeBacking = path.join(genDir, `zz_vivav_preview_overlay_${hash12(bridgeSrc)}.go`);
    writeIfChanged(bridgeBacking, bridgeSrc);
    overlayReplace[path.join(formDir, 'zz_vivav_preview_overlay.go')] = fs.realpathSync(bridgeBacking);

    if (isMainPkg) {
      const files = fs.readdirSync(formDir).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')).sort();
      for (const f of files) {
        if (f === `${doc.go.fileBase}_form.go` || f === 'zz_vivav_preview_overlay.go') continue;
        const abs = path.join(formDir, f);
        const src = fs.readFileSync(abs, 'utf8');
        const renamed = renameMainFunc(src);
        if (renamed !== src) {
          const backing = path.join(genDir, `orig_${f.replace(/\.go$/, '')}_${hash12(renamed)}.go`);
          writeIfChanged(backing, renamed);
          overlayReplace[abs] = fs.realpathSync(backing);
        }
      }
    }

    const overlayJsonText = JSON.stringify({ Replace: overlayReplace }, null, 2);
    const overlayPath = path.join(genDir, `overlay_${hash12(overlayJsonText)}.json`);
    writeIfChanged(overlayPath, overlayJsonText);

    let targetPkg: string;
    if (isMainPkg) {
      targetPkg = relDir ? `./${relDir}` : '.';
    } else {
      const moduleImportPath = moduleInfo.modulePath;
      const pkgImportPath = relDir ? `${moduleImportPath}/${relDir}` : moduleImportPath;
      const runnerDir = path.join(cacheDir, 'runner');
      fs.mkdirSync(runnerDir, { recursive: true });
      const runnerSrc = `package main

import formpkg ${JSON.stringify(pkgImportPath)}

func main() {
	formpkg.RunVivavBridge(formpkg.New${doc.go.structName}())
}
`;
      writeIfChanged(path.join(runnerDir, 'main.go'), runnerSrc);
      const relRunner = normalizeSlashes(path.relative(moduleDir, runnerDir));
      targetPkg = `./${relRunner}`;
    }

    const binDir = path.join(cacheDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const binPath = path.join(binDir, 'preview-stable');
    const newBin = path.join(binDir, `preview-${seq}-${Date.now()}${process.platform === 'win32' ? '.exe' : ''}`);

    await runGoBuild(this.options.goBin, moduleDir, [
      'build', '-tags', 'vivahead', '-overlay', overlayPath, '-mod=readonly', '-o', newBin, targetPkg
    ], 120000, (line) => this.options.onLog?.(st.formKey, line));

    if (st.disposed || this.disposed || seq !== st.buildSeq) {
      // Stale build result: do not disrupt current running preview.
      try { fs.rmSync(newBin, { force: true }); } catch { /* ignore */ }
      return;
    }

    // Start new worker and verify first frame before replacing old one.
    const worker = await this.spawnWorker(newBin, moduleDir, st.formKey);
    let firstFrame: PreviewFrame;
    try {
      const resp = await this.requestWorker(worker, { cmd: 'frame' }, 15000);
      firstFrame = resp.frame as unknown as PreviewFrame;
      if (!resp.ok || !firstFrame) throw new Error(String(resp.error || 'preview returned no frame'));
    } catch (err) {
      this.killWorker(worker);
      throw err;
    }

    const old = st.active;
    st.active = worker;
    worker.lastFrame = firstFrame;
    worker.geometry = { nodeBounds: firstFrame.nodeBounds || {}, slotSurfaces: firstFrame.slotSurfaces || {} };
    if (old) {
      void this.requestWorker(old, { cmd: 'quit' }, 1500).catch(() => undefined).finally(() => this.killWorker(old));
    }
    // Replace stable binary path best-effort for debugging convenience
    try { fs.copyFileSync(newBin, binPath); } catch { /* ignore */ }
    pruneOldBinaries(binDir, newBin);
    setTimeout(() => pruneOldBinaries(binDir, newBin), 3000).unref?.();
    this.options.onFrame?.(st.formKey, firstFrame);
  }

  private async spawnWorker(binPath: string, moduleDir: string, formKey: string): Promise<ActiveWorker> {
    const token = crypto.randomBytes(24).toString('hex');
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (server.address() as net.AddressInfo).port;

    const child = spawn(binPath, [], {
      cwd: moduleDir,
      env: { ...process.env, VIVAV_PREVIEW_PORT: String(port), VIVAV_PREVIEW_TOKEN: token },
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.allChildren.add(child);
    const stderrBuf: string[] = [];
    child.stderr.on('data', (d: Buffer) => {
      const text = d.toString('utf8');
      for (const line of text.split(/\r?\n/)) if (line.trim()) this.options.onLog?.(formKey, line);
      stderrBuf.push(text);
      if (stderrBuf.join('').length > 16000) stderrBuf.shift();
    });
    child.stdout.on('data', (d: Buffer) => {
      const text = d.toString('utf8');
      for (const line of text.split(/\r?\n/)) if (line.trim()) this.options.onLog?.(formKey, line);
    });
    child.on('exit', () => { this.allChildren.delete(child); });

    let socket: net.Socket;
    try {
      socket = await new Promise<net.Socket>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('预览进程连接超时 (15s)\n' + stderrBuf.join(''))), 15000);
        server.once('connection', (s) => { clearTimeout(timer); resolve(s); });
        child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`预览进程启动后退出 code=${code}\n` + stderrBuf.join(''))); });
      });
    } finally {
      server.close();
    }

    return new Promise<ActiveWorker>((resolve, reject) => {
      const w: ActiveWorker = {
        process: child, socket, nextId: 1, pending: new Map(), buffer: Buffer.alloc(0), alive: true,
        geometry: { nodeBounds: {}, slotSurfaces: {} }
      };
      socket.on('close', () => {
        w.alive = false;
        for (const p of w.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('preview socket closed'));
        }
        w.pending.clear();
      });
      socket.on('error', () => { w.alive = false; });

      const firstTimer = setTimeout(() => { reject(new Error('预览握手超时')); this.killWorker(w); }, 10000);
      // Handshake hello arrives as first message in stream; handle inline listener first.
      let hsBuf = Buffer.alloc(0);
      const onHsData = (chunk: Buffer) => {
        hsBuf = Buffer.concat([hsBuf, chunk]);
        if (hsBuf.length < 4) return;
        const len = hsBuf.readUInt32LE(0);
        if (hsBuf.length < 4 + len) return;
        socket.off('data', onHsData);
        clearTimeout(firstTimer);
        const hs = JSON.parse(hsBuf.subarray(4, 4 + len).toString('utf8')) as { type?: string; token?: string };
        const rest = hsBuf.subarray(4 + len);
        if (hs.type !== 'hello' || hs.token !== token) {
          reject(new Error('预览握手 token 校验失败'));
          this.killWorker(w);
          return;
        }
        socket.on('data', (c: Buffer) => this.onSocketData(w, c));
        if (rest.length > 0) this.onSocketData(w, rest);
        resolve(w);
      };
      socket.on('data', onHsData);
    });
  }

  private onSocketData(w: ActiveWorker, chunk: Buffer): void {
    if (!w.alive) return;
    w.buffer = Buffer.concat([w.buffer, chunk]);
    while (w.buffer.length >= 4) {
      const len = w.buffer.readUInt32LE(0);
      if (len > 128 * 1024 * 1024) { w.alive = false; w.socket.destroy(); return; }
      if (w.buffer.length < 4 + len) break;
      const payload = w.buffer.subarray(4, 4 + len).toString('utf8');
      w.buffer = w.buffer.subarray(4 + len);
      try {
        const msg = JSON.parse(payload) as { id: number; ok?: boolean; error?: string; frame?: PreviewFrame };
        const p = w.pending.get(msg.id);
        if (p) {
          w.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.frame) {
            w.lastFrame = msg.frame;
            w.geometry = { nodeBounds: msg.frame.nodeBounds || {}, slotSurfaces: msg.frame.slotSurfaces || {} };
          }
          p.resolve(msg as unknown as Record<string, unknown>);
        }
      } catch { /* ignore malformed non-protocol payload */ }
    }
  }

  private requestWorker(w: ActiveWorker, payload: Record<string, unknown>, timeoutMs = 10000): Promise<Record<string, unknown>> {
    if (!w.alive) return Promise.reject(new Error('预览进程已断开'));
    const id = w.nextId++;
    const frame = Buffer.alloc(4);
    const body = Buffer.from(JSON.stringify({ ...payload, id }), 'utf8');
    frame.writeUInt32LE(body.length, 0);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        w.pending.delete(id);
        reject(new Error('预览请求超时: ' + String(payload.cmd)));
      }, timeoutMs);
      w.pending.set(id, { resolve, reject, timer });
      w.socket.write(Buffer.concat([frame, body]), (err) => {
        if (err) {
          w.pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  async sendInput(formKey: string, action: string, args: Record<string, unknown> = {}): Promise<PreviewFrame | undefined> {
    const w = this.sessions.get(formKey)?.active;
    if (!w) return undefined;
    const resp = await this.requestWorker(w, { cmd: 'input', action, ...args }, 10000) as { ok?: boolean; error?: string; frame?: PreviewFrame };
    if (!resp.ok) {
      this.options.onLog?.(formKey, 'input error: ' + (resp.error || 'unknown'));
      return undefined;
    }
    if (resp.frame) this.options.onFrame?.(formKey, resp.frame);
    return resp.frame;
  }

  async resizePreview(formKey: string, width: number, height: number): Promise<PreviewFrame | undefined> {
    const w = this.sessions.get(formKey)?.active;
    if (!w) return undefined;
    const resp = await this.requestWorker(w, { cmd: 'resize', width, height }, 10000) as { ok?: boolean; frame?: PreviewFrame };
    if (resp.frame) this.options.onFrame?.(formKey, resp.frame);
    return resp.frame;
  }

  async setPreviewTheme(formKey: string, theme: 'light' | 'dark'): Promise<PreviewFrame | undefined> {
    const w = this.sessions.get(formKey)?.active;
    if (!w) return undefined;
    const resp = await this.requestWorker(w, { cmd: 'appearance', theme }, 10000) as { ok?: boolean; frame?: PreviewFrame };
    if (resp.frame) this.options.onFrame?.(formKey, resp.frame);
    return resp.frame;
  }

  async layoutCheck(formKey: string): Promise<PreviewFrame['layoutProblems']> {
    const w = this.sessions.get(formKey)?.active;
    if (!w) return [];
    const resp = await this.requestWorker(w, { cmd: 'layoutCheck' }, 15000) as { ok?: boolean; frame?: PreviewFrame };
    return resp.frame?.layoutProblems ?? [];
  }

  closeForm(formUriOrKey: string): void {
    const formKey = formUriOrKey.startsWith('file:') ? docUriToKey(formUriOrKey) : formUriOrKey;
    const st = this.sessions.get(formKey);
    if (!st) return;
    st.disposed = true;
    if (st.debounceTimer) clearTimeout(st.debounceTimer);
    if (st.active) this.killWorker(st.active);
    st.active = undefined;
    this.sessions.delete(formKey);
  }

  private killWorker(w: ActiveWorker): void {
    if (!w.alive) {
      try { w.socket.destroy(); } catch { /* ignore */ }
      return;
    }
    w.alive = false;
    try { w.socket.destroy(); } catch { /* ignore */ }
    this.killChildTree(w.process);
  }

  private killChildTree(child: ChildProcessWithoutNullStreams): void {
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    } catch { /* already exited */ }
  }

  closeAllSessions(): void {
    for (const st of this.sessions.values()) {
      st.disposed = true;
      if (st.debounceTimer) clearTimeout(st.debounceTimer);
      if (st.active) this.killWorker(st.active);
    }
    this.sessions.clear();
  }

  dispose(): void {
    this.disposed = true;
    for (const st of this.sessions.values()) {
      st.disposed = true;
      if (st.debounceTimer) clearTimeout(st.debounceTimer);
      if (st.active) this.killWorker(st.active);
    }
    this.sessions.clear();
    for (const c of [...this.allChildren]) this.killChildTree(c);
    this.allChildren.clear();
  }
}

export function docUriToKey(uri: string): string {
  return uri.replace(/\\/g, '/');
}

function writeIfChanged(filePath: string, content: string): void {
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) return;
  } catch { /* write */ }
  fs.writeFileSync(filePath, content, 'utf8');
}

function ensureSelfIgnoredDir(vivavDir: string): void {
  fs.mkdirSync(vivavDir, { recursive: true });
  writeIfChanged(path.join(vivavDir, '.gitignore'), '*\n');
}

export function findModuleRoot(formDir: string, goBin = 'go'): { moduleDir: string; modulePath: string } {
  let dir = path.resolve(formDir);
  while (true) {
    const gm = path.join(dir, 'go.mod');
    if (fs.existsSync(gm)) {
      const txt = fs.readFileSync(gm, 'utf8');
      const m = /^module\s+([^\s]+)\s*$/m.exec(txt);
      return { moduleDir: dir, modulePath: m ? m[1].trim() : '' };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  try {
    const gomodPath = execFileSync(goBin, ['env', 'GOMOD'], { cwd: formDir, encoding: 'utf8' }).trim();
    if (gomodPath && gomodPath !== '/dev/null' && fs.existsSync(gomodPath)) {
      const txt = fs.readFileSync(gomodPath, 'utf8');
      const m = /^module\s+([^\s]+)\s*$/m.exec(txt);
      return { moduleDir: path.dirname(gomodPath), modulePath: m ? m[1].trim() : '' };
    }
  } catch { /* fall through */ }
  throw new Error(`未找到 go.mod（${formDir} 不在 Go 模块目录内）`);
}

export function renameMainFunc(src: string): string {
  const tokens = tokenizeGo(src);
  let braceDepth = 0;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].value === '{') braceDepth++;
    else if (tokens[i].value === '}') braceDepth = Math.max(0, braceDepth - 1);
    if (tokens[i].value === 'func' && braceDepth === 0 && tokens[i + 1].value === 'main') {
      const t = tokens[i + 1];
      return src.slice(0, t.start) + 'vivavOriginalMain' + src.slice(t.end);
    }
  }
  return src;
}

function findFormDirForDoc(st: { formKey: string }, _doc: FormDocument): string {
  // st.formKey is the canonical file URI or absolute path
  if (st.formKey.startsWith('file://')) {
    return path.dirname(fileURLToPath(st.formKey));
  }
  if (st.formKey.startsWith('file:')) {
    return path.dirname(fileURLToPath(st.formKey));
  }
  return path.dirname(st.formKey);
}

function fileURLToPath(uri: string): string {
  const u = new URL(uri);
  return decodeURIComponent(u.pathname);
}

function normalizeSlashes(s: string): string {
  return s.split(path.sep).join('/');
}

function collectFormOverlays(doc: FormDocument): { id: string }[] {
  const out: { id: string }[] = [];
  const seen = new Set<string>();
  const add = (id: string) => { if (!seen.has(id)) { seen.add(id); out.push({ id }); } };
  for (const n of doc.nonVisual) add(n.id);
  return out;
}

function runGoBuild(goBin: string, cwd: string, args: string[], timeoutMs: number, onLog: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(goBin, args, { cwd, env: process.env });
    let stderr = '';
    let stdout = '';
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error('go build 超时'));
    }, timeoutMs);
    p.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    p.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    p.on('error', (err) => { clearTimeout(timer); reject(err); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        if (stderr.trim()) onLog(stderr.trim());
        resolve();
      } else {
        reject(new Error(`go build 失败 (exit ${code}):\n${stderr || stdout}`));
      }
    });
  });
}

export function parseGoBuildErrors(text: string): { file: string; line: number; col: number; message: string }[] {
  const out: { file: string; line: number; col: number; message: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^([^:\s]+\.go):(\d+):(\d+):\s*(.+)$/.exec(line.trim());
    if (m) out.push({ file: m[1], line: Number(m[2]), col: Number(m[3]), message: m[4] });
  }
  return out;
}

function pruneOldBinaries(binDir: string, keepPath: string): void {
  try {
    for (const name of fs.readdirSync(binDir)) {
      const full = path.join(binDir, name);
      if (full === keepPath) continue;
      try { fs.unlinkSync(full); } catch { /* locked on Windows or already removed */ }
    }
  } catch { /* ignore */ }
}
