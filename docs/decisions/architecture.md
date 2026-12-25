# Decisions: architecture

Why irvis is shaped as it is: packages, interfaces, camera profiles, the recording format, hosting and the ffmpeg build. These decisions were made before the code that implements them: each one names the issues that implement it, and until those are merged it describes the intended design, not existing code. The [roadmap](../roadmap.md) holds the plan. How to add a decision: [documentation guide](../guides/documentation.md#decisions).

## The code lives in an npm workspaces monorepo

Status: decided (#3)

Implemented in #5, and each package in the issue that gives it its first code.

One repository holds the core, the UI, the backends, the two apps and the tools, so that a change to an interface and to every user of it lands in one pull request. The planned layout:

| Path | What it holds |
| --- | --- |
| `packages/core` | Pure TypeScript: types, camera registry and profiles (`src/cameras/`), decoders, reconstruction, analysis, palettes, corrections, the `.irvis` codec, PNG and CSV export |
| `packages/ui` | The React viewer |
| `packages/media` | Browser-only code: MP4 export through WebCodecs, `ByteSink` and `ByteSource` for OPFS and `File` |
| `packages/backend-browser` | `getUserMedia`, `MediaStreamTrackProcessor`, the reconstruction Worker |
| `packages/backend-electron` | The renderer side of the desktop backend: an IPC client implementing `CameraBackend`, `ByteSink` and `ByteSource` over the preload API, without importing `electron` |
| `packages/backend-replay` | Playback of `.irvis` files and fixtures |
| `apps/web` | The only UI build, published on GitHub Pages and loaded by Electron; it picks the backends and storage at runtime |
| `apps/desktop` | Electron main process (ffmpeg, node-usb, the file writes and reads behind the IPC `ByteSink` and `ByteSource`) and preload |
| `tools/capture-cli` | Node tool for the hardware spikes |
| `fixtures/<camera-id>/` | Short series of real frames for tests |

Packages appear in the pull request that gives them their first real code, together with their rule in the documentation contract, not as empty stubs.

**Rejected:** pnpm workspaces, because they add a tool that every contributor and CI has to install, and npm workspaces cover what the repository needs. **Rejected:** separate repositories per package, because interface changes would need coordinated releases.

## Interfaces live in core as types, and apps inject the backends

Status: decided (#3)

Implemented in #5 (types), #10 (`backend-electron` without `electron` imports), #17 (minimal `backend-replay`), #19 (`Player`, `ByteSink` and `ByteSource` implementations), #20.

`CameraBackend`, `Player`, `RawFrame`, `ThermalFrame`, `CameraProfile`, `ByteSink` and `ByteSource` are types in `packages/core`. Dependencies point one way:

```
core <- media <- ui <- apps/web
core <- media <-------- apps/web
core <- backend-* <---- apps/web
```

`ui` imports `core`, and `media` only for the MP4 export; it never imports a backend package, and it sees backends and storage only through the core interfaces. The renderer, in the browser and in Electron alike, runs only the `apps/web` bundle, so `apps/web` wires the concrete backends and the `ByteSink` and `ByteSource` implementations into the UI at runtime: without the preload API, `backend-browser` and the OPFS and `File` implementations from `media`; with it, `backend-electron` and its IPC `ByteSink` and `ByteSource`. The app, not the UI, decides where a recording goes, and the UI works the same over a camera, a browser stream or a recording.

`apps/desktop` (the main process and the preload) serves the other end: ffmpeg, node-usb, and the file writes and reads with `fs` behind the IPC `ByteSink` and `ByteSource`, limited to the app's recordings directory, so that a read over IPC never becomes a read of an arbitrary path. `backend-electron` ends up in the bundle that GitHub Pages serves too, so it never imports `electron`: it uses only the API that the preload exposes through `contextBridge`, and ESLint forbids the import.

Changes against the interfaces in the specification:

- `CameraBackend.id` is `'browser' | 'electron' | 'replay'`.
- `RawFrame` gains a third variant `{ kind: 'thermal'; frame: ThermalFrame }` for sources that already hold temperatures, such as a recording.
- `Player` (seek, pause, rate, a view-state stream) is a separate interface that `backend-replay` implements next to `CameraBackend`.
- `ByteSink` (append, flush, close) and `ByteSource` (size, read at an offset) return promises, because `File` and IPC are asynchronous. The `.irvis` codec and `backend-replay` see only these types; `media` implements them for OPFS and `File`, the Electron IPC client for files written by the main process. Writes over IPC have a bounded queue, so a slow disk does not grow memory.

Every backend declares `capabilities` (`exactRaw`, `deviceControl`, `concurrentWith`), and the UI offers only what they allow.

**Rejected:** the UI importing the backends directly, because the UI would then choose the backend and the storage itself, and the replay path and component tests would need special cases.

## One UI build serves the web and the desktop app

Status: decided (#3)

Implemented in #10 (the `app://` scheme and window settings), #17.

The specification asks for one UI build in both environments. `apps/web` is built once by Vite with a relative `base` (`'./'` since #54, `'/'` before); GitHub Pages serves it under `/irvis/`, and Electron loads the same files. The backend is chosen at runtime: a preload API present means Electron, otherwise the browser.

Electron serves the build through its own scheme, `app://irvis/`, registered with `protocol.registerSchemesAsPrivileged` as `standard`, `secure`, `supportFetchAPI` and `stream`, and answered by `protocol.handle` from the packaged `apps/web/dist`. The origin is stable, the page is a secure context, module Workers and localStorage behave as in a browser, and `stream` lets a `<video>` play the MP4 export preview. The window CSP lists `app:` where needed. The #10 Playwright experiment passed module Workers, same-origin fetch, localStorage and video both with and without `corsEnabled` on macOS; the privilege remains disabled by default. `IRVIS_TEST_CORS=1` enables it for regression experiments. See [M3 findings](../findings/m3.md). Windows run with `contextIsolation: true`, `sandbox: true` and `nodeIntegration: false`; the preload exposes only frames, the device list and a device's video modes, the commands on the profile's allow-list, and file writes and reads (the IPC `ByteSink` and `ByteSource`) in the recordings directory.

**Rejected:** `file://`, because it gives a `null` origin and blocks module Workers (and, with the `base: '/'` of the time, needed another base). **Rejected:** loading the published web version's URL, for security and for offline use. **Rejected:** two builds with different backends compiled in, because the specification asks for one.

## Core uses only APIs that browsers and Node share

Status: decided (#3)

Implemented in #5.

Core runs in the browser, in Workers, in Electron and in Node (tests, `capture-cli`). Its `tsconfig` has `lib: ["ES2022"]` and `types: []`, so DOM and Node APIs do not compile. An `env.d.ts` declares the short list of APIs that exist everywhere: `TextEncoder`, `TextDecoder`, `console`. Adding to that list is a decision. `CompressionStream`, `crypto`, `WebAssembly` and the DOM are not available in core: deflate comes from `fflate` (MIT, synchronous functions only), CRC32 is our own code, and WASM, if the reconstruction needs it, goes into a separate package. ESLint `no-restricted-imports` lets core import only its own files (relative paths) and `fflate`, which keeps out `node:*`, `@irvis/ui`, `@irvis/backend-*`, `@irvis/media` and every package another workspace's dependencies put into the root `node_modules`; tests next to the code may also import `vitest`. A test checks the dependencies in every package's `package.json`.

**Rejected:** the DOM library in core, because then core code would silently use browser-only APIs that fail in Node.

## Measurement code uses only correctly rounded arithmetic

Status: decided (#3)

Implemented in #5 (the ESLint rule), #8, #12, #13, #21 (the parity test).

ECMAScript requires `+`, `-`, `*`, `/` and `Math.sqrt` to be correctly rounded, but lets engines approximate `Math.pow`, `**`, `Math.exp`, `Math.log`, `Math.hypot`, `Math.cbrt`, the trigonometric functions and others. V8 and JavaScriptCore use different implementations, so a reading that goes through them can differ in the last bit between Chrome and Safari, and an exact comparison of readings across engines would fail.

In `packages/core/src/{analysis,corrections,cameras,irvis,reconstruction}/**` an ESLint rule allows only these members of `Math`: the functions `abs`, `min`, `max`, `floor`, `ceil`, `round`, `trunc`, `sign`, `sqrt`, `fround`, `imul`, `clz32`, and the constants `PI`, `E`, `SQRT2`, `SQRT1_2`, `LN2`, `LN10`, `LOG2E`, `LOG10E`. It also forbids `**` and access to `Math` through a variable or a computed name. T⁴ in the emissivity correction is computed by multiplication, the fourth root as `sqrt(sqrt(x))`. Readings are then bit-identical in every engine, and the parity test compares them exactly. An exception, such as a camera whose conversion follows the Planck curve, needs its own decision, and the parity test compares those values with a tolerance.

The reconstruction from I420/NV12 (`packages/core/src/reconstruction/`) is inside the rule too. Its output is approximate by nature and is judged by metrics against the exact path, but what it needs (the √|Δ| cost, medians, isotonic regression, R²) fits in the allowed functions, and its output is then the same in every engine. An unavoidable exception in any of these directories is an `eslint-disable` comment that names the rules it disables and the decision allowing it; a test, not ESLint, checks that, because an ESLint directive can silence the rule that would check it.

**Rejected:** comparing readings after rounding to the display precision, because values near a rounding boundary still flip. **Rejected:** a list of forbidden functions, because it lets through every approximated function nobody thought of.

## Emissivity is corrected with the fourth-power law and a reflected temperature

Status: decided (#13)

The sensor receives the radiation of the object and the radiation of the surroundings that the object reflects, and the camera reports it as the temperature of a black body. With temperatures in kelvin and radiation proportional to T⁴ (Stefan–Boltzmann), a reading T_m of an object with emissivity ε that reflects surroundings at R gives the object's temperature as

T⁴ = (T_m⁴ − (1 − ε)·R⁴) / ε

`temperatureCorrection` in `packages/core/src/corrections/emissivity.ts` computes T⁴ by multiplication (`x * x` squared) and the fourth root as `Math.sqrt(Math.sqrt(x))`, so the result is the same in every engine ([why](#measurement-code-uses-only-correctly-rounded-arithmetic)). The temperature offset is added after the emissivity correction, as kelvin, so it shifts the corrected reading by the same amount in °C and °F and does not depend on ε. For a camera that applies nothing itself, emissivity 1 changes nothing, whatever the reflected temperature. A reading at or below 0 K, and one whose T⁴ would come out at or below 0 (the object would be colder than its reflection allows), has no temperature (NaN), like a raw value outside a lookup table.

A real sensor sees a band, not every wavelength, and in the band the radiation grows faster than T⁴ near room temperature. Compared with the Planck radiation integrated over 8–14 µm, a band assumed here because it is typical for these sensors (computed numerically with a bisection on the band integral, not in the repository), the T⁴ law gives for a reflected temperature of 20 °C:

| ε | Reading | T⁴ law | 8–14 µm band | Difference |
| --- | --- | --- | --- | --- |
| 0.95 | 35 °C | 35.73 °C | 35.74 °C | −0.01 K |
| 0.95 | 60 °C | 61.74 °C | 61.80 °C | −0.06 K |
| 0.95 | 100 °C | 103.00 °C | 103.26 °C | −0.26 K |
| 0.8 | 60 °C | 68.04 °C | 68.34 °C | −0.30 K |
| 0.5 | 60 °C | 89.27 °C | 90.99 °C | −1.72 K |
| 0.95 | 300 °C | 306.90 °C | 310.01 °C | −3.11 K |
| 0.5 | 300 °C | 402.54 °C | 470.67 °C | −68.14 K |

For ε of 0.8 and more and objects up to 100 °C the difference stays within 0.3 K, well inside the ±2 °C accuracy these cameras are sold with; for low emissivity at high temperatures the T⁴ law underestimates by kelvins. TODO(owner): the P2 Pro's spectral band from its datasheet, and whether the vendor's app agrees with these numbers.

**Rejected:** the Planck band integral, because it needs `Math.exp`, which engines may approximate, and the camera's spectral response, which nobody has measured. **Rejected:** dividing the reading in kelvin by ε^¼ without the reflected term, because it treats the surroundings as 0 K: for ε = 0.95, a reading of 35 °C and surroundings at 20 °C it gives 39.0 °C instead of 35.7 °C. **Postponed:** the atmosphere (distance, humidity, transmission), which #13 does not ask for; the P2 Pro keeps a distance and a transmission among its TPD parameters, and if #7 shows that the camera applies them itself, they belong to the same relative correction. **Postponed:** a band-radiance table in the profile (data, evaluated with table lookups and interpolation, so still the same in every engine) if a measurement shows that the T⁴ law is not good enough for a camera.

## The software correction works relative to what the camera applied

Status: decided (#13)

If the camera applies an emissivity ε_c and a reflected temperature R_c to its raw values itself, as the P2 Pro may do with its TPD parameters (#7 measures it), correcting its readings with the user's ε would apply emissivity twice. `temperatureCorrection` therefore first undoes the camera's correction, W = ε_c·T_c⁴ + (1 − ε_c)·R_c⁴, which is what a sensor without it would have reported, and then applies the user's: T⁴ = (W − (1 − ε)·R⁴) / ε. Both steps are one formula, T⁴ = a·T_c⁴ + b. When the user's ε and R are the same numbers as the camera's, the reading is returned unchanged, so a camera that applies the same correction as the user is not touched at all. `settingsFromCamera` starts the user's settings from the camera's, so that nothing changes until the user does; `DEFAULT_CORRECTION` (ε 1) would undo the camera's correction instead. The comparison is exact, not within a tolerance: a value that differs in the last bit goes through the formula, which moves the reading by about 1e-13 K, far below anything shown, and a tolerance would only move the edge somewhere else.

What the camera applied is read from the frame's `CameraStateSnapshot`, not from the profile, because a `.irvis` chunk stores the snapshot and a recording has to be readable without the profile. The two state field ids `emissivity` and `reflected-temperature` are reserved for this: a profile may only use them for settings the camera applies to the raw values (`affects: 'data'`), and `validateProfile` checks that they come together with the right kind and unit. A state without them means the camera applies nothing (ε_c = 1). In the browser, where the camera state cannot be read, the snapshot holds what the user declared or the profile's defaults, so the same path covers both.

**Rejected:** assuming the camera applies nothing, because if #7 shows that it does, every reading corrected in software would be wrong, and recordings made before the fix could not be corrected later. **Rejected:** a flag in the profile saying that the camera applies emissivity, because a recording stores only the snapshot, so a file would depend on the profile to be read correctly. **Rejected:** a separate field in the `.irvis` chunk record, because the snapshot already holds the camera's settings and two places for one fact can disagree.

## Alarms and isotherms skip uncertain pixels

Status: decided (#13)

Threshold alarms and isotherms work on corrected readings (emissivity, reflected temperature and offset applied), because those are the numbers the user sees and sets thresholds against. A pixel whose `uncertain` value is not 0 never turns an alarm on and is never painted in an isotherm colour, and neither is a pixel without a temperature. A pixel has no temperature when its reading is not finite: NaN, which `correctFrame` gives at or below 0 K, or ±Infinity, which it never gives but a `CelsiusImage` built by hand can hold. Alarms, isotherms and the measurements of `packages/core/src/analysis/` use this one definition (`Number.isFinite`), so they never disagree about a pixel. The reconstruction marks a pixel uncertain when it could not recover the raw value, so the value can be off by kelvins; an alarm turned on by such a pixel, or a hot spot painted where there is none, is worse than missing one pixel. The measurements of #12 skip them the same way: min and max, the point, line and area readings, the histogram and the automatic palette range (`packages/core/src/analysis/measurements.ts`, `render.ts`), so the viewer never puts a min or max marker on an uncertain pixel and one wrong pixel cannot stretch the range. The palette still colours an uncertain pixel by its value, because the viewer can mark it with its overlay and a hole in the image would hide more than it shows.

An alarm that is on stays on until the hottest (for the high alarm) or coldest (for the low one) pixel is more than a hysteresis past the threshold on the other side, 0.5 K by default, because sensor noise around the threshold would otherwise switch it about every frame. Bounds are included: a pixel exactly at the threshold turns it on, and an isotherm includes both ends of its band.

**Rejected:** alarms and isotherms on uncorrected readings, because the user's threshold would then mean another temperature than the one shown. **Rejected:** no hysteresis, because an alarm sound that switches 25 times a second at the threshold is useless. **Postponed:** alarms over an area instead of the whole frame, until several areas exist (#18).

## Palettes are 256-colour ramps defined by stops

Status: decided (#12)

Each palette is a list of colour stops at indexes from 0 to 255 (`packages/core/src/analysis/palettes.ts`), and core builds a 256-entry RGB table from them when it loads: between two stops each channel goes linearly from one colour to the other and is rounded with `Math.round`. Every step is integer arithmetic or correctly rounded, so every engine builds the same bytes, and a test pins hashes of the tables. A reading v in a range from min to max gets entry floor((v − min) × 256 / (max − min)), clamped to 0 and 255, so the range is split into 256 equal steps and its top reading is the hottest colour. A pixel without a temperature (a reading that is not finite: NaN, or ±Infinity in an image built by hand) is transparent black in the RGBA image, so it shows the viewer's background instead of a colour that would read as a temperature; the measurements skip it the same way.

The automatic range runs from the coldest to the hottest counted pixel of the frame, without a margin and without smoothing over time; a frame whose counted pixels all read the same gets 1 K centred on that reading (`FLAT_RANGE_SPAN`). Smoothing the range between frames, if the viewer needs it against flicker, belongs to the viewer (#17), which knows the frame rate.

The stops of the first six palettes (Iron, White Hot, Black Hot, Rainbow, Red Hot, Cold Blue) are irvis's own, chosen so that every palette but Rainbow and Black Hot gets brighter with temperature and Black Hot darker; they are not copied from the vendor's app or another product. TODO(owner): compare them with the vendor app's palettes in the screenshots of #11, in particular what "Red Hot" and "Cold Blue" mean there (a colour ramp, as here, or a grey image with only the hottest or coldest part in colour).

**Rejected:** tables of 256 literal colours in the source, because stops are short enough to review and to compare with a screenshot, and a table built from them changes only when a stop does. **Rejected:** palettes as data in the camera profile, because a palette belongs to the viewer, not to a camera. **Rejected:** more than 256 entries, because over a range of 10 K one step is already 0.04 K, finer than the eye tells neighbouring colours apart, and the scale bar shows the same 256 entries.

## Published colour maps are added as stops within one level

Status: decided (#78)

irvis's own coloured palettes were not designed so that equal temperature steps look equal. Iron, Red Hot and Cold Blue do get brighter all the way, but in uneven steps and without regard to colour blindness; Rainbow gets brighter and darker again, so in a greyscale print hot and cold cannot be told apart. Inferno, Magma, Plasma and Viridis were designed to be perceptually uniform, to survive a greyscale print and to be readable with colour blindness, and readers know them from other tools. Turbo is not evenly bright (it is darkest at both ends), but it separates more colours than those four and is a smoother replacement for Rainbow. The five follow the first six in the picker; Iron stays the default, so nothing changes for whoever does not choose them.

The colours come from the original publications, not from a library that repackages them: `colormaps.py` of BIDS/colormap (CC0) and Google's `turbo_colormap.py` (Apache-2.0), at the revisions in `NOTICE`. They keep the [stop model](#palettes-are-256-colour-ramps-defined-by-stops). For each map the stops are the shortest list of its own entries, rounded to 8 bits, whose interpolated table is within 1 level (of 255) per channel of the published one in every entry: 25 stops for Inferno, 21 for Magma, 18 for Plasma, 20 for Viridis and 35 for Turbo. One level is no more than the difference between rounding and cutting off when the published fractions are turned into bytes. A test compares all 256 entries with the published values, which live beside the tests (`packages/core/test/published-palettes.ts`) and are not shipped.

A file stores the palette by its id, as before, and the format version stays 1: an id that a version of irvis does not know leaves the selected palette in place, so older versions open the new files.

**Rejected:** the published 256-entry tables in the source, because they would be a second palette model for a difference of one level that nobody sees. **Rejected:** hand-picked stops at even distances, because the same limit then takes 48 to 103 stops per map instead of 18 to 35. **Rejected:** replacing Rainbow with Turbo, because files that name `rainbow` would change their look. **Postponed:** custom and imported palettes and a diverging palette.

## The UI is written in React

Status: decided (#3)

Implemented in #5 (the placeholder page of `apps/web` and its component tests), #17.

The viewer has many panels, settings and measurement overlays. Bundle size does not matter for a desktop app and a static site. What matters is the ecosystem (components, testing tools) and that the people and agents working on the code know it well. Camera frames at 25 per second bypass the React render cycle: the canvas is drawn directly from an external store, and numeric readouts update about five times a second.

**Rejected:** Preact, because its compatibility layer has edge cases and saving about 40 KB buys nothing here. **Rejected:** no framework, because the amount of UI state would end in a hand-written framework.

## The UI uses simple English only

Status: decided (#17)

Implemented in #17 (planned viewer scope).

The owner narrowed the scope on 16 November 2026: people finding irvis on GitHub can use a simple English interface. Use short, clear English labels and messages. A language selector, translation catalogues, localization infrastructure and a Polish skeleton are out of scope. The vendor app's language options remain in the Android audit as observed evidence, not parity requirements.

**Rejected:** preparing i18n and a Polish skeleton in the viewer shell, because the owner does not need translations and the additional work does not serve the intended audience.

## Workspace packages are consumed as TypeScript source

Status: decided (#5)

A package's `exports` point at its TypeScript source (`./src/index.ts`), and there is no build step per package. Vite bundles the source into `apps/web`, Vitest transpiles it in tests, and Node 26 runs it directly with type stripping, which `tools/capture-cli` and the Electron main process need. Two settings make the last one work: relative imports carry their extension (`./frames.ts`, `allowImportingTsExtensions`), because Node does not guess extensions, and `erasableSyntaxOnly` forbids `enum`, `namespace` and constructor parameter properties, which Node cannot strip. `tsc --build` only checks the code; core's library project emits declarations into `node_modules/.tsbuild/`, so that `apps/web` type-checks against core's API under its own `lib` without core's `env.d.ts`.

**Rejected:** compiling every package to `dist/` and exporting the JavaScript, because every change then needs a rebuild in dependency order, a stale `dist/` silently runs old code, and the packages are never published to npm. **Rejected:** extensionless imports, because Node cannot resolve them without a loader or a bundler.

## TypeScript stays on 6.0 until typescript-eslint supports 7

Status: decided (#5)

TypeScript 7.0.2, the native compiler, was the latest release when the toolchain was set up (November 2026), but typescript-eslint 8.72.2 accepts only `typescript` `>=4.8.4 <6.1.0`. Type-aware lint rules matter here: `no-floating-promises` catches a forgotten `await` on `ByteSink.append`, which would lose recording data without an error. The root `package.json` therefore pins `typescript` to `~6.0.3`. Move to 7 when typescript-eslint supports it.

**Rejected:** TypeScript 7 with ESLint rules that need no type information, because the rules that catch asynchronous mistakes are exactly the type-aware ones. **Rejected:** TypeScript 7 for `tsc` and 6.0 for ESLint side by side, because the two compilers would disagree on some code and nobody would know which one is right.

## Frames and state in core are subscriptions

Status: decided (#5)

Core has no `EventTarget`, `ReadableStream` or timers ([its APIs](#core-uses-only-apis-that-browsers-and-node-share)), so the types say how values over time are delivered without them: `Subscribable<T>` (`subscribe`, taking a listener and returning an `Unsubscribe`) for camera frames, and `Store<T>`, which adds `getSnapshot`, for state such as `Player.viewState`. Both are bound function properties, not methods, so that callers can pass `store.subscribe` and `store.getSnapshot` on their own, as `useSyncExternalStore(store.subscribe, store.getSnapshot)` does, without losing `this` and without typescript-eslint's `unbound-method` error. `Store` has the shape React's `useSyncExternalStore` needs, which is how the UI draws 25 frames a second without going through React state ([React decision](#the-ui-is-written-in-react)). A listener that is too slow makes the backend drop frames, because a live view wants the newest frame, not a queue.

**Rejected:** `AsyncIterable<RawFrame>`, because it queues or blocks frames for a slow consumer, and every consumer needs its own loop. **Rejected:** methods, because every caller would have to wrap them in arrow functions (`(cb) => store.subscribe(cb)`) and an unbound method fails at runtime in a class-based implementation. **Rejected:** `EventTarget` or `ReadableStream` in the types, because core cannot use them and Node and the browser differ in details.

## A camera is a profile, and its conversion is data

Status: decided (#3)

Implemented in #5 (schema and registry), #6 (the first profile), #7 (commands and camera state).

Adding a camera means a new directory `packages/core/src/cameras/<id>/` (`profile.ts` and a `README.md` with the source and confidence of every constant) and one line in the registry in `packages/core/src/cameras/index.ts`, with no change to the UI, the backends or the codec. A profile declares:

| Part | What it says | Who uses it |
| --- | --- | --- |
| Identification | VID/PID, a name pattern, how to choose when cameras share a PID (the T7 and the TC001 both use 0x5830; when unsure, the user chooses) | device selection |
| Video modes | resolution, frame rate, pixel format, whether a command must enable the mode | ffmpeg arguments in Electron, `getUserMedia` constraints in the browser |
| Frame layout | where the temperature data are and how they are packed, declaratively or as a decoder | the decoder; the reconstruction, to know whether 4:2:0 frames can be recovered |
| Conversion | raw to °C as data: linear, polynomial or LUT per gain mode, optional parameters that change every frame (such as the sensor temperature), with source and confidence | analysis, export, every `.irvis` chunk |
| Sensor | NETD, accuracy, temperature ranges | the default recording threshold, the default palette range |
| Camera state | settings the camera keeps that change the data or their meaning; for the P2 Pro: gain, the TPD parameters (emissivity, reflected temperature, distance and others), the palette of the upper half, the sensor temperature | Electron reads them at connect, after every command, and the sensor temperature about once a second; the browser uses what the user declares |
| Commands | NUC, gain and others with their transport (vendor control transfer or UVC extension unit), codes, parameters and confidence | Electron; the UI builds its controls from this list |

The conversion is data, not the `toCelsius(raw, mode)` function of the specification, so that a `.irvis` file can be read without the profile. A test suite runs against every registered profile: decoding its fixtures, plausible temperatures, `.irvis` round trip, commands that match the schema.

The browser cannot read the camera state. It assumes high gain and factory settings, says so ("camera mode unknown, readings assume high gain") until the user confirms or declares the mode as a software setting, and warns when the data look inconsistent. If the camera applies emissivity to the raw data itself, the software correction works relative to the camera state and never applies emissivity twice ([how](#the-software-correction-works-relative-to-what-the-camera-applied)).

**Rejected:** fixed dimensions and a conversion function in the profile, as in the specification, because the next camera would need code changes outside its directory and recordings would depend on code.

## Loading camera profiles from files at runtime

Status: postponed (#3)

Profiles are compiled into the app, so a new camera is a pull request with its fixtures and tests. Loading a profile from a file without rebuilding the app is postponed until someone needs it; it would need a data-only profile format and a trust model for files from strangers.

## Recordings are .irvis files and MP4 is an export

Status: decided (#3)

Implemented in #14 (format and codec), #15 (the PNG photo), #16 (measurements, v1 frozen), #19 (recording, playback, MP4 export).

A recording keeps the temperature of every pixel in every frame, so that measurements, palette and range can change after the fact. A video file keeps a coloured picture; temperatures cannot be read back from it. A recording therefore writes only a `.irvis` file, and MP4 is an export from it, with palette, range, units, overlays and upscaling chosen at export time (by default, as seen live). A snapshot is a `.irvis` file with one frame, and the PNG photo embeds that one-frame `.irvis` in a private ancillary chunk, so there is one temperature format and irvis opens both files the same way. (The PNG photo was dropped later: a photo is the snapshot itself, and PNG is an export like MP4; see [the later decision](#a-photo-is-an-irvis-snapshot-and-measurements-are-drawn-over-the-picture).) The format specification is [irvis-format.md](../irvis-format.md), with a version number.

The codec works like a video codec, with a guaranteed error bound: a keyframe about every 10 seconds and after every gain or camera-state change and every detected NUC; 8×8 blocks predicted from the previous decoded frame; per block the encoder picks the cheapest of skip (every pixel within the threshold), resend the block towards a temporally denoised value, or send only the pixels outside the threshold; an escape code for large residuals; deflate at the end. For every pixel and frame, |measured − stored| ≤ T. The threshold T comes from the camera profile (a multiple of the sensor noise, NETD, not of its accuracy: noise sets which detail is real), can be set per file before recording, and T = 0 is lossless. A file can be re-encoded to a larger threshold, never to a smaller one.

Estimates from a simulation on synthetic data (256×192 at 25 fps, random noise σ = 2.5 raw units ≈ 0.04 °C, deflate level 9, 50 frames extrapolated to a minute), to be replaced by measurements on real frames:

| Variant | Static scene | Moving hand |
| --- | --- | --- |
| Uncompressed | 147 MB/min | 147 MB/min |
| T = 0.125 °C, whole blocks only | 4.2 MB/min | 8.3 MB/min |
| T = 0.125 °C, only pixels outside T | 2.4 MB/min | 5.5 MB/min |
| T = 0.25 °C, whole blocks only | 0.28 MB/min | 3.3 MB/min |
| T = 0.25 °C, only pixels outside T | 0.81 MB/min | 3.0 MB/min |
| H.264 video of the same scene | about 0.1 MB/min | about 0.1 MB/min |

Neither block mode wins everywhere, which is why the encoder chooses per block. The simulation has no drift, dead pixels or shutter events. The TypeScript benchmark that replaces the simulation, and its first results on synthetic data, are in the [specification](../irvis-format.md#benchmark).

Writing survives crashes: Electron writes with `fs` in the main process and syncs about every second; the browser writes to OPFS through `createSyncAccessHandle()` in a Worker, flushes about every second, asks for persistent storage and checks the free space first, and offers to recover unfinished recordings at start. A crash, an unplugged camera or a closed tab loses at most about one second. MP4 export uses WebCodecs and an existing muxer, without ffmpeg.

**Rejected:** recording MP4 next to `.irvis`, because the data would be stored twice and the palette fixed in advance. **Rejected:** storing in `.irvis` only the correction to the decoded MP4, because in simulation it saved 0–20% (and lost at T = 0.125 °C), while tying `.irvis` to a bit-exact copy of one MP4 in greyscale without a palette; re-encoding the video, as messengers do, would destroy the data. **Rejected:** a lossless default, because the sensor noise makes lossless data about 38 MB/min.

## The .irvis codec stores values near a denoised estimate

Status: decided (#14)

Issue #14 lists three block modes: skip, resend the block towards a temporally denoised value, and send a mask with only the pixels outside T. The encoder has all three, and the frame body stores a quantised residual for every value it sends, keyframes included. Every value it sends lies within h = ⌊T/4⌋ of a target, and the target is the per-pixel denoised estimate clamped to within T − h of the measured value, so |measured − stored| ≤ T still holds ([how](../irvis-format.md#how-irvis-encodes)). Values therefore land near the noise-free level of the pixel, and the next frame's noise rarely takes them outside T, so the blocks of a still scene stay skipped.

On the benchmark's synthetic scenes ([results](../irvis-format.md#benchmark)), the alternative of storing each sent value at the nearest point within T of the measured one (step 2T + 1) took 8.31 MB/min for a static scene at T = 8 raw and 4.56 MB/min at T = 16, against 1.05 and 0.11 MB/min now, because its values sit anywhere in ±T and half of them fall out with the next frame's noise. Coding the targets exactly (h = 0) took 7.05 and 5.03 MB/min for the moving hand at T = 8 and 16, against 4.72 and 2.72. The quantiser step is stored in each chunk record, so the encoder's settings (h, the weight of the estimate, the choice between the modes) can change without a format change; #16 measures them on real frames and retains the defaults.

**Rejected:** quantising around the measured value with step 2T + 1, for the sizes above. **Rejected:** coding every sent value exactly (h = 0), for the sizes above.

## Each .irvis frame is a record of its own, deflated alone

Status: decided (#14)

A frame record carries its own length and CRC-32, and its body is deflated on its own. A file cut anywhere is then readable up to the last whole frame; a damaged byte costs the rest of its chunk when the index is intact and everything after it when the file has to be scanned, and nothing before it; and a writer appends a frame with one `ByteSink.append` and needs no state from the deflate of earlier frames. The 9 bytes of framing and the few bytes of a fresh deflate block cost about 0.4 KB/s at 25 fps, which is under 0.03 MB/min.

**Rejected:** one deflate stream per chunk with a sync flush after every frame, because a reader would need streaming inflate across records and a damaged record would break the rest of the chunk's stream; whether the shared history would compress better is not measured (future experiment if the deflate share of the files matters). **Rejected:** a CRC per chunk only, because a crash would lose up to 10 s instead of about 1 s.

## .irvis metadata is JSON and frame data are binary

Status: decided (#14)

The header, the chunk records and the view-state records are JSON objects inside CRC-checked records; frame records and the index are binary. Metadata are written once per file, once per chunk (about every 10 s) or when the user changes a setting, so their size does not matter, and JSON keeps them readable with any tool, holds the profile's `Conversion` and `CameraStateSnapshot` as they are, and takes a new field without a new parser. Frames are 25 a second, so they are binary.

**Rejected:** a binary header, because every field added before v1 is frozen would need its own encoding. **Rejected:** JSON for the index, because a one-hour file has 90 000 entries.

## The .irvis threshold is in raw units

Status: decided (#14)

T is an integer number of raw sensor units, and the guarantee is |measured raw − stored raw| ≤ T, checked exactly in integers. A file can hold chunks with different conversions (a gain change), and a conversion can be a polynomial or a table, so one temperature bound would mean different raw bounds in different places and could not be met exactly. The UI converts a bound in kelvin to raw units with the profile's conversion, as the benchmark does with 1/64 K per unit for the P2 Pro.

**Rejected:** T in kelvin in the header, because the codec would then work with a bound that holds only approximately for non-linear conversions.

## Camera profiles carry a version

Status: decided (#14)

`CameraProfile.version` is a positive integer that a profile raises whenever a constant that changes readings changes, and every `.irvis` header records the profile's id and version. A recording keeps its own conversion and needs no profile to be read, but the version tells later which constants it was made with, for example when a conversion is corrected after a measurement.

**Rejected:** recording only the profile id, because a corrected conversion would be indistinguishable from the old one. **Rejected:** a content hash of the profile, because it changes with every edit that changes no reading, such as a corrected source link.

## Motion compensation in .irvis is postponed

Status: superseded (#16)

V1 is frozen without motion vectors; see [the replacement decision](#version-1-freezes-without-motion-vectors).

Predicting a block from a shifted block of the previous frame would help a moving camera or a moving object, but whether it pays off depends on real frames: their noise, how often the camera moves, and how much of a block motion compensation could match within T. Issue #14 asks to decide after measurements on real frames, which come with the fixtures in #16. Version 1 has no motion vectors; adding them needs a new block mode or a new format version.

## The web version is hosted on Netlify and goes to production from release

Status: superseded (#54)

Implemented in #5 (`netlify.toml`, "Promote to release"), #24.

The site was never connected, and once the repository was public the web version moved to GitHub Pages; see [the replacement decision](#the-web-version-is-published-on-github-pages-from-published-releases).

GitHub Pages is not available for private repositories on the current plan. Netlify deploys from a private repository and builds a preview for every pull request, which lets the browser path be tried on each change. On the free plan a month has 300 credits and a production deploy costs 15, so about 20 production deploys a month; previews are free ([Netlify pricing](https://www.netlify.com/pricing/), November 2026). Production therefore publishes only from the `release` branch. A manual workflow, "Promote to release", moves it: it checks that the commit is on `main` (`git merge-base --is-ancestor`) and pushes without `--force`, so only reviewed commits reach production and only by fast-forward. Only that job gets `contents: write`. The guarantee is procedural while `release` cannot be protected on this plan: a direct push to `release`, or a run of a changed copy of the workflow from another branch, gets past it (`promote.yml` was removed in #54). The site is public even while the repository is private.

**Rejected:** deploying production on every merge to `main`, because parallel work would use up the credits. **Rejected:** Cloudflare Pages as the first choice; it is the fallback if Netlify's limits or reported deploy blocks get in the way.

## The web version is published on GitHub Pages from published releases

Status: decided (#54)

The repository is public, so GitHub Pages is available to it, and the Netlify site was never connected. `.github/workflows/pages.yml` builds `apps/web` from the tag of a published release that is not a prerelease and publishes it on Pages ([details](../guides/development.md#pages)). Release calls it when such a release is published, and a run by hand publishes a release's tag again. So the web version and the desktop packages of a release come from the same commit, which the `release` branch and "Promote to release" were for; the tag now says which commit that is, so the branch is not needed, and the workflow, `netlify.toml` and the plan for the branch go (the branch was never created). The check that only commits on `main` are published moves into the step "Choose the tag", and the environment `github-pages` limits deployments to `main` and the tags `v*`. Tags have no ruleset, so anyone who can push a tag `v*` can publish from it; as with the `release` branch before, that only published releases reach the site is a rule for contributors. A ruleset for the tags `v*` is postponed while the owner is the only one with write access: publishing a release creates its tag and trying Release with a prerelease deletes one, so the ruleset would need a bypass for admins and would restrict nobody yet. It comes with the first collaborator who can write. The same check of the build under `/irvis/` runs in CI on every pull request, so that an absolute path is caught before a release, whose desktop packages are public by then, fails to publish.

Vite's `base` is relative (`'./'`), so that the same files load under `/irvis/` on Pages, at the root of a custom domain and at the root of `app://irvis/`; the app has no client-side routes, which would need an absolute base. Pages sets no headers of the repository's choosing. The app needs none: it does not use `SharedArrayBuffer`, so it needs no cross-origin isolation (COOP and COEP), and camera access, module Workers and OPFS need only a secure context. A smoke check tries them on the build served under `/irvis/` before it is published and on the published site after.

The site is served at `https://no-plan.dev/irvis/`, because the owner's user site has the custom domain `no-plan.dev`, and it shares that origin, and with it storage and permissions, with the owner's other sites there. That is accepted for now; a domain or subdomain of irvis's own would separate it.

**Rejected:** publishing on every push to `main`, because the web version would then be ahead of the latest release's desktop packages. **Rejected:** "Deploy from a branch" as the Pages source, because the built files would have to be committed to that branch. **Rejected:** deploy previews of pull requests, because a repository has one Pages site and a preview would replace it. **Rejected:** the absolute base `/irvis/` with another base for the desktop app, because there is [one UI build](#one-ui-build-serves-the-web-and-the-desktop-app). **Rejected:** Release starting Pages with `workflow_dispatch` on `main`, which would make the tag rule in the environment unnecessary, because the release's commit would then be built by `main`'s copy of the workflow instead of its own.

## The desktop app ships its own LGPL ffmpeg build

Status: decided (#3)

Implemented in #23.

The desktop app needs ffmpeg only to read raw YUYV bytes from the operating system's camera API (AVFoundation, V4L2, DirectShow) and write them to a pipe. A minimal build with just those inputs, the rawvideo output, no `--enable-gpl` and no codecs is LGPL and a few megabytes. The package carries the LGPL text, the build script is in the repository, and the source tarball goes into each GitHub Release. `IRVIS_FFMPEG` points the app at another ffmpeg, which until the release milestone is the only way: the system ffmpeg.

**Rejected:** `ffmpeg-static`, because its builds are GPL (the sources of the exact binary must be offered), contain codecs covered by patents, and weigh about 70–80 MB per platform. **Rejected:** ffmpeg compiled to WASM, because WASM cannot reach the camera APIs of the operating system, and `getUserMedia` delivers the lossy 4:2:0 frames the exact path exists to avoid.

## The capture tool runs on Node type stripping, without tsx

Status: decided (#6)

Issue #6 asked for `tools/capture-cli` as "Node with tsx". Node 26 runs TypeScript itself by stripping the types, which the [decision on TypeScript source](#workspace-packages-are-consumed-as-typescript-source) already relies on for this tool and which the documentation check uses. `npm run spike:m1` is therefore `node tools/capture-cli/src/cli.ts spike`, and `@irvis/core` is imported as source through the workspace link: Node resolves the link to `packages/core/src/`, outside `node_modules`, where it strips types.

**Rejected:** tsx, because it adds a dependency and a second way of running TypeScript whose transforms (for example `enum`) would accept code that Node, Vitest and `erasableSyntaxOnly` reject.

## Captures keep the camera's bytes with an ffmpeg stream copy

Status: superseded (#6)

The original implementation stream-copied AVFoundation packets to stdout and framecrc. Hardware testing found that YUYV packets could contain 512 trailing allocation bytes beyond the image, shifting every subsequent fixed-size frame. The original packet sizes remain useful evidence, but stdout now packs the pixels.

## Capture output packs pixels without automatic conversion

Status: decided (#6)

Use `-c:v rawvideo -pix_fmt + -fps_mode passthrough -enc_time_base demux` for stdout and retain `-c:v copy` for the framecrc side channel. The rawvideo decoder and encoder remove packet allocation padding while retaining the input pixel format. The single `+` disables automatic pixel conversions ([ffmpeg documentation](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options)); passthrough avoids frame duplication or dropping. Input-format warnings remain necessary: packing an unsupported format does not make it YUYV.

The packet-size check intentionally still reports a mismatch when the original packets are padded. Saved image payloads and source packet sizes answer different questions; a successful normalized capture must not be presented as proof that the original packets were exactly 196608 bytes.

**Rejected:** silently trimming a fixed 512 bytes from every packet, because this observed allocation size is not a camera protocol guarantee. **Rejected:** automatic conversion to `yuyv422`, because it could alter the raw temperature bytes.

## USB spike uses explicit transfer sequences without claiming UVC

Status: decided (#7)

The P2 Pro gain commands carry an initial vendor transfer and ordered `followUp` transfers. The spike checks camera readiness around the sequence; it does not treat the first packet as a complete command. Normal access leaves interfaces unclaimed. Explicit detach and an IOKit DeviceRequest helper are diagnostic alternatives, with separate logs.

Rejected: automatic kernel-driver detachment, because it could interrupt video and would not establish desktop coexistence. Rejected: inventing a NUC opcode or low-gain conversion from another camera model; those remain pending evidence. Experimental state reads retain raw values and errors rather than asserting verified software-correction defaults.

## The USB spike uses node-usb 2.x for unclaimed EP0 transfers

Status: decided (#7)

Use `usb` 2.x, which exports the legacy `getDeviceList` API as well as `webusb.getDevices`. Installed version 3.3.0 exposes only WebUSB and cannot run the implemented unclaimed-control-transfer path. The M1 descriptor probe creates a `WebUSB` instance with explicit allowed IDs (or all devices for an empty list) and automatic driver detachment disabled; M2 uses legacy devices. The default WebUSB singleton does not authorize any device in a fresh process. Integration tests verify the installed exports and exercise the real authorization filter with synthetic discovery results, while transport mocks preserve numeric OUT results.

Rejected: treating TypeScript structural casts and transport mocks as proof of compatibility with a native package. The connected-camera run exposed both the missing export and the different callback result types.

## GitHub Actions use the self-hosted Linux X64 runner

Status: superseded (#56)

Before the repository went public, CI moved to GitHub-hosted runners; see [the replacement decision](#github-actions-use-github-hosted-runners).

Run every job in `ci.yml` and `promote.yml` on `[self-hosted, Linux, X64]`, using the existing runner registered for this repository. Match its platform labels rather than its machine name so a replacement runner can take over without workflow edits. Keep the existing triggers, permissions, timeouts, and verification steps.

**Rejected:** keeping `ubuntu-latest`, because the repository owner wants these workflows to use the already registered self-hosted runner.

## GitHub Actions use GitHub-hosted runners

Status: decided (#56)

Every job in `ci.yml` and `promote.yml` runs on `ubuntu-24.04`, like the jobs of `release.yml` and `desktop.yml`, and the self-hosted runner is removed from the repository. In a public repository a pull request from a fork runs its own copy of the workflow, so a self-hosted runner would execute anyone's code on the owner's machine; it is not ephemeral, so such a job could also leave something behind that later reads the `contents: write` token of "Promote to release". GitHub recommends self-hosted runners only for private repositories, and standard GitHub-hosted runners cost nothing for a public one. The GitHub Actions minutes of the private repository had also run out.

**Rejected:** keeping the self-hosted runner for pushes to `main` and "Promote to release" only, because a fork's pull request can change `runs-on` back to its labels while the runner is registered; requiring approval for fork workflows instead, because one missed review would expose the machine.

## Planar reconstruction preserves the rounded chroma observation

Status: superseded (#75)

Decided in #8. Replaced by [any rule for averaging two chroma rows](#planar-reconstruction-accepts-any-rule-for-averaging-two-chroma-rows).

`reconstructPlanar` enumerates at most 32 high-byte pairs per vertical pair. Both high-byte sums compatible with `(a + b + 1) >> 1` are considered; low bytes are never changed. Smooth, neighbouring-edge and interpolated-gradient proposals keep the search bounded instead of enumerating all 512 possible pairs. Column Viterbi followed by at most four alternating ICM sweeps minimizes square-root differences and a brightness hint cost. This is an approximation: a candidate omitted from the bounded set cannot win.

The hint fits weighted isotonic regression to per-brightness medians of paired-row raw estimates. Median absolute deviations set its tolerance; clipped squared residuals against a median baseline set R². Fewer than 32 samples, fewer than four brightness levels, or R² below 0.7 disables it. Only pairs with brightness difference at most two train the mapping, to reduce edge contamination. Brightness must increase with raw value and the image must be spatially registered; inverted palettes are not supported.

A final local cost margin of at least four marks both pixels confident. This is a heuristic within the candidate set, not proof of exact recovery; large errors can remain confident. Full uncertainty calibration and real browser transfer models need measured fixtures. No browser integration is included here.

## Planar reconstruction accepts any rule for averaging two chroma rows

Status: decided (#75)

In Chrome and Safari on macOS the live image showed scattered pixels exactly 256 raw (4 K at high gain) too cold, clustered where the scene's noise crosses a high byte (for example around 18.85 °C, raw 73 × 256); Electron, reading exact YUYV, showed none. The M3 comparison had the same signature: browser minima 2–3 K below the exact stream, maxima equal. The frames did not follow libyuv's rounded average `(a + b + 1) >> 1`. A truncated average `(a + b) >> 1`, or chroma kept from one row, gives a pair whose high bytes sum to 2c + 1; the rounded model only offered 2c − 1 and 2c, so the nearest candidate was always one high byte lower. Which rule AVFoundation applies was not measured; the symptom matches all three.

`reconstructPlanar` therefore considers the sums 2c − 1, 2c and 2c + 1 for every proposal. With one row kept, the sum is admissible only while the two rows differ by at most one high byte (512 raw, 8 K at high gain); a larger edge inside a pair still has no true candidate. A 2c + 1 pair costs 2 more, so that the rounded model still wins ties on libyuv frames. Three sums fill the candidate list sooner, so it holds 48 instead of 32: at 32, the later edge and gradient proposals were cut off and synthetic accuracy fell.

The improvement was measured on a flat scene. On the ten static-wall fixture frames shifted in steps of 32 raw, without the hint (as in the browser), the rounded model gave 62 309 wrong pixels under truncation and about 25 000 with one row kept, about 70% of them marked confident; the new rule gives none with rounded, truncated, upper-row or lower-row chroma. Scenes with edges gain much less. On the synthetic 64×48 seeds 1–20 without the hint, wrong pixels went from 3 161 to 2 089 (sharp) and from 29 425 to 28 126 (blurred) under truncation, and stayed about the same with one row kept; truncation and single-row chroma remain well behind libyuv rounding there (with the hint and a monotonic image, minimum exactness of a blurred scene is 0.70 under truncation against 0.92 rounded). With libyuv rounding, the worst blurred cases moved slightly (minimum exactness with a monotonic image 0.918 → 0.9176, maximum mean error with a garbage image 8.83 → 8.89 K), and a 2c + 1 pair, always wrong on such input, wins in at most 213 of 1 536 pairs in the worst scene (blurred, garbage image). Not every −4 K error comes from the averaging rule: the M3 desktop trial found five in a simulation with libyuv rounding ([M3](../findings/m3.md#real-camera-electron-results)), and this change does not address them.

The cost of the extra candidates is not settled. Measured here with old and new code interleaved (Apple M2 Pro, Node 26, a machine busy with other work), the median per 256×192 frame without the hint went from 49 to 67–71 ms on the static-wall frames and from 81 to 121 ms on synthetic scenes; another interleaved run measured 66–74 ms before and 72–73 ms after on static-wall. A controlled benchmark is needed before quoting a figure.

Low bytes are never changed. Smooth, neighbouring-edge and interpolated-gradient proposals keep the search bounded instead of enumerating all 512 possible pairs. Column Viterbi followed by at most four alternating ICM sweeps minimizes square-root differences and a brightness hint cost. This is an approximation: a candidate omitted from the bounded set cannot win.

The hint fits weighted isotonic regression to per-brightness medians of paired-row raw estimates. Median absolute deviations set its tolerance; clipped squared residuals against a median baseline set R². Fewer than 32 samples, fewer than four brightness levels, or R² below 0.7 disables it. Only pairs with brightness difference at most two train the mapping, to reduce edge contamination. Brightness must increase with raw value and the image must be spatially registered; inverted palettes are not supported.

A final local cost margin of at least four marks both pixels confident. This is a heuristic within the candidate set, not proof of exact recovery; large errors can remain confident.

**Rejected:** a cost of 0 for 2c + 1 (symmetric) or 1 (both also gave no errors on the shifted static-wall frames, but more wrong pixels with libyuv rounding: 4.31% and 4.20% of the blurred synthetic seeds with a monotonic image, against 4.09% at 2); a cost of 3 (4.04% there, but not measured on static-wall, where 4 already gave 316 errors under truncation, so 2 keeps a margin below the failing value); detecting the rule per stream and narrowing the sums again (no measured browser frames to calibrate it, and a wrong guess brings the artifacts back); hiding uncertain pixels in the viewer (most of the wrong pixels were confident); a candidate set of 32 with three sums only for the smooth proposals (no faster in an interleaved measurement and slightly less accurate).

## Functional test timeouts allow shared runner contention

Status: decided (#8)

Core uses a 60-second per-test and per-hook timeout, matching the existing long-test budget in the documentation checker. CI's shared runner exceeded the default five-second limit in both planar reconstruction and exhaustive `.irvis` recovery, without reporting incorrect values. The timeout guards against hangs; performance remains a separate, non-gating benchmark result.

**Rejected:** shrinking deterministic coverage, weakening assertions or retrying until an idle interval happens to pass. Those approaches hide the scheduling dependency instead of giving functional checks sufficient headroom.

## Browser diagnostics retain native planar bytes and disable brightness hints

Status: decided (#9)

The browser spike copies the full coded rectangle without requesting format conversion and retains plane layouts for offline analysis. It requests exact profile dimensions and exact `resizeMode: none`, rejecting mismatched coded dimensions and RGB frames. A preferred resize mode is insufficient because a browser could satisfy the dimensions through scaling. Unsupported constraints can be ignored; matching dimensions are not proof of unmodified samples. It uses capability detection for main-thread versus worker-only track processors, and reconstructs in the Worker with a bounded processor queue. It reports processed fps separately from the requested camera rate. Brightness hints stay disabled until the camera image is validated.

**Rejected:** canvas readback, which changes thermal bytes into RGB; treating synthetic accuracy or matching statistics as proof of real-camera pixel accuracy.

## PNG photos embed a lossless snapshot by default

Status: superseded (#15)

A photo is an `.irvis` file and a PNG is an export without temperatures; see [the replacement decision](#a-photo-is-an-irvis-snapshot-and-measurements-are-drawn-over-the-picture).

A photo stores one complete .irvis file in the private ancillary PNG chunk
`irVs`. Its lowercase final letter allows image editors to retain thermal
data when editing the visible image. Consequently the visible image is not
authoritative for measurements: the embedded frame is. Export defaults to
threshold 0; callers can explicitly select the existing codec's bounded-loss
options. PNG rendering uses the supplied frame and correction settings.

**Rejected:** a second temperature encoding for PNG, because it would duplicate
the recording codec, conversion metadata and uncertainty handling. CSV uses
one row per pixel with coordinates, Celsius and an uncertainty flag, rather
than a bare matrix that loses uncertainty.

## Recording defaults use twice the static scene noise

Status: decided (#16)

The P2 Pro high-gain profile suggests T = ceil(2 × NETD / (1/64 K)) = 10 raw
units (0.15625 K), using the median temporal population standard deviation
0.07545446351476191 K measured on 256 event-free wall-scene frames on
2026-11-16. Here NETD means a scene-based estimate, not a calibrated sensor
specification. The factor k = 2 trades recording size for a strict per-pixel
bound; it is not a statistical promise that all sensor noise lies within T.
The profile records the unadjusted noise, including common-mode drift. Gain
conversion confidence remains reported. `ProfileConversion.recordingThreshold`
is optional and applies only to that gain; writers still require an explicit
threshold and lossless exports still use zero. The profile version rises to 2.

**Rejected:** using the smaller noise after subtracting each frame's mean,
which removes common-mode variation as well as noise; silently changing the
writer's explicit threshold or the lossless photo default.

## Version 1 freezes without motion vectors

Status: decided (#16)

Version 1 keeps the existing skip, dense and sparse block modes and per-frame
deflate. The real static-wall series verifies the error bound through drift
and frozen sequences; its measurements are in the codec findings. No motion
compensation implementation or moving-camera comparison is claimed. A static
scene does not justify adding motion-vector syntax, search cost and decoder
complexity. Motion compensation remains a possible future-version experiment;
this decision settles its absence from v1, not its general usefulness.

The file layout, record types, frame fields and block syntax are frozen.
The existing view-state field remains an extensible JSON object: readers retain
unknown keys and applications may ignore them. The currently implemented photo
keys are documented; future application keys do not alter the binary format.
A changed binary layout, new record type or frame field requires a version bump.
The committed lossless real-frame file tests backwards decoding independently
of the current writer; encoder tuning may still change within the error bound.

**Rejected:** waiting for every future UI setting before freezing a generic
JSON container, or declaring that a stationary capture proves motion search
cannot improve moving-camera recordings.

## The viewer adapts existing capture APIs and locks an explicit angle

Status: decided (#17)

The shared React viewer consumes CameraBackend subscriptions. The web composition layer adapts the existing browser diagnostic stream and Electron preload capture stream; replay supplies an independent synthetic source. Neither existing capture bridge offers command dispatch, so capability gating keeps hardware controls disabled until that API exists. A source switch closes the prior session.

Desktop/browser orientation lock holds an explicitly selected rotation, since these environments do not share Android's orientation lifecycle. Clear and Smooth use standard browser interpolation; the unknown vendor TisoView algorithm is not reproduced.

**Rejected:** duplicating privileged capture APIs in the UI and claiming vendor-equivalent smoothing without evidence.

## Capture ownership follows the current preload session

Status: decided (#17)

The Electron preload exposes global start and stop operations. The web adapter assigns an owner token per bridge, shared across adapter instances, so closing a late result from a cancelled open cannot stop a newer capture. Frames and asynchronous errors use the same ownership check. Retrying clears the previous capture error before opening. Error state additionally belongs to a keyed source/profile component, whose unmount cleanup invalidates the callback even before an open returns a session. This keeps pending camera errors out of Demo and newly selected profiles, without relying on another Electron capture to supersede the old bridge owner.

**Rejected:** letting every session invoke global stop, which creates a race during Start → Stop → Start. Disabling Start until an old IPC promise settles would avoid overlap in one component but would not cover adapter replacement on source changes.

## Brand marks use outlined SVG letters

Status: decided (#17)

The compact `ir` mark and full `irvis` wordmark share the amber `ir` silhouette and custom outlined letters. The header wordmark adds ivory `vis` directly on the dark app background, without a surrounding capsule, to distinguish infrared (`ir`) from visualization (`vis`) without losing contrast. An enclosed charcoal variant is retained for variable backgrounds. The transparent header version avoids making the brand resemble an interactive button. SVG preserves sharp edges at small UI sizes and avoids installed-font differences. The full mark replaces the separate icon and text in the header; the compact version serves narrow screens and the favicon.

**Rejected:** raster logo assets and live text inside the SVG, because they respectively lose resolution independence and depend on font availability.

## Viewer measurements use image-relative coordinates and explicit host edits

Status: decided (#18)

Objects use percentages of the unrotated thermal image and expose numeric coordinate edits. This supports keyboard movement and rectangle resizing, keeps objects bounded when frame sizes change, and does not assume unverified vendor gestures. Overlays are drawn before rotation and mirroring. Clear-all affects objects only.

Host corrections are explicitly committed and use the existing core relative-camera model. The viewer follows reference limits and a reflected reset of 25 °C rather than changing core's general 20 °C default. Ambient correction stays disabled until a physical model is justified. A one-frame PNG/snapshot loader provides saved-photo analysis now; #19 owns gallery and capture integration. Captured presentation and editable objects remain distinct.


## Thermal photo capture uses matching oriented pixels and injected local storage

Status: superseded (#18, #19)

A photo keeps its frame unrotated with its view and measurements as data; see [the replacement decision](#a-photo-is-an-irvis-snapshot-and-measurements-are-drawn-over-the-picture).

Capture stores the viewer canvas, including overlays, and transforms raw values and uncertainty into the same orientation. A separate flattened export would lose further measurement support; storing an unrotated thermal frame beside a rotated image would violate the existing PNG dimension contract. Both remain native resolution, with host correction metadata separate from raw data. Reopening creates fresh measurement objects and restores correction, while the original captured image remains available in gallery previews and downloads.

The host injects a photo-library interface. Its initial implementation uses IndexedDB for bounded individual photo files in browser and desktop app profiles, with downloads for backup. It does not add a partial recording subsystem: #19 still owns crash-safe streamed recording storage, `packages/media`, video and annotations. The shared UI does not select a storage backend.

## Recording queues drop thermal frames instead of growing

Status: decided (#19)

A live camera cannot wait for disk writes. The recorder accepts at most one cloned thermal frame while append/flush is pending and drops subsequent submissions, retaining host receipt timestamps. Each accepted frame is flushed before releasing the slot. A one-second append/flush deadline stops recording on stalled storage. This replaces idle-only periodic flushing, which could starve under continuous writes. An unbounded promise queue was rejected because a slow disk would grow both memory and the crash-loss window. The audio worklet permits at most two unacknowledged packets and stops capture on overflow. Filesystem flush/fsync is the durability boundary; the memory fallback explicitly offers no crash recovery.

## Microphone audio uses a versioned sidecar

Status: decided (#19)

The frozen `.irvis` v1 binary format stays unchanged. Optional audio uses `<recording-stem>.audio-v2.pcm`, timestamped mono PCM packets with a CRC and an extensible header view-state reference. [Audio sidecar version 2](../audio-sidecar-format.md) specifies the bytes, common host clock, queue bounds, recovery and AAC export. The viewer records camera receipt times on that clock, and export crops/pads audio against retained thermal timestamps. This replaces the initial MediaRecorder WebM/Opus implementation and guessed zero offset; version 1 sidecars remain readable for export. Raw PCM uses more storage but makes packet time and crash recovery explicit without depending on container chunk timing. A silent recording creates no audio track. An embedded binary audio record was rejected because it would change the frozen format. Raw backups need both files; MP4 packages both.

## MP4 export uses Mediabunny without modifying its source

Status: decided (#19)

Mediabunny supplies the MP4 muxer and WebCodecs encoding with awaited submissions. The installed dependency uses MPL-2.0; its source is unmodified and its licence is retained in the dependency. Export buffers the output in memory. A custom muxer was rejected because container correctness would require substantial independent implementation and validation.

## Playback follows recorded correction until a host edit

Status: decided (#19)

Opening a recording resets host correction from validated file metadata; seeking and playback follow its accumulated correction changes. An explicit Apply correction or Reset parameters action overrides correction until the file is reopened. Always reapplying metadata would undo intentional analysis edits, while inheriting correction from the previous source would change readings merely because another recording had been opened first. Only correction draft fields are synchronized when the applied recorded correction changes so the controls describe the measurement actually shown. The measurement controls remain mounted: resetting the whole panel would reset its ID counter while existing measurement objects remain, creating duplicate identifiers and coupling their edits/deletion.

## Desktop state preserves unverified USB values

Status: decided (#20)

The desktop backend reuses the spike protocol and macOS IOKit helper. It preserves raw TPD fields and sensor bytes under `usb-` names instead of treating them as calibrated correction parameters. Only gain has an established enum mapping. Failed USB access leaves video usable; commands report unavailable. Ambiguous USB matches are rejected instead of selecting the first device.

**Rejected:** decoding cur_vtemp or emissivity into physical units before their scaling and effect on thermal pixels are established.

## Cross-runtime acceptance uses the frozen recording and an isolated Electron shell

Status: decided (#21)

`npm run test:parity` computes a fresh Vitest Node reference from the committed lossless recording, then compares the same replay scenario in Chromium, WebKit and Electron. JSON encodes numeric values as binary64 bits so negative zero, non-finite values and last-bit differences cannot disappear during serialization. Every output in the current scenario belongs to the exact arithmetic contract; there are no tolerance exceptions. The actual React viewer receives each decoded frame through the replay backend, and Playwright checks its visible tracking readouts in all three units.

The Electron test shell loads the same Vite-served modules with sandbox and context isolation enabled. This keeps engine and UI parity independent of platform camera setup. The production shell, preload and packaged assets remain the responsibility of `npm run test:desktop`. The matrix is a separate explicit acceptance command because WebKit system libraries and an Electron display are additional requirements beyond the default Node suite.

**Rejected:** comparing only formatted UI temperatures, because rounding would hide arithmetic differences. **Rejected:** treating identical Node and Electron results alone as cross-engine evidence, because both use V8; WebKit supplies JavaScriptCore. **Rejected:** making the reference a generated golden JSON committed to git, because a fresh Node reference tests engine parity while the existing core fixture tests independently pin decoding correctness.

## Camera controls require readback and preserve unsupported states

Status: decided (#22)

The desktop exposes the existing profile gain commands and confirms their requested state before resolving. A host command-generation snapshot field forces the next recorded frame to start a chunk even if intermediate unsupported gain frames were omitted. This does not establish sensor exposure timing.

The initial M5 implementation left these operations unavailable. Subsequent hardware and Android inspection establish correction writes, both reported gain conversions and the host Auto policy; see the later decisions and M5 findings. NUC remains unavailable after a rejected candidate, and power-cycle testing establishes volatile settings on this T7.

**Rejected:** mapping Android Low/High directly to sensor gain, guessing NUC opcodes or interpreting raw correction fields as calibrated settings. The initial audit alone did not establish those meanings; the subsequent M5 observations supply the mapping and correction evidence.

## Numeric camera settings are encoded by the profile and remain volatile

Status: decided (#22)

M5 measured thermal effects from EMS/TU and TAU/TA on the T7 and loss of deliberately changed settings after physical USB power removal. Numeric commands therefore carry bounded profile metadata, with main-process encoding and matching raw readback. The renderer supplies only an ID and a number. Decoded camera emissivity and reflected temperature provide the baseline for the existing approximate host correction model on live frames as well as replay; camera atmospheric correction is retained.

**Rejected:** a renderer-supplied USB payload, guessed persistent-save/reset commands, or applying the host emissivity correction as though the camera applied none. Ratios are initially restricted to the tested 0.5–1 interval; narrower quantization is declared in the UI. No calibrated low-gain conversion or successful NUC is inferred from these observations.

When a read leaves the camera's emissivity or reflected temperature unknown, the renderer keeps the camera's readings, photos and recording frames and blocks only Host correction, with a warning. While gain, emissivity or reflected temperature is unknown, the desktop poll repeats the full state read, backing off from 1 s to 30 s, and reads only sensor bytes in between, so a persistent failure cannot keep the control busy and starve video. The camera's readings already carry its correction, so withholding them would turn one transient USB failure into lost measurements and recording frames.

**Rejected:** assuming unity for an unknown camera correction (it would apply Host correction twice or not at all without a sign), dropping readings and recording frames until the next command or reconnect, and an unbounded one-second full read, which keeps the control busy and drops video frames when a value never becomes valid.

The inspected Android reset is implemented as an explicit UI sequence of three existing confirmed commands (EMS 128, TA 298, TU 298), followed by clearing host correction. It neither invents a reset opcode nor writes flash. A failure stops the sequence and preserves the remaining settings; unmounting the session panel prevents subsequent writes. The UI explains partial application and leaves gain and transmittance unchanged.

## Sensor range uses reported conversion limits and a host switching policy

Status: decided (#22)

Android Tiny1C applies raw / 64 − 273.15 in both gains. Its Low/High selection maps to sensor gain 1/0, while display clipping excludes high-gain readings above 160 °C and low-gain readings below 90 °C. A repeated hot-kettle comparison corroborates numeric low-gain readings within that window; it does not calibrate the camera. Both conversions therefore remain reported. Optional profile conversion limits mark readings uncertain before host correction, and the existing recorded mask preserves those exclusions in replay without changing the file format.

Auto is a host policy with 100 settling frames and 100 consecutive crossings at 160/150 °C. It uses camera-converted maxima before host edits, waits for each gain readback and exits on errors or session changes. Numeric corrections reset settling. Explicit gain selection preserves the chosen transmittance rather than copying Android's model-specific constants.

**Rejected:** inferring a different low-gain divisor from a room scene below the vendor's valid range, adjusting coefficients to make a cooling kettle read 100 °C, treating display limits as calibrated accuracy, or inventing an Auto USB opcode. Physical switching above 160 °C remains untested; both policy thresholds are tested with controlled frame values and both gain commands are tested on hardware.

## Desktop packages are built on GitHub-hosted runners

Status: decided (#23)

`.github/workflows/desktop.yml` builds the bundled ffmpeg and the packages on `macos-15`, `windows-2025` and `ubuntu-24.04`. A dmg and an ffmpeg with AVFoundation can only be built on macOS, and the self-hosted runner is Linux; the owner chose GitHub-hosted runners for all three systems, so that the workflow does not depend on what is installed on `hp600g1`. The workflow runs only on pull requests that touch packaging, by hand, or when called, because macOS minutes are billed at a multiple while the repository is private. Since the repository went public (#26) these minutes cost nothing; the path filter stays, because the runs on #57 took 5 to 23 minutes, depending mostly on how long the macOS jobs waited for a runner, too long to add to every pull request. `ci.yml` and `promote.yml` moved to GitHub-hosted runners later ([decision](#github-actions-use-github-hosted-runners)).

**Rejected:** macOS on GitHub-hosted and Linux and Windows (cross-compiled with mingw-w64) on the self-hosted runner, because the runner would need gcc, mingw-w64 and the Electron system libraries installed and kept by hand, and electron-builder would need Wine there to edit the Windows executable.

## The bundled ffmpeg is a static build of a pinned release with nothing but the camera path

Status: decided (#23)

`apps/desktop/ffmpeg/build.sh` builds FFmpeg 9.0.2 from the release tarball, pinned by SHA-256, with `--disable-everything --disable-autodetect` and only the pipe protocol, rawvideo and the input of the system ([details](../features/desktop-technical.md#bundled-ffmpeg)). Disabling autodetection keeps libraries such as libxcb, zlib or SDL from being linked because a build machine happens to have them. Linux and Windows binaries are static, so they run on any glibc and need no MinGW DLLs; macOS links only system frameworks. swscale and swresample are left out: capture packs native YUYV with `-pix_fmt +` and never converts. `verify.mjs` checks the result by what it does (licence, codec and device lists, a byte-exact passthrough of `outputArgs()`), not by the flags.

**Rejected:** building from a git revision, because a release tarball is the source users can download and verify by its signature. **Rejected:** dynamic linking against the build machine's libraries, because the binary would then depend on the distribution it was built on. **Rejected:** keeping swscale "just in case", because a conversion it allowed would silently break the exact reference that [`-pix_fmt +` protects](#capture-output-packs-pixels-without-automatic-conversion).

## Unsigned macOS packages carry an ad-hoc signature without the hardened runtime

Status: decided (#23)

Until signing and notarisation are done, electron-builder signs the macOS app with `identity: '-'` (ad-hoc) and `hardenedRuntime: false`. Setting `NSCameraUsageDescription` changes Info.plist after Electron was signed, and an arm64 executable with an invalid signature does not start; an ad-hoc signature is valid. The hardened runtime is only needed for notarisation and, without the camera and audio-input entitlements, would block both.

**Rejected:** `identity: null` (no signing), because the modified bundle would have a broken signature. **Rejected:** the hardened runtime now, because it needs entitlements that only matter once the app is notarised.

## Windows packages are an NSIS installer and a zip

Status: decided (#23)

Windows gets an assisted per-user NSIS installer, whose installation directory can be changed, and a zip of the same files for running without installing. The owner chose both. Neither is signed, so SmartScreen warns about both.

**Rejected:** only one of the two, because the installer gives a Start menu entry and an uninstaller, and the zip runs where installing is not allowed.

## A release is a draft GitHub Release built from a version commit on main

Status: decided (#24)

A release takes two actions of the owner: running "Release" by hand, optionally with a version, and publishing the draft it leaves ([details](../guides/development.md#release)). The run sets `version` in `apps/desktop/package.json` through a pull request that it opens and squash-merges itself, builds the packages from that merge commit by calling "Desktop packages" without `allow-system-ffmpeg`, and creates a draft GitHub Release with the packages, the ffmpeg source tarball and `build.sh`, targeting that commit. Publishing creates the tag on it and calls "Promote to release" with it, so the tag is on `main`, the repository's version at the tag is the packages' version, and the web version in production comes from the same commit. Since #54 publishing calls "Pages" with the tag instead ([decision](#the-web-version-is-published-on-github-pages-from-published-releases)). The pull request keeps the rule that nothing is pushed to `main` directly; it is merged without review because it changes only the version that the owner chose when starting the run, and the draft is where the owner looks before anything is public. If CI on the version pull request does not run by itself, the owner approves it or reopens the pull request during the run, a third action ([decision](docs.md#the-version-pull-request-is-checked-by-its-own-ci-run)). A version with a prerelease part gives a GitHub prerelease, which leaves `release` alone (since #54: does not go to Pages) and is the way to try the workflow without touching production.

The jobs that set the version and create the draft run on `ubuntu-24.04`, not on the [self-hosted runner](#github-actions-use-the-self-hosted-linux-x64-runner): the release needs [GitHub-hosted runners](#desktop-packages-are-built-on-github-hosted-runners) for the packages anyway, and these jobs use the `gh` CLI, which those images carry and the self-hosted runner is not known to have. Moving `release` reused `promote.yml`, which also ran on `ubuntu-24.04` since [#56](#github-actions-use-github-hosted-runners); since #54 publishing calls `pages.yml`, on `ubuntu-24.04` too.

**Rejected:** a tag pushed by hand as the trigger, because the owner wants a release from the Actions page in a few clicks, and the version bump would be a separate pull request before it. **Rejected:** leaving the version pull request for the owner to merge, because the draft must be built from the merged commit; waiting for the merge would add a step, and building before it would tag a commit that squash merging leaves off `main`. **Rejected:** setting the package version from the input at packaging time (electron-builder's `extraMetadata`) without a commit, because the repository would then never say which version it is, and the tag would point to a commit whose `package.json` holds another version. **Rejected:** a second copy of the fast-forward step in `release.yml`, because two copies of the rule that only commits on `main` reach production would drift; `promote.yml` became a reusable workflow instead. **Rejected:** releasing packages packaged without ffmpeg, because users of a release would then need their own ffmpeg without being told; a failed ffmpeg build stops the release.

## The desktop app offers updates from GitHub Releases and installs them only where it can unsigned

Status: decided (#75)

A package checks the latest published GitHub Release with electron-updater (`provider: github`) and asks before it does anything ([details](../features/desktop-technical.md#updates)). Where electron-updater can replace the installation without a signature, the Windows installer, the AppImage and the deb, it downloads, checks the SHA-512 sum and installs on **Restart now** or at the next quit. On macOS and from the Windows zip it only says that a version is available and opens the download in the browser. The owner chose this over a homemade updater for macOS: electron-updater installs on macOS through Squirrel.Mac, which accepts only an update signed with the running app's Developer ID, and the packages are [signed ad hoc](#unsigned-macos-packages-carry-an-ad-hoc-signature-without-the-hardened-runtime). Once signing and notarisation are done, macOS can move to `install` with a `zip` target added for Squirrel.Mac. Publishing the draft release stays the one step that offers a version to users; prereleases are never offered, so a prerelease stays the way to try the Release workflow.

**Rejected:** a homemade macOS updater that downloads a zip, checks its SHA-512 and replaces `/Applications/irvis.app` after quitting, because it is code of our own on the path that replaces the app, it would check the download only against a file from the same release, and with an ad-hoc signature macOS would probably ask for camera access again after every update. **Rejected:** checking the GitHub API ourselves and leaving every system to a download page, because electron-updater already reads the releases and installs on Windows and Linux without a signature. **Rejected:** offering prereleases to installations that run one, because electron-updater's GitHub provider then follows only prereleases of the same identifier and never offers the stable version that follows them.

## The desktop app shows a mode without temperature data as the camera's image only

Status: superseded (#65)

Implemented in #64.

The browser shows such modes too since its capture Worker passes their 4:2:0 frames through; see [the replacement decision](#a-live-camera-shows-a-mode-without-temperature-data-as-its-image-only).

irvis is a thermal studio, but a camera mode without temperature data can still be watched: the TOOLTOP T7's own 256 × 192 mode, or a camera that turns out not to be the thermal one, such as a Mac's built-in FaceTime camera. Such a mode in Video mode can be chosen in the desktop app, which already reads the camera's YUYV bytes through ffmpeg, and the viewer then shows the frame's colours (BT.601, limited range) with orientation, scale and smoothing only. Measurements, palettes, temperature ranges, alarms, photos and recordings stay off in that view, because each of them is defined on temperatures and an image-only photo or recording would be a second file format. A mode with temperature data stays the default; an image-only mode is the default only for a camera that offers none.

A mode the device offers but the profile does not list travels as the id `image-<width>x<height>@<fps>` (`findVideoMode()` in `@irvis/core`), so the open request, the viewer and the IPC `capture:start` keep a mode id and the main process validates the size and rate it parses instead of taking arbitrary numbers. The profile's camera commands are used only with the profile's own modes: an image-only mode of another size may belong to another camera than the one the profile's USB IDs open. A V4L2 mode, which ffmpeg lists without a frame rate, cannot be chosen, because the AVFoundation and DirectShow inputs need a rate the camera offers and a guessed one would fail.

**Rejected:** a separate image-only app or tab, because choosing a camera and mode is already in the header; an image-only photo or recording, for the file format it would need.

**Postponed:** image-only modes in the browser, whose capture Worker reconstructs temperatures from 4:2:0 frames and would need a path of its own that draws the frames; they stay greyed out there.

## A live camera shows a mode without temperature data as its image only

Status: decided (#65)

irvis is a thermal studio, but a camera mode without temperature data can still be watched: the TOOLTOP T7's own 256 × 192 mode, or a camera that turns out not to be the thermal one, such as a Mac's built-in FaceTime camera. Such a mode in Video mode can be chosen for any live camera, in the desktop app and in the browser, and the viewer then shows the frame's colours (BT.601, limited range) with orientation, scale and smoothing only. The desktop app reads the camera's YUYV bytes through ffmpeg; the browser's capture Worker passes a 4:2:0 frame (I420 or NV12) of such a mode through without reconstructing temperatures, and the renderer converts it the same way. Measurements, palettes, temperature ranges, alarms, photos and recordings stay off in that view, because each of them is defined on temperatures and an image-only photo or recording would be a second file format. A mode with temperature data stays the default; an image-only mode is the default only for a camera that offers none. Demo stays without image-only modes: its recording holds temperatures only.

A mode the device offers but the profile does not list travels as the id `image-<width>x<height>@<fps>` (`findVideoMode()` in `@irvis/core`), so the open request, the viewer and the IPC `capture:start` keep a mode id and the main process validates the size and rate it parses instead of taking arbitrary numbers. Only the desktop app reads the modes a device offers; the browser cannot without opening the camera, so there the image-only modes are the profile's own, such as the InfiRay P2 Pro profile's `yuyv-256x192` (the TOOLTOP T7's 256 × 192), and a camera without that size fails to start as it does for a thermal mode. The profile's camera commands are used only with the profile's own modes: an image-only mode of another size may belong to another camera than the one the profile's USB IDs open. A V4L2 mode, which ffmpeg lists without a frame rate, could not be chosen until #66, because the AVFoundation and DirectShow inputs need a rate the camera offers and a guessed one would fail; since #66 it can ([decision](#on-linux-a-modes-frame-rate-comes-from-v4l2-ctl-or-from-the-driver)).

The browser converts with BT.601 whatever colour space the `VideoFrame` reports: the view is for finding the scene, no reading comes from its colours, and one conversion keeps the desktop and browser pictures of the same camera alike.

**Rejected:** a separate image-only app or tab, because choosing a camera and mode is already in the header; an image-only photo or recording, for the file format it would need; drawing the browser's `VideoFrame` on the canvas directly, because the viewer takes frames from every backend as a `RawFrame` and the Worker already copies the planes.

**Rejected (#66):** the browser's own list of a camera's modes from `MediaStreamTrack.getCapabilities()`, which was postponed here at first. It reports ranges (for example a width of 1 to 1920 and 1 to 30 fps), not the sizes the camera offers, and only for a camera already opened, which asks for permission and lights the camera; at best it would add the largest size, which the camera profile's modes and the desktop app already cover.

## On Linux a mode's frame rate comes from v4l2-ctl or from the driver

Status: decided (#66)

ffmpeg's V4L2 input lists a camera's sizes (`-list_formats all`) but no frame rates, so a size the camera profile does not list could not be chosen on Linux. The desktop app now asks `v4l2-ctl --list-formats-ext` (from v4l-utils) first and uses ffmpeg's sizes only when `v4l2-ctl` is missing, fails or lists no YUYV size. `v4l2-ctl` lists the rates of each YUYV size; each discrete rate becomes one mode, as AVFoundation's modes are, so that a profile mode matches only a rate the camera lists, as on macOS and Windows. This keeps one rule on every system: a camera that lists the profile's size only at another rate gets it as an image-only mode, although V4L2 would have changed the profile's rate to the listed one. A size without a rate can be chosen too: the app asks for 30 fps and shows no rate, because V4L2 changes a rate the camera does not offer to the nearest one it does and ffmpeg goes on (`The driver changed the time per frame from 1/30 to …`), unlike AVFoundation and DirectShow, which fail. The same already held for the camera profile's own modes, which a rate-less V4L2 size matched by size alone.

**Rejected:** bundling v4l-utils or reading the rates with `VIDIOC_ENUM_FRAMEINTERVALS`, because the first adds a package to every Linux build and the second needs a native module next to node-usb; reading them from the camera's USB descriptors with node-usb, because it works only for USB cameras and duplicates what the driver already parsed.

## Measurements are placed and moved on the image, and their markers show temperatures

Status: decided (#67)

Typing percentages to place a point was the only way to add one, and the overlay labelled each cross with a name (`Point 1`, `max`) that the readouts below already show, while the number a user looks for, the temperature at that spot, was only in the readouts. Now a click on the image adds a point there, a drag moves a point, a line end or an area corner, and every marker is labelled with its temperature, which is what users of the vendor's Android app expect. The numeric fields of the [measurements decision](#viewer-measurements-use-image-relative-coordinates-and-explicit-host-edits) stay, for the keyboard and for exact values; positions are still stored as percentages of the unrotated image, so a dragged object behaves like a typed one.

A press anywhere off a handle adds a point rather than starting to draw a line or an area: a point is the most common measurement, and a drag that means two things depending on where it starts is easy to get wrong. Lines and areas start from their buttons and are then dragged into place. A marker shows only the temperature; which object it belongs to is told by the selected object's green colour and by the named readouts. The labels are written on the visible canvas after rotation and mirroring, so they stay readable however the image is turned; shapes and crosses still turn with it.

On a touch screen the same press could be a tap or the start of a scroll, so a finger off a handle adds its point only when it lifts without having moved, and the browser keeps scrolling the page; a finger that starts on a handle drags it. A press that has not moved a few screen pixels is a click and moves nothing, and a grabbed handle keeps its distance from the pointer, so selecting a point by clicking near it does not shift it.

**Rejected:** a tool switch (point, line, area) that decides what a click on the image does, because it adds a mode to remember for the rarer objects; labels with both name and temperature, because at the sensor's resolution they cover the scene; drawing labels on a separate high-resolution layer, because captured photos store the canvas pixels with their overlays at the image's native resolution (no longer so: photos are `.irvis` files and measurements are drawn on such a layer, see [the later decision](#a-photo-is-an-irvis-snapshot-and-measurements-are-drawn-over-the-picture)); labels on the source canvas, because they would be mirrored or on their side once the image is turned; `touch-action: none` on the image, because a finger could then neither scroll the page past the image nor avoid adding a point while trying to. The image has `touch-action: manipulation` instead, which keeps scrolling and pinch zoom and only stops a double tap from zooming the page.

## The desktop app keeps its library in userData and saves copies through the system's save dialog

Status: decided

A copy of a recording or an export saved in the desktop app came out empty: the browser's save picker (`showSaveFilePicker`) creates the chosen file in Electron, but writing to it needs the `fileSystem` permission, which the app grants to no one. The viewer now gets every file operation from its host as one `HostFiles` object: the recordings library, the photo library, and `saveAs(name, source)` for a copy or an export the user asked for. The web and desktop apps are the same app; the viewer does not know whether a file system, OPFS or IndexedDB is underneath, and a host that cannot keep a library leaves it out, which turns its controls off. The desktop app keeps recordings (as before) and now photos as files in its own data directory (`recordings` and `photos` under Electron's `userData`), through the main process, and its `saveAs` has the main process show `dialog.showSaveDialog` and write the file there (a recording of the library is copied there without passing through the renderer). The browser keeps OPFS and IndexedDB, and its `saveAs` stays the save picker or a download. Stop and Capture photo only add to the library; a copy, an MP4 or a flattened PNG is saved only on request, so the automatic copy after Stop and **Export MP4 after recording** are gone, and a browser without OPFS records nothing rather than keeping a recording in memory that the page loses.

**Rejected:** a folder the user chooses as the library (`~/irvis` by default, with Change folder…), tried first, because it needed folder changes, disks that come and go, files of other programs in the folder, names taken meanwhile and moves of earlier files, far more code than a copy through a dialog; granting the `fileSystem` permission, because the renderer would gain write access outside the app; telling Electron from the user agent inside `@irvis/media`, because the host knows what it is; moving the IndexedDB photos of earlier desktop builds into `userData/photos`, because no desktop version had been released.

## A photo is an .irvis snapshot, and measurements are drawn over the picture

Status: decided (#71)

Points, lines, areas and their temperatures were drawn into the picture at the sensor's resolution (8 px text and 1-pixel lines on 256 × 192) and enlarged with it, so on screen and in a 4× MP4 they were blocky. They were drawn there because a photo was a PNG of that picture with the frame embedded in an `irVs` chunk, and the format required the PNG to be exactly the frame's size. Now the line between data and picture is the line between an `.irvis` file and an export. Where the temperatures and the measurements are still separate, live, in a recording or in a photo, the picture carries no measurements: the viewer draws them on a second canvas laid over it at the screen's resolution. A photo is a one-frame `.irvis` file like a recording, with the frame unrotated as it came and the palette, range, unit, correction, orientation and measurements in its view state, so opening it brings the measurements back as objects to edit. A recording opens the same way, with the orientation and measurements of its header, and Start brings back the live view's own. PNG and MP4 are exports, pictures without temperatures: a **Measurements** switch (on by default) decides whether the measurements are burned in, and they are drawn after the picture is enlarged 1×, 2× or 4×, so they are as sharp as the export's size allows. At 1× they look as before. The `irVs` chunk is gone from the format, and irvis opens no PNG; no photo of the old kind needed to stay readable.

This reverses the rejection of a high-resolution layer in the [decision on placing measurements](#measurements-are-placed-and-moved-on-the-image-and-their-markers-show-temperatures), whose reason was the PNG photo, and replaces the PNG part of the [recordings decision](#recordings-are-irvis-files-and-mp4-is-an-export). The photo library stays injected by the host, as in the [desktop library decision](#the-desktop-app-keeps-its-library-in-userdata-and-saves-copies-through-the-systems-save-dialog).

**Rejected:** keeping the PNG photo and allowing it to be a whole multiple of the frame's size, because it changes the format for a picture that a separate export gives without one, and a photo would still keep its measurements only as pixels; keeping measurements in the picture on screen and drawing them sharp only in exports, because the screen is where they are read most; SVG for the overlay, because the renderer already draws imperatively once a frame, outside React, and one canvas function then serves the screen, PNG and MP4 alike.

## The readings chart samples what the renderer shows and draws outside React

Status: decided (#79)

The readings show only the current values, so a user cannot see whether something warms up, cools down or is stable. A chart of the last minute needs a value per frame at the camera's rate, and those frames must not enter React state ([data flow](../features/ui-technical.md#data-flow)). So the renderer returns the values it has just written into the readings, the viewer's animation loop adds them to a history with the frame's own timestamp, and a small canvas drawing in `packages/ui` shows it. The chart cannot disagree with the readings, a paused recording stands still without a rule of its own, and playback speed does not stretch the time axis.

The history knows a frame by its time. A redraw replaces the newest sample instead of being ignored, so a measurement added or moved while paused shows at the end of the chart as it does in the readings. The source is the session or the opened recording, not the generation that the alarm uses, because Stop starts a new generation while the same recording stays open.

**Rejected:** a chart library, because the chart is a few lines on two axes and a dependency would have to be kept out of React's render path as well; measuring each frame again for the chart, because it doubles the work and can differ from the readings; sampling in the frame subscription, because the values exist only after correction and measurement in the renderer; the time of drawing as the time axis, because a paused or faster recording would show wrong times; repeating the eight colours, because measurements have no count limit and two lines would look the same.

## Difference and Peak hold change only the colours of the live picture

Status: decided (#80)

The viewer can colour each pixel by its change since a reference frame or by its highest temperature so far. Both answer a question about the scene over time, but everything else in irvis is about one frame: a reading, an alarm, a photo. So the two modes replace only the values that go through the palette. Readings, their chart, markers, labels, the alarm and the isotherm keep the current temperatures, or the same number beside the image would mean different things in different modes and an alarm could sound for a temperature that is long gone. Photos and recordings store temperatures and, as their range, the one Temperature would show; they and the exports are always in Temperature. The mode is therefore an argument of `FrameRenderer.draw` beside `ViewSettings`, not a field in it: exports and gallery previews copy the settings and would otherwise carry the mode along.

The reference and the peaks start again after every change that moves the readings of an unchanged scene (session, profile, video mode, frame size, gain, camera correction, host correction, a move in a recording), because such a change would look like one in the scene. The renderer finds out by comparing what the readings of each frame depend on, not by being told by each control: the camera's settings can also be changed by a command whose effect arrives some frames later, and by corrections stored in a recording. All values of the camera state count except the three known to say nothing about readings, so a correction added later starts them again by default; the opposite list would let it pass as a change in the scene. For a move in a recording the player counts moves (`PlayerViewState.jumps`), because timestamps cannot tell a short seek forward from fast playback.

Lock scale turned on in Peak hold holds the bounds then on screen and keeps them in Temperature, since there is one Lock scale.

A shutter calibration (NUC) can shift all readings and shows in Difference. The modes do not start again after one: the camera reports no NUC, and guessing it from the picture would sometimes discard a reference the user chose. The user takes a new one.

**Rejected:** differences or peaks in readings, photos, recordings and exports, averaging, minimum hold and a separate palette for differences, all left out of #80; correcting the reference again with the new host correction instead of taking a new one, because it cannot be done for the camera's own correction and two rules would be harder to follow than one; collecting peaks from every received frame instead of the drawn ones, because each frame would have to be decoded and corrected twice, or queued without limit while the window is hidden.

## The range of a difference is at least ten times the NETD

Status: decided (#80)

A difference is drawn from −m to m, so that no change always has the middle colour, entry 128 of 256. m is the largest change in the image, but at least 10 × the profile's measured NETD: 0.75 K for the InfiRay P2 Pro (0.0755 K, [how it was measured](#recording-defaults-use-twice-the-static-scene-noise)). The noise of a difference of two frames is √2 × NETD, and the largest of 49,152 normally distributed values (256 × 192 pixels) is on average 4.4 standard deviations, so noise alone reaches about 6.2 × NETD, 62 % of the way to the ends of the palette, and most pixels stay within a few entries of the middle. The NETD is a scene estimate in high gain; low gain has no measurement and uses the same limit. A profile without a NETD gets 1 K.

**Rejected:** a limit of 6 to 7 × NETD, because noise in a still scene would then reach the ends of the palette, which the limit is there to prevent; a percentile instead of the largest change, because a small hot spot is what the user is looking for; a limit the user sets, until someone needs one.

## Sharp interpolates temperatures on the GPU with WebGL 2

Status: decided (#81)

Sharp computes every screen pixel from 16 temperatures, up to about 6 million pixels for each of 25 frames a second, which is work for a GPU. It uses WebGL 2, because that is available everywhere irvis runs, and one fragment shader on one triangle needs nothing newer:

| Where | WebGL 2 | WebGPU on by default |
| --- | --- | --- |
| Chrome and Edge, macOS and Windows x64 | from 56 and 79 | from 113 |
| Chrome and Edge, Windows on ARM | yes | no, behind a flag |
| Chrome and Edge, Linux | yes | from 144 on Intel Gen12+ and from 147 on NVIDIA with Wayland; others, such as AMD, behind a flag |
| Safari | from 15 | from 26, on macOS 26 only; irvis supports Safari 18 |
| Desktop app (Electron 45) | as Chromium on each system | as Chromium on each system |

The versions come from [caniuse](https://caniuse.com/webgl2) and the [WebGPU implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status) as of December 2026, not from tests in each of them. A context that would run in software is refused (`failIfMajorPerformanceCaveat`): it would hold up the page and with it the camera and a recording, which is worse than a disabled button.

Nothing is read back from the GPU. Its arithmetic is not identical across devices, and [readings must be](#measurement-code-uses-only-correctly-rounded-arithmetic). The rendering is therefore an argument of `FrameRenderer.draw` beside `ViewSettings`, for the same reason as the [colour mode](#difference-and-peak-hold-change-only-the-colours-of-the-live-picture), and Smooth moved there with it. The picture in Clear is always drawn as well: exports use it, it takes the pointer, and it is on screen at once when the graphics device is lost.

**Rejected:** WebGPU, because of the gaps in the table; WebGPU with WebGL 2 as a fallback, because two shaders would have to draw the same picture for no visible gain; interpolating on the CPU, because of the number of pixels; a library such as three.js or regl, because one program and three textures need none.

## Sharp uses a Catmull-Rom filter held between neighbouring pixels

Status: decided (#81)

The filter has to keep edges, agree with the readings and invent no temperature. Catmull-Rom is a bicubic filter that passes through the value of every pixel, so the colour at a pixel's centre is the colour of its reading. On its own it overshoots beside an edge, which on a thermal image would show a cold rim around a hot object. So each one-dimensional step is held between its two middle values: no point is hotter or colder than the four pixels around it, and an edge between two pixels is no wider than the distance between their centres. Holding each step, instead of the finished value, keeps the picture continuous.

Isotherm and uncertain pixels keep their colour as blocks, but their temperatures take part in the interpolation of their neighbours, so marking a pixel does not change the ones around it. A pixel without a temperature has none to take part. The mean of its neighbours stands in, computed before the upload, because GLSL does not guarantee NaN and because leaving out weights in the shader makes jumps at pixel centres.

Contours follow a second field without the camera's noise. On the recorded wall in `fixtures/infiray-p2pro/static-wall/` the temperature changes by less from pixel to pixel than the noise does (NETD 0.0755 K), and lines drawn on the plain values broke into hundreds of specks. Averaging 7 × 7 pixels makes them lines. It works on pairs of opposite pixels and asks whether their mean agrees with the pixel between them, not whether each of them does. On a slope it does agree, so the average takes the noise away without moving the line, also at the border, where only complete pairs count. Across an edge it does not, so edges stay. The question is put to medians of 3 × 3 pixels, because a single noisy pixel would otherwise reject its neighbours and remain as a speck; a pixel too far from its median to be noise is a detail and keeps its value. The weight falls gradually. The limits are multiples of the NETD, which is that of a black body; an emissivity correction enlarges noise by about 1/ε, so the limits grow by the slope of the correction, or the specks come back. Difference has no line at 0: a still scene is noise around exactly that level, and no limit on the averaging keeps it from crossing. The colours keep the plain values, so that Sharp hides nothing the camera saw. Levels are multiples of the step in the selected unit, never of the range. A line is black or white by the colour of its level, so it keeps one colour along its length.

**Rejected:** a B-spline or Gaussian, because it blurs and misses the readings; for contours, a sigma filter, which averages the values within 3√2 × NETD of the middle one, because on a slope it takes in few neighbours and drops them abruptly, which left lines ragged by about a quarter of a pixel on a slope of 0.28 K per pixel, against 0.05 to 0.07 now; Lanczos and plain Catmull-Rom, because they overshoot; a bilateral weight in the colour filter, because it turns noise into patches and needs a noise level for the picture, too; averaging the colours as well, because it would be a noise reduction the user did not ask for; marching squares on an overlay, because the lines would not match a cubic picture between the pixels.

## A line's profile is the line its readings measured

Status: decided (#86)

A line's minimum and maximum do not say where on it the heat is or how steep an edge is. `measureLine` already returned every pixel of the line and the viewer used only the extremes. The renderer now keeps that result, and both the profile under the readings and the marks on the image are drawn from it. So the profile cannot disagree with the readings, it is the current temperature in every colour mode, and a place on it is the pixel marked on the image in every orientation, because both are the same sample.

The horizontal axis is the distance along the line, not the number of the sample. A line at 45° has one sample per column but is √2 times as long as it is wide, and the same edge would look 1.4 times steeper on it than on a horizontal line.

The ends are marked `A` and `B`: letters stay readable when the image is rotated or mirrored, and need no legend. The signs and the ring at the place pointed at are on the screen only. They belong to a chart that exports do not have.

The chart is a slider for assistive technology, because that is the role whose keys move along a range and whose value is a position with a text. Its text does not follow a live camera, or a screen reader would never stop reading.

**Rejected:** measuring the line again for the chart, because it doubles the work and can differ from the readings; the sample's number as the position, for the reason above; an arrow on the line instead of two signs, because the chart would need another sign for the same direction; keeping the line on the profile in `ViewSettings`, because photos and recordings store those; profiles of several lines at once, lines of several segments, averaging over a width, millimetres, export of the profile and its change over time, all left out of #86.

## A line over time is a flat map of stored temperatures

Status: decided (#87)

The profile shows one moment, and the readings chart only the extremes of a line over time. How heat spreads along a line needs both axes at once, position and time, so the temperature is left for the colour. A flat image shows every value: nothing hides behind a ridge, the axes can be read off, a phone has room for it, and its colours can be those of the picture beside it. That is why it uses the palette and range of Temperature, in every colour mode, and draws its own scale: in Difference and Peak hold the scale of the picture is another one.

The history stores temperatures, not colours. An automatic range changes with nearly every frame, and stored colours would each mean the range of their own moment. It stores exactly the numbers the profile showed, in double precision: rounded ones could show another decimal than the profile did, or the neighbouring colour of the palette. That is 3.1 MB for the longest line over a full window at 25 fps, not enough to give up either.

Time is the frames' own, as for the [readings chart](#the-readings-chart-samples-what-the-renderer-shows-and-draws-outside-react), and both start again for the same reasons through one function. The map also starts again when the line or its pixels change, because a row would otherwise mean different places in different columns. A frame lasts at most a second, because an unlimited one would draw a pause of the camera as a steady temperature, which nobody measured.

Of several frames on one column the newest is shown, not their mean, so that every colour is a temperature that a pixel had. The columns lie at fixed times of the source: counted back from the newest frame, they would regroup the frames with each new one, and the map would flicker.

The map is a 2D canvas that is drawn as a whole for each frame. That takes about 5 ms on a wide window, and a changed range recolours everything anyway.

**Rejected:** a 3D surface, because ridges hide what is behind them, and it needs controls to turn it; moving the old image aside and adding one column, because a change of the range would leave old colours; WebGL as for Sharp, because the work is small enough without it and another graphics context can fail; measuring the line in frames kept for a minute, because 1500 frames take far more memory and the correction may have changed since; a chart library, for the reason given for the readings chart; keeping the history through a move of the line, for the reason above; a selectable window, maps of several lines, storing or exporting the map and computing it from a whole recording, all left out of #87.

## A height in 3D is the place in the colour range

Status: decided (#88)

The 3D view raises each pixel to the place of its value in the range of the colour bar: the lower bound is the floor, the upper one the top, and values outside lie flat there. Height and colour then say the same thing, the colour bar is the scale of both, and a manual range or Lock scale holds the heights as it holds the colours. Only an automatic range is [steadied within the noise](#heights-in-3d-are-smoothed-in-space-and-time-within-the-noise) for the heights. In Difference and Peak hold the heights follow by themselves, because the colours do. How tall the range stands is the user's choice and has no unit, because the view is for looking and not for measuring.

It is one more picture of what the flat view draws. The colours are the pixels of the Clear picture, so isotherm, highlighted area and uncertain overlay need no rule of their own, and a hole is where that picture is transparent. Level ground has exactly its colours. Light only darkens a slope or adds a little white, never another hue, so a colour can still be found on the colour bar.

Measurements are drawn over the surface with the overlay of the flat picture, whose place comes from the matrix that the shader uses. They stay visible behind a peak: a label that vanishes while the surface turns would be worse than one that shows through. Placing them stays in the flat picture, where a click names one pixel; on a surface it can mean the peak or what is behind it.

It uses WebGL 2 for the reasons and with the refusal of software rendering that [Sharp](#sharp-interpolates-temperatures-on-the-gpu-with-webgl-2) has, and shares its code for the graphics device.

**Rejected:** heights in degrees of a fixed scale, because a scene of 2 °C would be flat and one of 200 °C a wall; heights from the coldest to the warmest pixel whatever the range, because they would contradict the colours and move under Lock scale; a camera that flies closer instead of zooming, because it could end inside a peak; moving the surface sideways, because it could then be lost from sight; hiding or fading markers behind peaks, for the reason above; a library such as three.js, because one grid and one matrix need none. A real depth model, contours on the surface, placing measurements in 3D and recording or exporting the view are left out of #88.

## Heights in 3D are smoothed in space and time within the noise

Status: decided (#88)

An even scene fills the automatic range with noise, and as heights that noise would be a field of trembling needles. The colours keep every value, as in Sharp, but the heights are made of calmed ones. In space they use the average that [contours](#sharp-uses-a-catmull-rom-filter-held-between-neighbouring-pixels) follow: it keeps slopes, edges and details of more than 5 × NETD, also one pixel wide. Two things differ. The image is mirrored beyond its border, because corners have no opposite pixels and would tremble with all their noise; that moves a slope at the border by less than the noise, which a height may do and a contour may not. And a detail between 3.5 and 5 × NETD rises gradually, because a pixel near a hard limit would jump up and down with its noise.

What is left still differs from frame to frame. So the heights follow a change within the noise slowly, a tenth of it for each frame, and one of 3 × NETD at once. A hot object appears without delay, and the lag of a small change is never more than that limit. Frames that are not to be compared, such as a photo after the live picture or a difference from a new reference, start anew: nothing would follow on a still picture, and the lag would stay.

The bounds of an automatic range are the coldest and the warmest pixel, so their noise moves every height at once. On an even scene with the noise of the InfiRay P2 Pro the whole surface went up or down by 2% of its height for each frame, and by up to 6%. The heights therefore take an automatic range that follows by the same rule, which leaves 0.2% and at most 1%. The colours keep the range of the colour bar, so a height can differ from it by less than the limit of 3 × NETD. A range that the user holds is not touched.

The numbers were tried on the recorded wall in `fixtures/infiray-p2pro/static-wall/`, where some pixels always differ from their neighbours. With details from 2.5 × NETD 262 pixels stood out by more than 0.1 K and 23 for each frame moved by as much; from 3.5 it was 67 and 12, of 49,152. A few pixels of that camera around the limit still move.

An uncertain pixel gets the mean of the certain pixels around it, ring by ring over any distance, so a large area beyond the sensor's range is a plain as high as its edge. A camera without a known NETD counts as 0.1 K, a tenth of what [Difference](#the-range-of-a-difference-is-at-least-ten-times-the-netd) assumes, because no smoothing would leave the needles.

**Rejected:** leaving the automatic range as it is and asking for Lock scale, because the default would tremble; ignoring changes of its bounds within the noise, because an old extreme would then stay; steadying the range of the colours too, because the colour bar shows the bounds of the frame; calming in time before space, because on the same wall more pixels stood out (100) and moved (21); a mean over the last frames, because everything that moves would leave a trail; smoothing the colours too, because it would be a noise reduction the user did not ask for; smoothing on the GPU, because Sharp has the filter on the CPU and it fits the time of a frame.
