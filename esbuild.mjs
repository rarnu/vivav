import * as esbuild from 'esbuild';
import process from 'node:process';

const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  target: 'es2022',
  legalComments: 'none',
  minify: !watch
};

const extensionOptions = {
  ...common,
  entryPoints: ['src/extension/extension.ts'],
  outfile: 'dist/extension.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode']
};

const webviewBuildConfig = {
  ...common,
  entryPoints: [
    'src/webview/designer/main.tsx',
    'src/webview/palette/main.tsx',
    'src/webview/inspector/main.tsx'
  ],
  outdir: 'dist/webview',
  entryNames: '[dir]/main',
  platform: 'browser',
  format: 'iife',
  loader: { '.tsx': 'tsx', '.ts': 'ts', '.css': 'css' }
};

if (watch) {
  const ctxs = await Promise.all([
    esbuild.context(extensionOptions),
    esbuild.context(webviewBuildConfig)
  ]);
  await Promise.all(ctxs.map((c) => c.watch()));
  console.log('Watching for changes...');
} else {
  await Promise.all([
    esbuild.build(extensionOptions),
    esbuild.build(webviewBuildConfig)
  ]);
}
