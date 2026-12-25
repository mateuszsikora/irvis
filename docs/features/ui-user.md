# Thermal viewer

The viewer shows live thermal images or a synthetic demo with simple English controls.

## Start a view

In the header, pick the Source: Demo (the default) or one of the cameras connected to the computer, listed by name. When exactly one camera profile fits the camera (see [how a camera is recognised](cameras-user.md#how-a-camera-is-recognised)), Camera profile switches to it. Then check Video mode next to it and Camera profile next to Start, and press Start. Stop releases the capture. Changing the Source, Camera profile or Video mode closes the previous session. A camera uses Electron when its preload API is present; otherwise it uses the browser. Source lists the native video devices (ffmpeg's list, without the screens that macOS lists among them) in the desktop app, and Default camera plus the browser's media devices on the web. A browser shows camera names only after it has been given camera access, so on the web press the refresh button next to Source after the first Start. Open Capture diagnostics for the existing capture diagnostics (stop the viewer first).

## Navigate the workspace

The header holds Source, a refresh button with circular arrows (tooltip and accessible name `Refresh cameras`; the arrows spin while the list loads) and Video mode. Camera profile sits in the row below, left of Start and Stop; with Demo, `Synthetic scene · no camera needed` stands before it. Video mode shows width × height · fps, for example `256 × 384 · 25 fps`. In the desktop app it lists the modes the chosen camera offers; elsewhere, and until they are read, the camera profile's modes. A mode without temperature data ends with `· image only`, for example `256 × 192 · 25 fps · image only`. With a camera such a mode can be chosen and shows the camera's picture only (see [image only](#watch-a-mode-without-temperature-data)); with Demo it is greyed out. In the browser the image-only modes are the camera profile's own, such as `256 × 192 · 25 fps · image only` of the InfiRay P2 Pro profile (the TOOLTOP T7's 256 × 192), because the browser does not tell the modes a camera offers before it is opened. The first mode with temperature data is chosen by default. When the camera offers none, as the built-in FaceTime camera of a Mac, its first image-only mode is chosen and a notice says `FaceTime HD Camera has no video mode with temperature data in the InfiRay P2 Pro profile, so it shows the image only. It is probably not the thermal camera: for temperatures, choose another camera in Source.` On Linux a mode can come without a rate (without `v4l2-ctl`, or when it lists none for that size), for example `640 × 480 · image only`; the camera's driver then picks one. When no mode can be chosen at all, for example a camera whose modes are not packed YUYV, the notice ends `It is probably not the thermal camera: choose another camera in Source.` and Start stays disabled. Start and Stop sit above the image with Ready, Connecting, Waiting for frames, Live, Demo running, Paused or Capture error status. Until the first frame arrives, an empty view explains how to begin. After Stop, the last frame stays visible as a paused image; palette, range and orientation controls continue to update it.

The image, temperature scale and display toolbar occupy the main area. The right panel holds palettes, range and orientation; on narrow screens it moves below the image. Flat/3D, Clear/Smooth/Sharp, Automatic/Manual and rotation angles use directly visible buttons with a selected state. Camera commands is an expandable section. Measurement controls are in the settings panel.

Below the display toolbar sit three cards. **Readings** holds the `Track min`, `Track max` and `Track centre` shortcuts (highlighted while on), the alarm status (`Alarm disabled`, `Alarm enabled — below threshold` in green or `Alarm triggered` in red) and the readings themselves, one per line. While no tracking shortcut is on and no measurement is added, it says `Turn on a tracking shortcut or add a measurement to see readings.`; with a shortcut on, the readings stay empty until the first frame arrives. Under the readings a [chart](#watch-readings-over-the-last-minute) shows their last minute, and with a line added, another one shows the [temperature along it](#see-the-temperature-along-a-line), now or [over the last minute](#see-a-line-over-the-last-minute). **Photos** holds `Capture photo`, `Open thermal photo` and `Gallery`, with All, Photos and Videos buttons on the right that filter the gallery and the recording list. **Recordings** holds recording, playback and MP4 export (see [Record, play and export video](#record-play-and-export-video)). In a mode without temperature data the Readings card is not shown.

## Watch a mode without temperature data

Choose a mode ending with `· image only` in Video mode and press Start to see what the camera sends, in its own colours: for example the TOOLTOP T7's 256 × 192 mode, or a webcam. The image shows `IMAGE ONLY` and its size above it. Orientation, Scale and Clear or Smooth work as usual; Sharp and 3D are disabled (`Sharp needs temperatures, and this video mode has none.`, and the same for `3D`), and contours, measurements, palettes, Difference and Peak hold, the temperature range, alarms, photos and recordings are unavailable, and the View settings panel says so under `Image only`. Camera commands stay for a mode the camera profile lists, such as the T7's 256 × 192, but not for another camera's mode. Choose a mode without `· image only` to see temperatures again.

## Adjust the image

Choose a palette swatch in the View settings panel: Iron (default), White Hot, Black Hot, Rainbow, Red Hot, Cold Blue, Inferno, Magma, Plasma, Viridis or Turbo. All eleven previews are visible without opening a menu. Inferno, Magma, Plasma and Viridis get evenly brighter with temperature: equal temperature steps look equal, and the image stays readable with colour blindness and in a greyscale print. Turbo shows more distinct colours, but it is brightest in the middle of the range, so in greyscale hot and cold look alike. Automatic range follows certain scene extrema. Lock scale holds the current bounds while the scene changes. Manual mode offers lower and upper bounds in °C; Apply bounds accepts only finite, ordered bounds. Invalid input leaves the last applied range intact. The colour bar and its labels show the applied range.

The Rendering buttons choose how the sensor's 256 × 192 pixels fill a much larger screen:

- **Clear** (default) shows each sensor pixel as a block.
- **Smooth** lets the browser blend the finished colours, which blurs the image and makes colours that are not in the palette.
- **Sharp** works out the temperatures between the pixels first and then colours every screen pixel, so each colour is one of the palette's and edges stay narrow. See [Sharp and contour lines](#sharp-and-contour-lines).

These are independent rendering choices, not a reproduction of the vendor's unknown TisoView algorithm. Scale offers 50%, Fit (default) and 200%, with scrolling for large images. Rotation offers 0°, 90°, 180° and 270°. Both mirror axes are independent. Lock orientation disables rotation changes: desktop/browser windows have no Android device-orientation tracking, so this locks the selected image angle instead. Uncertain pixels marks them in magenta; off by default.

## Sharp and contour lines

Choose **Sharp** under the image. The picture keeps its place, size, rotation and mirroring; the centre of each sensor pixel has the same colour as in Clear, and no colour stands for a temperature above or below those of the four pixels around it. Some pixels stay whole blocks in their own colour: the red of `Isotherm above threshold`, the magenta of **Uncertain pixels**, and pixels without a temperature. With `Highlight selected area` the surroundings are interpolated too, in greyscale, up to the exact edge of the area.

In Sharp, **Contours** draws thin lines of equal temperature: `Off` (default) or every 0.5, 1, 2 or 5 degrees of the unit chosen in `Temperature unit`. The lines lie at whole multiples of the step in that unit, for example 21.0, 21.5 and 22.0 °C, and stay there when the colour range changes. A line is about one screen pixel wide at any Scale, white on dark colours and black on light ones. There are no lines where the image is outside the colour range or on pixels that stay blocks. In Difference the lines join points that changed by the same amount, starting at one step warmer or colder: `no change` has no line, because noise alone would scatter it over everything that stayed the same. In Peak hold they join points with the same peak.

The lines leave out the camera's noise: they follow an average of nearby pixels, but not across an edge. So on nearly even surfaces, and where a slope begins or ends, a line can lie slightly beside the place where the colours cross that temperature, and it can still waver where the surface is almost even. Faint details can get no line of their own: with the InfiRay P2 Pro those below about 0.4 °C at an emissivity of 1. Stronger ones do, even a single hot pixel. A correction for a lower emissivity enlarges the noise with the temperatures, so that limit rises too, to about 0.8 °C at an emissivity of 0.5. Along the border of the image fewer pixels can be averaged, so small specks can remain there. Colours are not averaged. With a camera whose noise irvis does not know, the lines follow the noise as well: they are ragged, and break into specks on even surfaces.

In Clear and Smooth, Contours is disabled and `Contours are available in Sharp only.` stands below. The chosen step comes back with Sharp.

Sharp and Contours change only what the screen shows. Readings, alarms, photos, recordings and PNG and MP4 exports are the same as in Clear.

Sharp needs a graphics processor with WebGL 2 ([browsers](web-app-user.md#supported-browsers)). Without one its button is disabled and the viewer says `Sharp needs WebGL 2 on a graphics processor, which this browser or computer does not offer.` If Sharp fails, the view returns to Clear and says why, while the camera, playback and recording go on. Choose Sharp again to retry:

- `Sharp could not start: <reason> The view is back to Clear.`
- `Sharp stopped: the graphics device was lost. The view is back to Clear.`, for example after a graphics driver restart.

## See the heat as a 3D surface

Choose **3D** under the image to see it as a surface: the warmer a pixel, the higher it stands, so hot spots rise as peaks. **Flat** (default) brings the picture back. The surface shows temperature, not the shape of the object: a flat wall with a warm pipe behind it has a ridge, and a deep hole as warm as its surroundings is level. Use it to look at the heat, and the readings to measure it.

The bottom of the surface is the lower bound of the colour bar and the top is the upper one. Everything colder lies flat on the bottom, everything warmer flat at the top. With the automatic range the heights therefore change with the scene; a manual range or `Lock scale` holds them still. In Difference and Peak hold the heights follow the change or the peak that the colours show. Colours, rotation and mirroring are those of the flat picture, with light and shade on the slopes.

Differences as small as the camera's noise are smoothed in the heights, so that an even scene lies still. With the automatic range the bottom and the top are steadied in the same way and can differ from the colour bar by as little as that noise. A real hot spot stays, even one pixel wide: with the InfiRay P2 Pro from about 0.4 °C above its surroundings, and more with a correction for a low emissivity. The colours are not smoothed. A pixel without a temperature is a hole, and so is one that Difference or Peak hold has no value for, unless **Uncertain pixels** marks it. An uncertain pixel stands as high as the certain ones around it.

| To | Pointer or touch | Keyboard, after a click on the image or Tab |
| --- | --- | --- |
| turn it, or see it more from the side or from above | drag, or move two fingers | arrow keys (with Shift in small steps) |
| zoom from 50% to 600% | wheel, or a pinch | `+` and `−` |
| make it lower or taller | **Height** | Page Up and Page Down |
| get the first view back | **Reset view** | Home |

It cannot be turned upside down, and its middle stays in the middle. On a touch screen a finger that sets out up or down scrolls the page; start sideways, or use two fingers, to turn the surface. The angle, zoom and height stay when you switch to Flat and back, until the viewer closes, for example when you choose another source. They are not saved in files.

Tracked minimum, maximum and centre, points, lines, areas and their extremes are marked on the surface with the labels and colours of the flat picture. The labels keep their size at any zoom and stay visible when a peak stands in front, so a marker over a peak can belong to a place behind it. To add, move or select measurements on the image, switch to Flat; the buttons and fields in the panels work in 3D too. Clear, Smooth, Sharp, Contours and Scale are for the flat picture: they are disabled in 3D and come back as they were.

3D works with a camera, the demo, a recording, playing or paused, and a photo. It changes only what the screen shows: readings, alarms, photos, recordings and PNG and MP4 exports are the same as in Flat, and the 3D view itself cannot be recorded or exported.

Like Sharp, it needs a graphics processor with WebGL 2 ([browsers](web-app-user.md#supported-browsers)). Without one its button is disabled and the viewer says `3D needs WebGL 2 on a graphics processor, which this browser or computer does not offer.` If it fails, the flat picture is back with a message, while the camera, playback and recording go on. Choose 3D again to retry:

- `3D could not start: <reason> The view is back to the flat picture.`
- `3D stopped: the graphics device was lost. The view is back to the flat picture.`

## See what changed, or how hot each spot got

The buttons below the image choose what its colours mean:

- **Temperature** (default): each pixel's temperature now.
- **Difference**: how much each pixel has warmed or cooled since a reference frame. The frame on screen when you turn the mode on is the reference; **Take new reference** takes the current one instead.
- **Peak hold**: the highest temperature each pixel has had since you turned the mode on, which shows where a hot spot has been. **Restart peaks** starts again from the current frame.

While Difference or Peak hold is on, its name stands in an orange frame above the image.

In Difference, no change always has the middle colour of the palette, warmer is towards its hot end and colder towards its cold end. The colour bar shows the change in the chosen unit with a sign, for example `-5.0 °C — +5.0 °C`, which is `-9.0 °F — +9.0 °F`. The range fits the largest change in the image, but is never narrower than ten times the camera's measured noise in each direction, ±0.75 °C for the InfiRay P2 Pro (shown as `-0.8 °C — +0.8 °C`), so that noise alone does not fill the palette. That noise was measured in high gain; noise in low gain has not been measured. Difference does not use the manual range or Lock scale: View settings hides them, and they are back unchanged in the other modes. Peak hold uses the automatic, manual or locked range as Temperature does; its automatic range follows the peaks.

Only the colours of the image change. Readings and their chart, the profile of a line and its map, markers, labels, the alarm and `Isotherm above threshold` always use the current temperatures. Photos and recordings made in any mode hold the same temperatures and open in Temperature, and PNG and MP4 exports show temperatures.

The reference and the peaks start again by themselves from the next frame when something other than the scene changes the readings: a new Start, another source, camera profile or video mode, host correction, the camera's own emissivity, reflected temperature or other correction, the camera's gain or Declared gain, and moving a recording to another time. The palette, unit, orientation and measurements do not start them again, and neither does Stop, so you can stop and look at the result.

**Shutter calibration:** a camera closes its shutter now and then to calibrate itself (NUC), and that can shift all its readings at once. irvis cannot tell such a shift from a real change, so it appears in Difference as warming or cooling of the whole image, and can stay in Peak hold. Take a new reference or restart the peaks after it.

Uncertain readings never enter the reference or a peak. A pixel that is uncertain now or was in the reference has no difference, and a pixel has no peak until its first certain reading; such pixels show the dark background, or magenta with **Uncertain pixels** on. When no pixel has a difference, the viewer says `No pixel has a certain reading both now and in the reference frame. Take a new reference.`

Both modes work with a live camera, the demo and a playing recording. Opening a recording or photo switches to Temperature. With a photo the two buttons are disabled (`Difference and Peak hold need more than one frame; a photo has one.`), and a video mode without temperature data does not have them. Peaks count the frames the viewer draws: while its window is hidden or minimised, it may draw none and miss a peak. A recording played fast, for example at 4×, skips frames too, so a short peak can be missing; play it at 1× to miss the fewest.

## Declare the browser camera mode

The browser displays `camera mode unknown, readings assume high gain`. It assumes factory settings. Confirm camera mode and factory settings, or choose Declared gain. This is a software declaration, not a USB command. Declaring a gain that has no conversion in the profile replaces the image and readings with `No verified conversion for this mode. Readings unavailable.`; the P2 Pro profile has conversions for both gains ([limits](cameras-user.md#supported-cameras)). Out-of-range readings show `Data look inconsistent with the declared camera mode. Check gain and factory settings.` This heuristic cannot prove camera state or detect every mismatch.

## Find camera and capture tools

Expand Camera commands in View settings. Commands come from the profile and require backend support and an active session. The browser shows them disabled with `available in the desktop app` and Download desktop app. In the desktop app they send USB commands to the camera ([camera correction](#change-camera-correction)). `Capture photo` saves the current frame's temperatures with the view and measurements, and `Gallery` opens saved photos. Recording is described in [Record, play and export video](#record-play-and-export-video).

## See also

- [Technical details](ui-technical.md)
- [Replay demo](backend-replay-user.md)

## Measure temperatures

Click the image to add a point there; keep the button pressed and drag to place it precisely. Drag a point, either end of a line or any corner of an area to move it; the cursor turns into a move cursor over one, and the object you grab becomes the selected one. A handle moves only once the pointer has moved a few pixels, and by as much as the pointer, so clicking near a point to select it does not shift it. On a touch screen, tap the image to add a point: it is added when the finger lifts, and a swipe scrolls the page or the zoomed image as usual and adds nothing. A finger that starts on a handle drags it instead of scrolling. Double-tapping the image adds points rather than zooming the page. One pointer measures at a time. `Add point`, `Add line` and `Add area` add an object in a fixed place (a line from 25 % to 75 % of the image, an area between those corners), which you then drag where you want it. There is no fixed count limit; three of each can coexist. Select an object in `Selected object` to edit its coordinates in percent of the unrotated image from the keyboard. Points use x/y; lines and rectangles use two ends. Change the ends to move or resize an object. `Delete selected` removes one object. `Clear measurements` removes all added objects and preserves the independent `Track min`, `Track max` and `Track centre` preview shortcuts. This reset does not calibrate the shutter (NUC).

Each marker on the image is labelled with its temperature in the chosen unit, for example `25.2 °C`: points, the `Track min`, `Track max` and `Track centre` markers, and the minimum and maximum of each line and area. The label is upright and reads left to right at any rotation and mirroring, and sits right of the cross on the screen, white with a black outline; when another label, another cross or the image edge is in the way it moves to the left, below or above. Two markers with the same temperature on the same pixel, such as `Track max` and an area's maximum, share one label. The selected object's markers are green, like its shape. Readings with names (`Point 1: 25.2 °C`, `max: 29.2 °C`) appear below the preview. Points and the centre use a 3×3 neighbourhood mean; a point whose own pixel is uncertain shows `–` and has no marker. Lines and areas show their local minimum and maximum. Extrema skip uncertain or unavailable readings. `Highlight selected area` keeps the selected rectangle in colour and makes its surroundings greyscale. Orientation transforms apply to the image, shapes and crosses together; only the temperature labels stay upright. Shapes, crosses and labels are drawn over the image at the screen's resolution, so they stay sharp at any Scale and on a high-density display: lines are 1.5 screen points wide and labels 12 points tall however large the image is. They are part of a picture only when you export one ([PNG](#export-a-photo-as-png) or [MP4](media-user.md)) with **Measurements** on.

`Temperature unit` selects °C, °F or K for readouts, colour bounds and alarm thresholds. Manual palette bounds and correction inputs retain their explicitly labelled °C units. Alarm thresholds accept negative values and one decimal place. Commit a threshold with `Apply threshold`; `Enable alarm` is separate from triggering. The status distinguishes `Alarm disabled`, `Alarm enabled — below threshold` and `Alarm triggered`. Certain pixels at or above the threshold trigger it, with 0.5 °C hysteresis. Sound plays only while triggered during capture or photo analysis, and stops on disable, Stop or leaving the viewer. After Stop → Start, the alarm waits for a frame from the new session; a retained image cannot trigger it. In photo analysis, `Stop` disables `Enable alarm` and silences sound while keeping the photo and measurement objects editable. Re-enable the alarm explicitly to resume photo warnings. Browser audio permission may be needed. `Isotherm above threshold` paints matching certain pixels red independently of the alarm switch.

## Watch readings over the last minute

The chart under the readings shows whether something is warming up, cooling down or stable. It has one line for each value listed in the readings: `min`, `max` and `centre` while their shortcuts are on, each point (`Point 1`), and the minimum and maximum of each line and area as two lines (`Line 2 min`, `Line 2 max`). The legend below names them. A line keeps its colour while it is on the chart; the fifth to eighth lines are also dashed, the next eight dotted, the eight after them dashed again and so on, which helps to tell lines apart when their colours look alike, for example with colour blindness.

The chart covers the last 60 seconds and ends at the newest frame, `now`. The temperature axis fits the values shown, in the unit chosen in `Temperature unit`, and never spans less than 1 °C, so the noise of a stable reading does not look like a large change. Changing the unit redraws the whole chart.

- Where a reading was `–`, its line has a gap. A single value between two gaps is a dot.
- A measurement you add starts its line at that moment. One you delete, or a shortcut you turn off, stops its line, which disappears once its last value is a minute old.
- Moving a measurement or changing the host correction affects its line from that frame on; the earlier values stay as they were read.

The chart follows the camera, the demo and a recording being played, in the recording's own time at any playback speed, and stands still while playback is paused or after Stop. It starts again when you press Start, open another recording or move a recording back, and when more than a minute lies between two frames. When no frames are drawn for less than a minute, a straight line joins the values before and after that time, which says nothing about the temperatures in between. This happens when you move a recording forward, when the camera sends no frames for a while, and when the browser tab is in the background. The chart is hidden until two frames have values, for a photo, and in a mode without temperature data. It is not stored in photos or recordings and cannot be exported.

## See the temperature along a line

With at least one line, the Readings card also shows a line's profile: the temperature along it in the current frame. It shows where on the line the heat is, how steep an edge is, and whether there is one hot spot or several.

The name above the chart, such as `Line 2`, says which line it is: the selected one. While a point, an area or nothing is selected, the profile stays with the line it showed last, or goes to the first line when that one is deleted.

- The horizontal axis is the position along the line in pixels of the thermal image, from its start, `A`, to its end, `B`. The same two signs stand beside the ends of the line on the image, so the direction is clear however the image is rotated or mirrored. On a slanted line the position is measured along the line, so an edge looks as steep as on a horizontal one: a line 8 pixels across and 6 down is 10 px long.
- The temperature axis fits the values shown, in the unit chosen in `Temperature unit`, and never spans less than 1 °C.
- `min` and `max` mark the same pixels and temperatures as in the readings.
- An uncertain pixel, or one without a temperature, leaves a gap. A single value between two gaps is a dot. When the line has no certain pixel, the chart says `no certain temperature`.

Point at the profile to see the position and the temperature there above the chart, such as `37.5 px · 21.4 °C`, and a ring around the same place on the image. With a finger, touch the chart and move sideways. From the keyboard, move the focus to the chart with Tab, then use the arrow keys for the next or previous pixel, Page Up and Page Down for ten pixels, and Home and End for the ends of the line. The ring disappears when the pointer or the focus leaves the chart. A screen reader reads the place when you press a key, not every time the temperature there changes.

The profile follows the camera, the demo, a recording being played and a line being dragged, and it also works for a paused recording and a photo. It shows current temperatures in Difference and Peak hold too. It is hidden without a line and in a mode without temperature data. The profile, the signs and the ring are not part of photos, recordings or exports.

## See a line over the last minute

The buttons above the profile of a line switch between **Profile** (default), the current frame, and **Last minute**, a map of the whole line over the last 60 seconds. The map shows how heat spreads along the line, for example along a trace on a circuit board, a pipe or underfloor heating.

- The horizontal axis is time. It covers the last 60 seconds and ends at the newest frame, `now`.
- The vertical axis is the position along the line, from its start, `A`, at the top to its end, `B`, at the bottom, in the same pixels as on the profile.
- The colour is the temperature. The bar above the map shows the colours with the lowest and highest temperature of the range, in the unit chosen in `Temperature unit`. They are the palette and the range of [Temperature](#see-what-changed-or-how-hot-each-spot-got): in that mode a colour means the same on the map and in the image. In Difference and Peak hold the image has other colours and the map stays as it is.
- Uncertain pixels, pixels without a temperature and times without frames are empty and show the background. A frame fills the time up to the next one, but at most 1 second. While the camera gives no readings, for example during a change of its gain, the profile is hidden, but the map stays and has a gap there.

Changing the palette or the range colours the whole map again from the temperatures. With the automatic range this happens in every frame, so the colour of an old temperature changes when the scene gets warmer or colder; `Lock scale` or a manual range keeps the colours still.

Point at the map to see the time, the position and the temperature there, such as `−12.4 s · 37.5 px · 21.4 °C`, and a ring around the same position on the image. The ring on the image marks the position only: the image shows the current frame. With a finger, touch the map and move sideways. From the keyboard, move the focus to the map with Tab, then use the left and right arrow keys for a second earlier or later (with Shift a tenth of a second), Home and End for the start of the minute and the newest frame, the up and down arrow keys for the previous or next pixel of the line, and Page Up and Page Down for ten pixels. A place without a temperature says `no certain temperature`, and a time without frames `no frame`.

On a screen with fewer columns than there were frames in the minute, each column shows the newest of its frames. The map has a row for every pixel of any line on a 256 × 192 image. Only when the page is zoomed out below 100 % can a long line have more pixels than there are rows; then some are not drawn, and the profile shows them all.

The history is collected while the line's profile or map is shown, so the map already has the past when you switch to it. It follows the camera, the demo and a recording being played, in the recording's own time, and stands still while playback is paused or after Stop. It starts again:

- when you press Start, open another recording or move a recording back, and when more than a minute lies between two frames, like the [chart of the readings](#watch-readings-over-the-last-minute);
- when another line is shown, the line is moved or resized, or the size of the frame changes.

The palette, range, unit, colour mode, rotation and mirroring do not start it again. Neither does a change of the host correction: it applies from that frame on, and the earlier temperatures stay as the profile showed them.

A photo has only one frame, so **Last minute** is disabled for it (`The last minute needs more than one frame; a photo has one.`) and its profile is shown. The map is not stored in photos or recordings and cannot be exported.

## Apply host correction

Initially the viewer preserves the camera correction stored with thermal frames. Desktop exact capture uses the correction read from the camera. Browser capture still requires declared factory settings. Edit emissivity (0.01–1.00), offset (-20–20 °C) and reflected temperature (-20–120 °C), then press `Apply correction`. Invalid or blank inputs cannot be applied. These inputs use the core fourth-power host model relative to the stored camera state, so an existing camera correction is not applied twice. If the desktop app cannot read the camera's emissivity or reflected temperature, the viewer shows "Camera correction could not be read. Readings are shown as the camera reported them; Host correction is not applied." Readings, photos and recording continue with the camera's own correction, and Host correction resumes once a later read succeeds: the app retries after 1 second, then less often, up to every 30 seconds.

`Reset parameters` explicitly applies emissivity 1, offset 0 and reflected temperature 25 °C, matching the reference reset. Core's general default reflected temperature remains 20 °C; the viewer's reset deliberately uses 25 °C. Ambient temperature is displayed as 25 °C but disabled with `Ambient correction unsupported. No camera commands are sent.` It has no effect. This is the host panel; desktop camera ambient temperature is separately available under `Camera commands`.

## Analyze a saved photo

Choose `Open thermal photo` and select a photo: a one-frame `.irvis` file. Loading stops live capture and shows the photo as it was captured: its rotation, mirrors, measurements, tracking shortcuts, unit, threshold and host correction come back, and you can edit, add and delete points, lines and areas just as for a live frame. The palette and the temperature range stay as you set them, whatever palette the photo names, even one this version of irvis does not know, and the alarm stays off until you turn it on. `Start` brings back the orientation and measurements the live view had before you opened the photo; the alarm switch stays as it is. A previous camera capture error does not appear in photo analysis or silence its alarm. Errors rendering the photo still appear and silence the alarm. Returning with `Start` restores camera error reporting. A file that is not an `.irvis`, such as a PNG, is rejected with `Photo import failed:` followed by the reader error, for example `IrvisError: not an .irvis file: the signature is missing`. A rejected import leaves the current source and its alarm running. `Start` returns to capture.

## Capture and reopen a photo

After a frame is displayed, press `Capture photo`. The photo is a one-frame `.irvis` file named `irvis-<date and time>-<id>.irvis`: the frame's temperatures, lossless and unrotated, with the palette, range, unit, host correction, rotation, mirrors and measurements beside them. It holds no picture; the gallery draws one from the temperatures. The source data stay uncorrected and the host correction is stored separately, so analysis does not apply a correction twice.

`Saving photo…` becomes `Saved <filename>` only after storage commits, and the photo gallery opens. Each capture creates a separate file, including captures made while analyzing another photo. The original is never overwritten. `Photo capture failed:` reports rendering or storage failures without stopping live capture. Hosts without photo storage show `Photo storage is unavailable in this host.`

The photo-only gallery shows a preview of each photo, drawn as captured with its measurements, and `Analyze`, `Download`, `Export PNG of`, `Annotate` and `Delete` actions for each filename. Analyze opens it as in [Analyze a saved photo](#analyze-a-saved-photo). Download saves a copy of the `.irvis` file: the browser asks where or downloads it, and the desktop app opens the system's save dialog. Cancelling saves nothing. Delete removes that gallery record immediately; it does not remove downloaded files or close an already open analysis. A failed deletion keeps the entry visible and reports `Gallery error:`. Close and reopen Gallery to retry a failed list operation.

The app saves photos locally: in this browser/site, or in the desktop app's own data directory. They survive reloads and camera/profile switches, but clearing app/site data or browser eviction can remove them. Download important photos for backup. Gallery contents are not synchronized between the browser and desktop app.

## Export a photo as PNG

A PNG is a picture to share, not a photo to analyze: it holds no temperatures and no measurements you can edit, and irvis does not open it. Set the gallery's **PNG export** options, then choose **Export PNG of** beside a photo:

- **Measurements** (on by default) draws the photo's shapes, crosses and temperature labels on the picture; off, the picture shows the scene only.
- **Upscale** makes the picture 1× (default, the sensor's size, for example 256 × 192), 2× or 4× as large. The measurements are drawn after enlarging, so they stay sharp at 2× and 4×.
- **Smooth export** (off by default) interpolates the enlarged picture instead of keeping square pixels.

The picture uses the palette, range, unit and orientation the photo was captured with. It is saved where you choose, under the photo's name with `.png` instead of `.irvis`. A failure shows `Gallery error:`.

## Record, play and export video

The Recordings section supports `.irvis` capture, playback, microphone audio and MP4 export. See the [recording guide](media-user.md) for storage notices, thresholds and backup options. The All, Photos and Videos buttons in the Photos card (the `Gallery filter` group) choose what the gallery and the recording list show, and open the gallery. Recording thumbnails are previews; a black image alone does not mean the file is damaged. Open the recording to inspect it.

## Annotate a saved photo

In Gallery, choose **Annotate** beside a photo. It starts from the photo's PNG with the current **PNG export** options. Pick an annotation colour and size. Enter text, then click its position; leave text empty to draw with the pointer. **Undo annotation** and **Redo annotation** change only the annotation draft. **Export flattened PNG** saves a separate image without temperature data. Keep the original photo for temperature analysis; annotations never overwrite it. Draft annotations are not retained after leaving the editor.

Opening a recording restores its saved temperature correction. Playback and seeking follow saved correction changes. **Apply correction** or **Reset parameters** overrides that correction for the currently open recording; the override remains when seeking. Reopen the recording to follow its saved correction again. Files without saved correction use their recorded camera correction unchanged.

Desktop Camera commands use the selected profile’s allow-list. They require USB access to exactly one matching camera. Unavailable USB access reports `Camera control is unavailable`; browser commands remain disabled. Camera state is read on connect and after commands. Selecting a gain without a verified conversion disables readings.

After plugging in a camera, press the refresh button next to Source and pick it in Source. Refreshing does not stop a running capture. The selected camera is recognised by its name: if it moved to another place in the list, it stays selected. A selected camera that is no longer listed stays selected as `<name> (disconnected)`, for example `USB Camera (disconnected)`, and Start is disabled until it is listed again or you pick another source; another camera that took its place in the list is not chosen instead, unless it has the same name. Cameras with the same name, such as two `USB Camera`s, cannot be told apart, so check the Source after plugging one in or out. If listing fails, the page shows `Cameras unavailable:` followed by the reason, for example `Cameras unavailable: Camera access requires HTTPS or localhost.` on the web over plain HTTP, also while Demo is selected, because it explains why Source lists no camera. If the camera's gain cannot be read, readings stay unavailable until a successful state read after reconnecting or sending another camera command.

## Change camera correction

In the desktop app, start the camera and open `Camera commands`. The panel shows the reported gain and current values separately from requested values. Set camera emissivity or atmospheric transmittance from 0.5 to 1 (resolution 1/128), or reflected temperature from −20 to 120 °C and ambient temperature from −20 to 50 °C (whole-kelvin resolution), then press the corresponding Apply button. Requests are rounded to the camera's resolution and confirmed by readback. The initial requested values are 1 for ratios and 26.85 °C for temperatures; they are not a claim about the connected camera's current values.

These settings change thermal data in the camera. Unedited readings preserve that correction; Host correction edits emissivity relative to the camera setting using the documented approximate model. On the tested TOOLTOP T7, settings survive connection close/open but reset after USB power removal. Camera distance and camera-side temperature adjustment remain disabled; a software temperature offset is available under `Host correction`. Browser camera controls remain disabled.

`Reset camera correction` under Camera commands sets emissivity to 1 and reflected/ambient temperature to 24.85 °C (298 K, the value Android labels 25 °C). It then clears Host correction, including its offset. Gain and atmospheric transmittance remain unchanged. Wait for confirmation; if a write fails, earlier settings may already have changed and the error is shown. This reset does not save settings across USB power loss.

For manual temperature range selection, use `High gain` for the vendor's Low range and `Low gain` for its High range. `Auto sensor range` starts in high gain and switches after 100 consecutive frames above 160 °C or below 150 °C, following 100 settling frames. `Manual sensor range` keeps the current confirmed gain and allows manual selection. Stop or a command error ends Auto. Gain changes preserve atmospheric transmittance; the Android app instead selects its own device-specific values.

Readings above 160 °C in high gain or below 90 °C in low gain are uncertain and excluded from measurements and alarms. Their raw pixels and uncertainty mask remain in photos and recordings. These limits follow the vendor display and do not guarantee absolute accuracy.
