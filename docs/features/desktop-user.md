# Desktop comparison

The desktop app captures native camera bytes and can compare them with browser reconstruction.

## Run a comparison

Use Node 26+, install dependencies with `npm ci`, and install ffmpeg (or set `IRVIS_FFMPEG` to its executable). Run `npm run spike:m3:desktop`. Select the thermal profile mode and find the camera's ffmpeg index with `npm run capture -- list`.

In **Desktop comparison — M3**, enter the index (default 0) and confirm the kelvins per raw unit (default 1/64, P2 Pro high gain). Select **Simulation** to convert each exact frame through the planar model, reconstruct it and compare it with its original thermal rows.

For **Live static scene**, first start **Browser diagnostics** on the same camera and mode. Then start the reference. Keep the scene, gain and camera settings unchanged. Arrival times only approximate pairing: live metrics do not prove bit-exact reconstruction.

## Save results and stop

**Download comparison report** saves `report.json` with the first 100 measurements (or fewer if stopped earlier). **Download frame pair** saves `frame-pair.json` with exact bytes, native or simulated planar bytes, reconstructed raw values and metadata for offline analysis. The frame pair is the latest comparison; after the report fills, this can be a later frame not included in its 100 samples. Review both exports when assessing accuracy. Stop both reference and browser diagnostics to release both camera consumers.

A missing recent browser frame shows `Waiting for a browser frame received within 500 ms. Start browser diagnostics too.` Capture rejects a native format other than YUYV instead of silently converting an alleged exact reference. Native input uses AVFoundation on macOS, V4L2 on Linux and DirectShow on Windows. Select the camera in Source, in the header. Profile commands require USB access. Linux and Windows hardware paths still need real-device verification.

## Where recordings and photos are kept

The desktop app keeps its recordings (`.irvis` and their microphone sidecars) and photos (one-frame `.irvis` files) in its own data directory: `recordings` and `photos` under `~/Library/Application Support/irvis` on macOS, `%APPDATA%\irvis` on Windows and `~/.config/irvis` on Linux. The recording list and the gallery show them; Stop and Capture photo only add to them. To keep a file elsewhere, use **Download .irvis**, **Download audio sidecar** or a photo's **Download**: the system's save dialog opens in your Downloads folder with the file's name, and the copy goes where you choose. **Export MP4**, **Export PNG of** and **Export flattened PNG** save the same way, only when you ask, and the app keeps no copy of them. Cancelling the dialog saves nothing and shows no error. Deleting a recording or a photo in the app deletes its file in the data directory, not the copies you saved.

## When capture ends with an error

Choosing a camera in Source reads the video modes it offers. Modes without temperature data can be chosen too and show the camera's image only (see [the viewer](ui-user.md#watch-a-mode-without-temperature-data)), at the highest frame rate the camera offers for that size; a camera that does not send such a mode as YUYV stops with `This camera sends <format>, not YUYV, in this video mode; choose another video mode.`. On Linux the frame rates come from `v4l2-ctl`; install the `v4l-utils` package to see them. Without it the modes are listed without a rate, for example `640 × 480 · image only`, and the camera's driver picks the rate nearest to 30 fps. Modes read while you press Start are read again once the capture has opened the camera (on Windows once it stops), so the list still shows the camera's modes. When none of the modes carries temperature data, as with the built-in FaceTime camera of a Mac, the app says so before Start and chooses an image-only mode. If the modes could not be read and the camera has no video mode of the camera profile, the viewer shows `This camera has no 256 × 384 video mode; it offers …. It is probably not the thermal camera: choose another camera in Source.` Choose the thermal camera in Source (on macOS the TOOLTOP T7 is called `USB Camera`) and press Start again. For a mode marked `· image only` that the camera itself listed (any size other than the camera profile's own modes, such as `1280 × 720 · 30 fps · image only`) the same message ends `Choose another video mode.` instead; choose another mode in Video mode and press Start again. The camera profile's own image-only mode, such as `256 × 192 · 25 fps · image only` of the InfiRay P2 Pro profile (the TOOLTOP T7's 256 × 192), gets the advice to choose another camera, as a mode with temperature data does. Any other end of capture shows `Capture ended (<code>).` with the last lines of ffmpeg's log below it.

If macOS has not given irvis camera access, the camera is still listed in Source. When access was refused, Start shows `macOS does not let irvis use the camera. Allow irvis in System Settings → Privacy & Security → Camera, then press Start again.` When a device management profile or Screen Time blocks the camera, Start shows `macOS does not let apps use the camera on this Mac: a device management profile or Screen Time restricts it. Ask the Mac's administrator.` Otherwise Start works, but if no image comes, the capture stops after 10 s with `The camera sent no image within 10 s.` In a package that has camera access, the message says to choose another camera or reconnect it; in one that may not have it, the message says to allow irvis. When you run irvis from the repository, macOS asks about the app that started it, so the message always says to allow that app, such as Terminal. An app that System Settings does not list under Camera, such as an agent app, cannot be given access; start irvis from Terminal. On Linux and Windows the 10 s message says to choose another camera or reconnect it; on Windows it also points to **Let desktop apps access your camera** in **Settings → Privacy & security → Camera**.

