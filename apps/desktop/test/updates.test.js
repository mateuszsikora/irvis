import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addUpdateMenu,
  checkInterval,
  createUpdates,
  downloadUrl,
  firstCheckDelay,
  updateMode,
  updateSettings,
} from '../src/updates.js';

let scratch;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

describe('updateMode', () => {
  const base = {
    isPackaged: true,
    execPath: '/opt/irvis/irvis',
    resourcesPath: '/opt/irvis/resources',
    env: {},
    exists: () => false,
    read: () => {
      throw new Error('ENOENT');
    },
  };
  it('checks nothing outside a package', () => {
    expect(updateMode({ ...base, platform: 'darwin', isPackaged: false })).toBe(null);
    expect(updateMode({ ...base, platform: 'win32', isPackaged: false })).toBe(null);
  });
  it('only notifies on macOS', () => {
    expect(updateMode({ ...base, platform: 'darwin' })).toBe('notify');
  });
  it('installs where the NSIS uninstaller is, and only notifies from the zip', () => {
    const execPath = 'C:\\Users\\a\\AppData\\Local\\Programs\\irvis\\irvis.exe';
    const seen = [];
    const exists = (file) => (seen.push(file), true);
    expect(updateMode({ ...base, platform: 'win32', execPath, exists })).toBe('install');
    expect(seen).toEqual(['C:\\Users\\a\\AppData\\Local\\Programs\\irvis\\Uninstall irvis.exe']);
    expect(updateMode({ ...base, platform: 'win32', execPath })).toBe('notify');
  });
  it('installs the AppImage and the deb, and checks no other Linux build', () => {
    expect(updateMode({ ...base, platform: 'linux', env: { APPIMAGE: '/a.AppImage' } })).toBe(
      'install',
    );
    const read = (file) => {
      expect(file).toBe('/opt/irvis/resources/package-type');
      return 'deb\n';
    };
    expect(updateMode({ ...base, platform: 'linux', read })).toBe('install');
    expect(updateMode({ ...base, platform: 'linux', read: () => 'rpm' })).toBe(null);
    // An extracted AppImage carries package-type too, outside /opt.
    expect(
      updateMode({ ...base, platform: 'linux', read, execPath: '/home/a/squashfs-root/irvis' }),
    ).toBe(null);
    expect(updateMode({ ...base, platform: 'linux' })).toBe(null);
  });
});

describe('downloadUrl', () => {
  const info = {
    version: '0.2.0',
    files: [{ url: 'irvis-0.2.0-mac-arm64.dmg' }, { url: 'irvis-0.2.0-mac-x64.dmg' }],
  };
  it('downloads the dmg for the running architecture on macOS', () => {
    expect(downloadUrl(info, 'darwin', 'arm64')).toBe(
      'https://github.com/mateuszsikora/irvis/releases/download/v0.2.0/irvis-0.2.0-mac-arm64.dmg',
    );
    expect(downloadUrl(info, 'darwin', 'x64')).toBe(
      'https://github.com/mateuszsikora/irvis/releases/download/v0.2.0/irvis-0.2.0-mac-x64.dmg',
    );
  });
  it('opens the release page elsewhere or without a matching dmg', () => {
    const page = 'https://github.com/mateuszsikora/irvis/releases/tag/v0.2.0';
    expect(downloadUrl(info, 'win32', 'x64')).toBe(page);
    expect(downloadUrl({ version: '0.2.0', files: [] }, 'darwin', 'arm64')).toBe(page);
  });
});

describe('updateSettings', () => {
  it('starts with automatic checks and no skipped version, and keeps what is saved', async () => {
    scratch = mkdtempSync(join(tmpdir(), 'irvis-updates-'));
    const file = join(scratch, 'userData', 'updates.json');
    const settings = updateSettings(file);
    expect(await settings.load()).toEqual({ automatic: true, skipped: null });
    await settings.save({ automatic: false, skipped: '0.2.0' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ automatic: false, skipped: '0.2.0' });
    expect(await settings.load()).toEqual({ automatic: false, skipped: '0.2.0' });
  });
  it('falls back to the defaults for a damaged file or wrong types', async () => {
    scratch = mkdtempSync(join(tmpdir(), 'irvis-updates-'));
    const file = join(scratch, 'updates.json');
    writeFileSync(file, '{');
    expect(await updateSettings(file).load()).toEqual({ automatic: true, skipped: null });
    writeFileSync(file, JSON.stringify({ automatic: 'no', skipped: 2 }));
    expect(await updateSettings(file).load()).toEqual({ automatic: true, skipped: null });
  });
});

