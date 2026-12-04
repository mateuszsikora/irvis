// Update checks against the repository's GitHub Releases. What a user sees and
// why macOS only gets a notice: docs/features/desktop-technical.md#updates
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, posix, win32 } from 'node:path';

export const releasesUrl = 'https://github.com/mateuszsikora/irvis/releases';
/** The first check waits for the window; later ones run every six hours. */
export const firstCheckDelay = 10_000;
export const checkInterval = 6 * 60 * 60 * 1000;

/**
 * How this installation takes an update: `install` where electron-updater can
 * replace it (the Windows installer, the AppImage, the deb), `notify` where the
 * user downloads the new package (macOS, whose updater needs a Developer ID
 * signature, and the Windows zip), and null where nothing is checked: a build
 * that is not a package, and a Linux build that is neither an AppImage nor a
 * deb, which no release carries.
 */
export function updateMode({ platform, isPackaged, execPath, resourcesPath, env, exists, read }) {
  if (!isPackaged) return null;
  if (platform === 'win32') {
    // The NSIS installer leaves its uninstaller next to the executable; the zip has none.
    return exists(win32.join(win32.dirname(execPath), 'Uninstall irvis.exe'))
      ? 'install'
      : 'notify';
  }
  if (platform === 'linux') {
    if (env.APPIMAGE) return 'install';
    // electron-builder writes the package type into the deb's resources, but
    // also into those of the AppImage, which can be run extracted; the deb
    // installs under /opt/irvis.
    if (!execPath.startsWith('/opt/')) return null;
    try {
      return read(posix.join(resourcesPath, 'package-type')).trim() === 'deb' ? 'install' : null;
    } catch {
      return null;
    }
  }
  return 'notify';
}

/** `updateMode` for the running app. */
export function currentUpdateMode(app) {
  return updateMode({
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
    env: process.env,
    exists: existsSync,
    read: (file) => readFileSync(file, 'utf8'),
  });
}

/** The page a `notify` installation opens: the package for this Mac, or the release. */
export function downloadUrl(info, platform, arch) {
  const page = `${releasesUrl}/tag/v${info.version}`;
  if (platform !== 'darwin') return page;
  const dmg = info.files?.find((file) => file.url?.endsWith(`-mac-${arch}.dmg`));
  return dmg ? `${releasesUrl}/download/v${info.version}/${dmg.url}` : page;
}

const defaults = { automatic: true, skipped: null };

/** The user's choices, in `updates.json` in the app's userData directory. */
export function updateSettings(file) {
  return {
    async load() {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        return {
          automatic: typeof saved.automatic === 'boolean' ? saved.automatic : defaults.automatic,
          skipped: typeof saved.skipped === 'string' ? saved.skipped : defaults.skipped,
        };
      } catch {
        return { ...defaults };
      }
    },
    async save(settings) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify(settings, null, 2) + '\n');
      await rename(file + '.tmp', file);
    },
  };
}

/**
 * Checks for, offers and installs updates. Everything outside comes in
 * `options`, so that tests can stand in for electron-updater and Electron:
 * `updater` (electron-updater's autoUpdater, with `autoDownload` off), `mode`,
 * `version` (the running one), `platform`, `arch`, `showMessageBox(options)`,
 * `openExternal(url)`, `setProgress(fraction)` (-1 removes it), `settings`
 * (from `updateSettings`) and `log`.
 */
