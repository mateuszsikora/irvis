// The licence texts of the npm packages that esbuild bundles into
// dist/main.cjs, which drops their licence comments; write-licenses.js writes
// them for the packages. Why and what: docs/features/desktop-technical.md#packages
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const LICENSE_FILE = /^(licen[cs]e|copying)(\.(md|txt))?$/i;

const mit = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** The package directories, under `base`, of the inputs of an esbuild metafile. */
export function bundledPackages(meta, base) {
  const directories = new Set();
  for (const input of Object.keys(meta.inputs)) {
    const at = input.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const [scope, name] = input.slice(at + 'node_modules/'.length).split('/');
    const id = scope?.startsWith('@') ? `${scope}/${name}` : scope;
    directories.add(resolve(base, input.slice(0, at), 'node_modules', id));
  }
  return [...directories];
}

const authorName = (author) =>
  typeof author === 'string' ? author.replace(/\s*[<(].*$/, '') : author?.name;

/**
 * One section per package, sorted by name, with its licence file. A package
 * without one is accepted only under MIT with an author, whose notice is then
 * the MIT text with that author; anything else stops the build.
 */
export function licenseSections(directories) {
  const sections = directories.map((directory) => {
    const json = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const license = typeof json.license === 'string' ? json.license : json.license?.type;
    const file = readdirSync(directory)
      .filter((name) => LICENSE_FILE.test(name))
      .sort()[0];
    let text;
    if (file) {
      text = readFileSync(join(directory, file), 'utf8').trim();
    } else if (license === 'MIT' && authorName(json.author)) {
      text =
        `The package has no licence file; its package.json names the licence MIT and the author ${authorName(json.author)}.\n\n` +
        mit(authorName(json.author));
    } else {
      throw new Error(
        `${json.name} ${json.version} is bundled into main.cjs but has no licence file; add its licence text to apps/desktop/src/licenses.js`,
      );
    }
    return { name: json.name, heading: `## ${json.name} - ${json.version} (${license})`, text };
  });
  sections.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return sections;
}

/** A fenced block, so that headings inside a licence (BlueOak-1.0.0 has some) stay inside it. */
function fenced(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

export function renderLicenses(sections) {
  return (
    '# Licenses\n\nThe desktop app bundles into main.cjs dependencies which contain the following licenses:\n\n' +
    sections.map((section) => `${section.heading}\n\n${fenced(section.text)}\n`).join('\n')
  );
}