/** A stand-in for electron-updater, Electron's dialogs and the settings file. */
function setup({ mode = 'install', answers = [], result, saved = {}, download } = {}) {
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates: vi.fn(async () => {
      if (result instanceof Error) throw result;
      return result;
    }),
    downloadUpdate: vi.fn(
      download ??
        (async () => {
          updater.emit('download-progress', { percent: 50 });
          return ['/tmp/update'];
        }),
    ),
    quitAndInstall: vi.fn(),
  });
  const boxes = [];
  const stored = { automatic: true, skipped: null, ...saved };
  const options = {
    updater,
    mode,
    version: '0.1.0',
    platform: mode === 'install' ? 'win32' : 'darwin',
    arch: 'arm64',
    showMessageBox: vi.fn(async (box) => {
      boxes.push(box);
      return { response: answers.shift() ?? box.cancelId ?? 0 };
    }),
    openExternal: vi.fn(async () => {}),
    setProgress: vi.fn(),
    settings: {
      load: async () => ({ ...stored }),
      save: vi.fn(async (value) => Object.assign(stored, value)),
    },
    log: vi.fn(),
  };
  return { updates: createUpdates(options), updater, boxes, options, stored };
}
const available = {
  isUpdateAvailable: true,
  updateInfo: { version: '0.2.0', files: [{ url: 'irvis-0.2.0-mac-arm64.dmg' }] },
};
/** Starts the updates with fake timers and returns the scheduled checks. */
async function start(updates) {
  const timers = { setTimeout: vi.fn(), setInterval: vi.fn() };
  await updates.start(timers);
  expect(timers.setTimeout.mock.calls[0][1]).toBe(firstCheckDelay);
  expect(timers.setInterval.mock.calls[0][1]).toBe(checkInterval);
  return { first: timers.setTimeout.mock.calls[0][0], later: timers.setInterval.mock.calls[0][0] };
}
const settle = () => new Promise((done) => setTimeout(done, 0));

describe('createUpdates', () => {
  it('downloads, shows progress and restarts into the update when asked', async () => {
    const { updates, updater, boxes, options } = setup({ result: available, answers: [0, 0] });
    await updates.check();
    expect(boxes.map((box) => box.message)).toEqual([
      'irvis 0.2.0 is available',
      'irvis 0.2.0 is ready to install',
    ]);
    expect(boxes[0].buttons).toEqual(['Download and install', 'Later', 'Skip this version']);
    expect(options.setProgress.mock.calls).toEqual([[0.5], [-1]]);
    expect(updater.listenerCount('download-progress')).toBe(0);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true);
  });
  it('leaves a downloaded update for the quit with Later, and offers it again from the menu', async () => {
    const { updates, updater, boxes } = setup({ result: available, answers: [0, 1, 1] });
    await updates.check();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    await updates.check();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(boxes.at(-1).message).toBe('irvis 0.2.0 is ready to install');
  });
  it('shows an installation that cannot start and keeps running', async () => {
    const { updates, updater, boxes, options } = setup({ result: available, answers: [0, 0, 1] });
    updater.quitAndInstall.mockImplementation(() =>
      updater.emit('error', new Error('pkexec: Request dismissed')),
    );
    updater.on('error', () => {});
    await updates.check();
    expect(boxes[2]).toMatchObject({
      message: 'Could not install irvis 0.2.0',
      detail: 'pkexec: Request dismissed',
    });
    expect(options.log).toHaveBeenCalledWith(
      'Could not install irvis 0.2.0: pkexec: Request dismissed',
    );
    expect(updater.listenerCount('error')).toBe(1);
  });
  it('opens the ready dialog only once', async () => {
    let answer;
    const { updates, boxes, options } = setup({ result: available, answers: [0] });
    options.showMessageBox.mockImplementationOnce(async (box) => {
      boxes.push(box);
      return { response: 0 };
    });
    options.showMessageBox.mockImplementationOnce(
      (box) => (boxes.push(box), new Promise((done) => (answer = done))),
    );
    const first = updates.check();
    await settle();
    await settle();
    expect(boxes.at(-1).message).toBe('irvis 0.2.0 is ready to install');
    await updates.check();
    expect(boxes).toHaveLength(2);
    answer({ response: 1 });
    await first;
  });
  it('only opens the download on macOS', async () => {
    const { updates, updater, boxes, options } = setup({
      mode: 'notify',
      result: available,
      answers: [0],
    });
    await updates.check();
    expect(boxes[0].buttons).toEqual(['Download', 'Later', 'Skip this version']);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(options.openExternal).toHaveBeenCalledWith(
      'https://github.com/mateuszsikora/irvis/releases/download/v0.2.0/irvis-0.2.0-mac-arm64.dmg',
    );
  });
  it('remembers a skipped version for automatic checks only', async () => {
    const { updates, boxes, stored } = setup({ result: available, answers: [2] });
    const { first, later } = await start(updates);
    first();
    await settle();
    expect(stored.skipped).toBe('0.2.0');
    later();
    await settle();
    expect(boxes).toHaveLength(1);
    await updates.check();
    expect(boxes).toHaveLength(2);
  });
  it('checks automatically only while the user wants it', async () => {
    const { updates, updater, stored } = setup({ result: available, saved: { automatic: false } });
    const { first } = await start(updates);
    expect(updates.automatic).toBe(false);
    first();
    await settle();
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    await updates.setAutomatic(true);
    expect(stored.automatic).toBe(true);
    first();
    await settle();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
  });
  it('logs a failed automatic check and shows a failed manual one', async () => {
    const { updates, boxes, options } = setup({ result: new Error('offline') });
    const { first } = await start(updates);
    first();
    await settle();
    expect(boxes).toHaveLength(0);
    expect(options.log).toHaveBeenCalledWith('Could not check for updates: offline');
    await updates.check();
    expect(boxes[0]).toMatchObject({ message: 'Could not check for updates', detail: 'offline' });
  });
  it('says so when a manual check finds nothing newer', async () => {
    const { updates, boxes } = setup({
      result: { isUpdateAvailable: false, updateInfo: { version: '0.1.0' } },
    });
    await updates.check();
    expect(boxes[0].message).toBe('irvis 0.1.0 is the latest version');
  });
  it('offers the release page when the download fails, and can check again', async () => {
    const { updates, updater, boxes, options } = setup({
      result: available,
      answers: [0, 0],
      download: async () => {
        throw new Error('sha512 checksum mismatch');
      },
    });
    await updates.check();
    expect(boxes[1]).toMatchObject({
      message: 'Could not download irvis 0.2.0',
      detail: 'sha512 checksum mismatch',
    });
    expect(options.openExternal).toHaveBeenCalledWith(
      'https://github.com/mateuszsikora/irvis/releases/tag/v0.2.0',
    );
    expect(options.setProgress).toHaveBeenLastCalledWith(-1);
    await updates.check();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });
  it('does not start a second check while one is open', async () => {
    let answer;
    const { updates, updater, options } = setup({ result: available });
    options.showMessageBox.mockImplementation(() => new Promise((done) => (answer = done)));
    const open = updates.check();
    await settle();
    await updates.check();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    answer({ response: 1 });
    await open;
  });
});