## Install a package

Each version's packages are attached to its GitHub Release at https://github.com/mateuszsikora/irvis/releases. Packages are unsigned: macOS and Windows warn that the developer cannot be verified. Each package carries its own ffmpeg, so no other software is needed; the ffmpeg source tarball, the `build.sh` that built it and the node-usb source package (`usb-<version>.tgz`, which holds the source of the libusb linked into node-usb) are attached to the same release.

- **macOS 13 or later** (`irvis-<version>-mac-arm64.dmg` for Apple silicon, `-mac-x64.dmg` for Intel): open the dmg and drag irvis to Applications. The first start is blocked; open **System Settings → Privacy & Security** and choose **Open Anyway** for irvis. At the first capture macOS asks for camera access with `irvis uses the camera to display and record thermal images.`
- **Windows 10 or later** (x64): run `irvis-<version>-win-x64.exe` and confirm **More info → Run anyway** in SmartScreen, or unpack `irvis-<version>-win-x64.zip` and run `irvis.exe`.
- **Linux** (x64): install the deb with `sudo apt install ./irvis-<version>-linux-amd64.deb`, which also installs the udev rule that lets you send camera commands without root; plug the camera in again afterwards. The AppImage runs after `chmod +x` where FUSE 2 is installed (`sudo apt install libfuse2t64` on Ubuntu 24.04, `libfuse2` on 22.04); without it, start it with `APPIMAGE_EXTRACT_AND_RUN=1`. Where AppArmor restricts unprivileged user namespaces (Ubuntu 24.04 and later), the Chromium sandbox of an AppImage may not start; then add `--no-sandbox` to the command, or use the deb, which installs a sandbox helper that works there. The AppImage cannot install the udev rule. Extract and install it yourself, then plug the camera in again:

  ```sh
  ./irvis-<version>-linux-x86_64.AppImage --appimage-extract resources/60-irvis.rules
  sudo install -m 644 squashfs-root/resources/60-irvis.rules /etc/udev/rules.d/60-irvis.rules
  sudo udevadm control --reload-rules
  rm -r squashfs-root
  ```

## Update irvis

A package checks GitHub for a newer release 10 seconds after it starts and every 6 hours while it runs. When there is one, irvis shows `irvis <version> is available`:

- **Windows (installer), Linux (AppImage or deb):** **Download and install** downloads the new version, with its progress on the taskbar icon, and then offers **Restart now** or **Later**. **Restart now** stops a capture in progress, installs the update and starts irvis again; with **Later**, irvis installs it when you quit. The deb asks for your password while it installs.
- **macOS and the Windows zip:** **Download** opens the new version in your browser (on macOS the dmg for your Mac, on Windows the release page). Install it as you installed this one; on macOS, drag the new irvis to Applications and replace the old one; macOS blocks its first start again until you choose **Open Anyway** ([Install a package](#install-a-package)). irvis cannot update itself on macOS while its packages are not signed by an Apple developer account.

**Later** asks again at the next check; **Skip this version** stops asking about that version, but not about a newer one. To check at once, choose **Check for Updates…** in the **irvis** menu on macOS or the **Help** menu on Windows and Linux; it also offers a version you skipped. Turn off **Check for Updates Automatically** in the same menu to stop the checks; irvis then contacts GitHub only when you choose **Check for Updates…**. The choice is kept in `updates.json` in the app's data directory ([Where recordings and photos are kept](#where-recordings-and-photos-are-kept)).

Only published, non-prerelease versions are offered. Version 0.1.0 cannot check for updates; install the next version by hand once.

## Use your own ffmpeg

Set `IRVIS_FFMPEG` to an ffmpeg executable to use it instead of the bundled one, for example when a package was published without ffmpeg because its build failed on that system. Such a package shows `This irvis package has no ffmpeg. Install ffmpeg and start irvis with IRVIS_FFMPEG set to its path.` when it finds none on PATH. Start irvis from a terminal with the variable set:

- macOS: `IRVIS_FFMPEG=/opt/homebrew/bin/ffmpeg /Applications/irvis.app/Contents/MacOS/irvis`
- Linux: `IRVIS_FFMPEG=/usr/bin/ffmpeg irvis` (deb) or `IRVIS_FFMPEG=/usr/bin/ffmpeg ./irvis-<version>-linux-x86_64.AppImage`
- Windows (PowerShell): `$env:IRVIS_FFMPEG = 'C:\ffmpeg\bin\ffmpeg.exe'; & "$env:LOCALAPPDATA\Programs\irvis\irvis.exe"`

Any ffmpeg with the AVFoundation (macOS), V4L2 (Linux) or DirectShow (Windows) input and the rawvideo encoder works. A wrong path shows `IRVIS_FFMPEG=<path> is not an executable file`. If the package's own ffmpeg has lost its executable permission, irvis shows `The ffmpeg of this irvis package (<path>) is not an executable file. Reinstall irvis, or start it with IRVIS_FFMPEG set to another ffmpeg.`

## See also

[Owner procedure and findings](../findings/m3.md), [technical details](desktop-technical.md).
