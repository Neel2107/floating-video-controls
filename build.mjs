// Builds dist/: one file that is both the userscript and the extension's content script.
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const source = 'floating-video-controls.user.ts';
const header = readFileSync(source, 'utf8').match(/^\/\/ ==UserScript==[\s\S]*?^\/\/ ==\/UserScript==$/m)[0];
const field = (name) => header.match(new RegExp(`^// @${name}\\s+(.+)$`, 'm'))[1];

await build({
  entryPoints: [source],
  outfile: 'dist/floating-video-controls.user.js',
  bundle: true,
  target: 'chrome125',
  legalComments: 'none',
  banner: { js: header },
});

const manifest = {
  manifest_version: 3,
  name: 'Floating video controls',
  version: field('version'),
  description: field('description'),
  homepage_url: field('homepageURL'),
  minimum_chrome_version: '125',
  content_scripts: [
    {
      matches: ['http://*/*', 'https://*/*'],
      js: ['floating-video-controls.user.js'],
      run_at: 'document_end',
      all_frames: true,
    },
  ],
};
writeFileSync('dist/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