describe('addUpdateMenu', () => {
  class FakeMenu {
    static current;
    static getApplicationMenu = () => FakeMenu.current;
    static setApplicationMenu = (menu) => (FakeMenu.current = menu);
    items = [];
    append(item) {
      this.items.push(item);
    }
    insert(at, item) {
      this.items.splice(at, 0, item);
    }
  }
  class FakeItem {
    constructor(options) {
      Object.assign(this, options);
    }
  }
  const updates = { automatic: true, check: vi.fn(), setAutomatic: vi.fn() };
  function defaultMenu(role) {
    const menu = new FakeMenu();
    const submenu = new FakeMenu();
    submenu.append(new FakeItem({ label: role === 'appMenu' ? 'About irvis' : 'Learn More' }));
    submenu.append(new FakeItem({ label: 'Last' }));
    menu.append(new FakeItem({ role, submenu }));
    return { menu, submenu };
  }
  it('adds the items after About in the macOS application menu', () => {
    const { menu, submenu } = defaultMenu('appMenu');
    FakeMenu.current = menu;
    addUpdateMenu(FakeMenu, FakeItem, 'darwin', updates);
    expect(submenu.items.map((item) => item.label ?? item.type)).toEqual([
      'About irvis',
      'separator',
      'Check for Updates…',
      'Check for Updates Automatically',
      'Last',
    ]);
    submenu.items[2].click();
    expect(updates.check).toHaveBeenCalled();
    expect(submenu.items[3]).toMatchObject({ type: 'checkbox', checked: true });
    submenu.items[3].click({ checked: false });
    expect(updates.setAutomatic).toHaveBeenCalledWith(false);
  });
  it('adds no separator to an empty Help menu, as a package has', () => {
    const menu = new FakeMenu();
    const submenu = new FakeMenu();
    menu.append(new FakeItem({ role: 'help', submenu }));
    FakeMenu.current = menu;
    addUpdateMenu(FakeMenu, FakeItem, 'linux', updates);
    expect(submenu.items.map((item) => item.label ?? item.type)).toEqual([
      'Check for Updates…',
      'Check for Updates Automatically',
    ]);
  });
  it('adds the items at the end of Help elsewhere', () => {
    const { menu, submenu } = defaultMenu('help');
    FakeMenu.current = menu;
    addUpdateMenu(FakeMenu, FakeItem, 'win32', updates);
    expect(submenu.items.map((item) => item.label ?? item.type)).toEqual([
      'Learn More',
      'Last',
      'separator',
      'Check for Updates…',
      'Check for Updates Automatically',
    ]);
  });
});
