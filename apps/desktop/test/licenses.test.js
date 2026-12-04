import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundledPackages, licenseSections, renderLicenses } from '../src/licenses.js';

let scratch;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});
function pkg(name, json, files = {}) {
  const directory = join(scratch, 'node_modules', name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', ...json }),
  );
  for (const [file, text] of Object.entries(files)) writeFileSync(join(directory, file), text);
  return directory;
}

describe('bundledPackages', () => {
  it('lists each package of the inputs once, scoped ones included, and skips repository files', () => {
    const meta = {
      inputs: {
        'src/main.js': {},
        '../../packages/core/src/index.ts': {},
        '../../node_modules/semver/index.js': {},
        '../../node_modules/semver/functions/gt.js': {},
        '../../node_modules/@scope/name/out/main.js': {},
        '../../node_modules/fs-extra/node_modules/jsonfile/index.js': {},
      },
    };
    expect(bundledPackages(meta, '/repo/apps/desktop')).toEqual([
      '/repo/node_modules/semver',
      '/repo/node_modules/@scope/name',
      '/repo/node_modules/fs-extra/node_modules/jsonfile',
    ]);
  });
});

describe('licenseSections', () => {
  it('takes the licence file, and the MIT text with the author where there is none', () => {
    scratch = mkdtempSync(join(tmpdir(), 'irvis-licenses-'));
    const sections = licenseSections([
      pkg('zeta', { license: 'ISC' }, { LICENSE: 'ISC text\n' }),
      pkg('alpha', { license: 'MIT', author: 'A Person <a@example.com>' }),
    ]);
    expect(sections.map((section) => section.heading)).toEqual([
      '## alpha - 1.0.0 (MIT)',
      '## zeta - 1.0.0 (ISC)',
    ]);
    expect(sections[0].text).toContain('Copyright (c) A Person\n');
    expect(sections[1].text).toBe('ISC text');
    expect(renderLicenses(sections)).toMatch(
      /^# Licenses\n[\s\S]*## zeta - 1\.0\.0 \(ISC\)\n\n```text\nISC text\n```\n$/,
    );
  });
  it('fences a licence with headings and backticks so that both stay inside it', () => {
    const text = '## Purpose\n\nUse `` ``` `` freely.';
    expect(renderLicenses([{ heading: '## x - 1.0.0 (BlueOak-1.0.0)', text }])).toContain(
      '````text\n## Purpose\n\nUse `` ``` `` freely.\n````\n',
    );
  });
  it('stops on a package without a licence file that is not MIT with an author', () => {
    scratch = mkdtempSync(join(tmpdir(), 'irvis-licenses-'));
    expect(() => licenseSections([pkg('beta', { license: 'Apache-2.0' })])).toThrow(
      'beta 1.0.0 is bundled into main.cjs but has no licence file; add its licence text to apps/desktop/src/licenses.js',
    );
  });
});
