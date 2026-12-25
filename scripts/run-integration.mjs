import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { runTests } from '@vscode/test-electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. Bundle integration tests for extension host
const testOutDir = path.join(root, '.vscode-test');
fs.mkdirSync(testOutDir, { recursive: true });
const testOutFile = path.join(testOutDir, 'integrationTests.cjs');
await esbuild.build({
  entryPoints: [path.join(root, 'src/test/integration/run.ts')],
  outfile: testOutFile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
  target: 'node20'
});

// 2. Prepare a real Go module fixture workspace with Viva dependency resolved
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vivav-it-ws-'));
const vivaLocal = process.env.VIVA_LOCAL_PATH || '/Users/rarnu/Code/github/viva';
fs.writeFileSync(path.join(fixtureDir, 'go.mod'), `module vivavitws

go 1.26.0

require github.com/vivaui/viva v0.0.0

replace github.com/vivaui/viva => ${vivaLocal}
`);
fs.writeFileSync(path.join(fixtureDir, 'dummy.go'), `package main

import (
	_ "github.com/vivaui/viva/app"
	_ "github.com/vivaui/viva/ui"
	_ "github.com/vivaui/viva/ui/card"
	_ "github.com/vivaui/viva/ui/desktop"
)

func main() {}
`);
console.log('Preparing fixture Go workspace at', fixtureDir);
execFileSync('go', ['mod', 'tidy'], { cwd: fixtureDir, stdio: 'inherit' });

// 3. Locate local VS Code executable (avoid downloading a second copy)
let exePath = process.env.VIVA_VSCODE_EXECUTABLE;
if (!exePath && process.platform === 'darwin') {
  const candidates = [
    '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
    '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    path.join(os.homedir(), 'Applications/Visual Studio Code.app/Contents/MacOS/Code')
  ];
  exePath = candidates.find((p) => fs.existsSync(p));
}
if (process.platform !== 'darwin' && !exePath && process.env.code) {
  exePath = undefined;
}

console.log('Launching VS Code integration tests, executable:', exePath || '(download stable via test-electron)');

try {
  const code = await runTests({
    extensionDevelopmentPath: root,
    extensionTestsPath: testOutFile,
    vscodeExecutablePath: exePath || undefined,
    launchArgs: [
      fixtureDir,
      '--disable-extensions',
      '--disable-gpu-sandbox',
      '--no-sandbox'
    ],
    extensionTestsEnv: {
      VIVAV_TEST_WORKSPACE: fixtureDir
    }
  });
  console.log('Integration tests exited with code', code);
  process.exitCode = code === 0 ? 0 : 1;
} catch (err) {
  console.error('Integration tests failed:', err);
  process.exitCode = 1;
} finally {
  try { fs.rmSync(fixtureDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
