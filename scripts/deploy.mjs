import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const pluginTarget = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-orbit');

fs.mkdirSync(path.join(pluginTarget, 'assets'), { recursive: true });
fs.copyFileSync(path.join(root, 'plugin', 'plugin.json'), path.join(pluginTarget, 'plugin.json'));
fs.copyFileSync(path.join(root, 'plugin', 'mcp_config.json'), path.join(pluginTarget, 'mcp_config.json'));
fs.copyFileSync(path.join(root, 'plugin', 'assets', 'logo.svg'), path.join(pluginTarget, 'assets', 'logo.svg'));
fs.copyFileSync(path.join(root, 'dist', 'server.mjs'), path.join(pluginTarget, 'server.mjs'));
fs.copyFileSync(path.join(root, 'dist', 'offline-worker.mjs'), path.join(pluginTarget, 'offline-worker.mjs'));
fs.copyFileSync(path.join(root, 'dist', 'update-worker.mjs'), path.join(pluginTarget, 'update-worker.mjs'));

const skillsSrc = path.join(root, 'plugin', 'skills');
const skillsDest = path.join(pluginTarget, 'skills');
if (fs.existsSync(skillsSrc)) {
  fs.rmSync(skillsDest, { recursive: true, force: true });
  fs.cpSync(skillsSrc, skillsDest, { recursive: true });
}

console.log(`Deployed antigravity-orbit plugin to ${pluginTarget}`);

if (process.argv.includes('--package')) {
  const zipPath = path.join(root, 'dist', 'antigravity-orbit-bundle.zip');
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  if (process.platform === 'win32') {
    execSync(`tar.exe -a -cf "${zipPath}" -C "${pluginTarget}" .`, { stdio: 'inherit' });
  } else {
    execSync(`zip -r "${zipPath}" .`, { cwd: pluginTarget, stdio: 'inherit' });
  }
  console.log(`Packaged release bundle at ${zipPath}`);
}
