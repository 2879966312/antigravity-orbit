import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const htmlPath = path.join(root, 'dist', 'ui', 'index.html');
if (!fs.existsSync(htmlPath)) {
  throw new Error(`Missing built UI HTML at ${htmlPath}. Run npm run build:ui first.`);
}

const gzHtmlBase64 = zlib.gzipSync(fs.readFileSync(htmlPath)).toString('base64');

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(root, 'dist', 'server.mjs'),
  minify: true,
  external: ['node:sqlite'],
  banner: {
    js: "import { createRequire as __orbitCreateRequire } from 'node:module'; const require = __orbitCreateRequire(import.meta.url);",
  },
  define: {
    __EMBEDDED_APP_HTML_GZ__: JSON.stringify(gzHtmlBase64),
  },
});

await esbuild.build({
  entryPoints: [path.join(root, 'src', 'server', 'offlineWorker.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(root, 'dist', 'offline-worker.mjs'),
  minify: true,
  external: ['node:sqlite'],
});

console.log('Built dist/server.mjs and dist/offline-worker.mjs successfully.');