export function createUpdates(options) {
  const { updater, mode, version, showMessageBox, openExternal, setProgress, log } = options;
  let settings = { ...defaults };
  /** idle, busy (a check, a dialog or a download) or downloaded. */
  let state = 'idle';
  let downloaded = null;
  /** The "ready to install" dialog is open. */
  let offering = false;

  async function remember(change) {
    settings = { ...settings, ...change };
    try {
      await options.settings.save(settings);
    } catch (error) {
      log(`Could not save the update settings: ${error.message}`);
    }
  }

  /** Logs a failed download or installation and offers the release page. */
  async function failed(what, info, error) {
    log(`Could not ${what} irvis ${info.version}: ${error.message}`);
    const { response } = await showMessageBox({
      type: 'error',
      message: `Could not ${what} irvis ${info.version}`,
      detail: error.message,
      buttons: ['Open the release page', 'Close'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) await openExternal(`${releasesUrl}/tag/v${info.version}`);
  }

  async function offerRestart(info) {
    if (offering) return;
    offering = true;
    let response;
    try {
      ({ response } = await showMessageBox({
        type: 'info',
        message: `irvis ${info.version} is ready to install`,
        detail:
          'Restarting stops a capture in progress. With Later, irvis installs the update when you quit it.',
        buttons: ['Restart now', 'Later'],
        defaultId: 0,
        cancelId: 1,
      }));
    } finally {
      offering = false;
    }
    if (response !== 0) return;
    // An installer that cannot start (a cancelled password prompt, no dpkg)
    // reports it as an `error` event during the call, and irvis keeps running.
    let failure;
    const fail = (error) => (failure ??= error);
    updater.on('error', fail);
    try {
      // Silent on Windows, so that the installer does not ask for its options again.
      updater.quitAndInstall(true, true);
    } finally {
      updater.removeListener('error', fail);
    }
    if (failure) await failed('install', info, failure);
  }

  async function download(info) {
    const progress = (event) => setProgress(event.percent / 100);
    updater.on('download-progress', progress);
    try {
      await updater.downloadUpdate();
    } catch (error) {
      await failed('download', info, error);
      return false;
    } finally {
      updater.removeListener('download-progress', progress);
      setProgress(-1);
    }
    downloaded = info;
    return true;
  }

  async function offer(info) {
    const install = mode === 'install';
    const { response } = await showMessageBox({
      type: 'info',
      message: `irvis ${info.version} is available`,
      detail: install
        ? `You have irvis ${version}.`
        : `You have irvis ${version}. Download the new version and install it as you installed this one.`,
      buttons: [install ? 'Download and install' : 'Download', 'Later', 'Skip this version'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 2) await remember({ skipped: info.version });
    if (response !== 0) return;
    if (!install) {
      await openExternal(downloadUrl(info, options.platform, options.arch));
      return;
    }
    if (await download(info)) {
      state = 'downloaded';
      await offerRestart(info);
    }
  }

  /** `manual`: asked from the menu, so a skipped version is offered and errors are shown. */
  async function check(manual) {
    if (state === 'downloaded') {
      if (manual) await offerRestart(downloaded);
      return;
    }
    if (state === 'busy') return;
    state = 'busy';
    try {
      let result;
      try {
        result = await updater.checkForUpdates();
      } catch (error) {
        log(`Could not check for updates: ${error.message}`);
        if (manual)
          await showMessageBox({
            type: 'error',
            message: 'Could not check for updates',
            detail: error.message,
            buttons: ['Close'],
          });
        return;
      }
      const info = result?.isUpdateAvailable ? result.updateInfo : null;
      if (info && (manual || info.version !== settings.skipped)) {
        await offer(info);
      } else if (manual) {
        await showMessageBox({
          type: 'info',
          message: `irvis ${version} is the latest version`,
          buttons: ['Close'],
        });
      }
    } finally {
      if (state === 'busy') state = 'idle';
    }
  }

  return {
    async start(timers = { setTimeout, setInterval }) {
      settings = await options.settings.load();
      timers.setTimeout(() => {
        if (settings.automatic) void check(false);
      }, firstCheckDelay);
      timers.setInterval(() => {
        if (settings.automatic) void check(false);
      }, checkInterval);
    },
    check: () => check(true),
    get automatic() {
      return settings.automatic;
    },
    setAutomatic: (automatic) => remember({ automatic }),
  };
}

/**
 * Adds "Check for Updates…" and "Check for Updates Automatically" to the
 * application menu on macOS and to the Help menu elsewhere, keeping the rest
 * of Electron's default menu.
 */
export function addUpdateMenu(Menu, MenuItem, platform, updates) {
  const menu = Menu.getApplicationMenu() ?? new Menu();
  const role = platform === 'darwin' ? 'appmenu' : 'help';
  let parent = menu.items.find((item) => item.role?.toLowerCase() === role)?.submenu;
  if (!parent) {
    parent = new Menu();
    menu.append(new MenuItem({ label: 'Help', submenu: parent }));
  }
  // After "About irvis" on macOS; at the end of Help elsewhere, which is empty
  // in a package, so the separator comes only after other items.
  let at = platform === 'darwin' ? 1 : parent.items.length;
  const items = [
    ...(at > 0 ? [new MenuItem({ type: 'separator' })] : []),
    new MenuItem({ label: 'Check for Updates…', click: () => void updates.check() }),
    new MenuItem({
      label: 'Check for Updates Automatically',
      type: 'checkbox',
      checked: updates.automatic,
      click: (item) => void updates.setAutomatic(item.checked),
    }),
  ];
  for (const item of items) parent.insert(at++, item);
  Menu.setApplicationMenu(menu);
}
