import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const vivaIdx = args.indexOf('-viva');
const vivaDir = vivaIdx >= 0 ? args[vivaIdx + 1] : (process.env.VIVA_LOCAL_PATH || '/Users/rarnu/Code/github/viva');
const outFile = path.join(root, 'src/core/registry/generated/viva-meta.json');
if (!fs.existsSync(vivaDir)) {
  console.error(`Viva repo not found at ${vivaDir}. Pass -viva <path> or set VIVA_LOCAL_PATH.`);
  process.exit(1);
}
const r = spawnSync('go', ['run', '.', '-viva', vivaDir, '-out', outFile], {
  cwd: path.join(root, 'tools/extract-meta'),
  stdio: 'inherit'
});
process.exit(r.status ?? 1);
