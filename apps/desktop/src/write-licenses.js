// Writes dist/THIRD-PARTY-LICENSES.main.md from the metafile of the main
// bundle; run by `npm run build` after esbuild. See licenses.js.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundledPackages, licenseSections, renderLicenses } from './licenses.js';

const desktop = resolve(import.meta.dirname, '..');
const meta = JSON.parse(readFileSync(join(desktop, 'dist/main.meta.json'), 'utf8'));
// esbuild writes the inputs relative to its working directory, apps/desktop.
const sections = licenseSections(bundledPackages(meta, desktop));
writeFileSync(join(desktop, 'dist/THIRD-PARTY-LICENSES.main.md'), renderLicenses(sections));
console.log(`licenses: ${sections.length} packages in dist/THIRD-PARTY-LICENSES.main.md`);
