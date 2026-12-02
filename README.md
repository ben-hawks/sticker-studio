# Sticker Studio

A small app for making print-and-cut sticker sheets on **Silhouette** cutters, with no Silhouette Studio
needed. Drop in your art, tweak the cut lines and layout, print the sheet, and send it to the cutter over
USB or Bluetooth, from the browser or a small desktop app.

Built for the **Portrait 4** with the **Electrostatic (ES) mat** and **Auto Sheet Feeder (ASF)**.
Cameo 5, Cameo 5 Plus, Cameo Pro Mk II, Cameo 4 and Portrait 3 profiles are included too.

> **Early days:** so far everything has been tested against a simulated cutter, not real hardware. Do a test cut
> on scrap media first, and please [open an issue](https://github.com/ben-hawks/sticker-studio/issues) with what you see.

> This is not a replacement for Silhouette Studio. It does only the print-and-cut sticker workflow, and it
> doesn't reproduce any of Studio's paid (Designer / Business edition) features.

## Features

* **Import** PNG, JPG, WebP, GIF or SVG. Drag and drop, paste or use the file picker.
* **Cut lines**: contour (offset border with smoothing), rounded rectangle, square or circle.
  JPGs and other images without transparency have their solid background removed automatically.
* **Border fill and bleed**: prints a white (or any colour) border that runs slightly past the cut line, so small
  registration errors never leave a hairline of white.
* **Layout**: move, scale and rotate on the sheet; duplicate; fill the sheet with copies; arrange in rows;
  live warnings when art overlaps the registration marks. Undo/redo, autosave, and project files (`.stickers`).
* **Multiple pages**: up to 20 pages, the Auto Sheet Feeder's capacity. Add, duplicate and delete pages, and
  copy/paste stickers between them (Ctrl+C / Ctrl+V; PgUp / PgDn to switch pages).
* **Print**: an exact-size PDF (300 dpi art plus vector registration marks), one sheet per page, with collated copies.
  Each sheet gets a small page number in its bottom margin so you can check the stack order.
* **Cut** over USB (WebUSB) or Bluetooth (Web Bluetooth):
  * **Auto Sheet Feeder**: runs every page × copies, up to 20 sheets and a 4.4 mm stack. Each sheet is loaded
    with the feeder's sensor (`AF1`, Studio's default; fixed-distance `AF0` is available as a fallback), its marks read,
    cut with that page's design, then ejected (`AH0`). A reverse-order option is included.
  * mats and the ES mat: cut the current page, or all pages with a pause to swap sheets in between
  * **ES mat**: selects the ES mat (`TG13` / `TG12`), switches the cutter's electrostatic grip on and off
    (`TR0,1` / `TR0,0`), shows whether the mat is detected, and caps speed at 10 cm/s while it's in use
  * sticky mats or no mat
  * material presets taken from Silhouette's own material library (sticker paper, clear, glitter, holo, printable vinyl…)
  * pause, resume, cancel, a live command log and a raw GP-GL console
* **Simulator**: runs the whole job against a virtual Portrait 4 and animates the tool path on the sheet, so you
  can check a job without wasting media.

## Use it

Use it in **Chrome or Edge** at <https://ben-hawks.github.io/sticker-studio/>, or install a
[desktop app](#desktop-apps). Designing and printing work in any browser. Talking to the cutter needs Chrome or
Edge, because Firefox and Safari don't support WebUSB or Web Bluetooth.

1. **Add images**, then arrange your sheet (add pages if you need more than one).
2. **Print & Cut → Download PDF / Print…** Print at **100% / Actual size**.
3. Connect the cutter (see below), choose the feed (Auto Sheet Feeder / ES mat / sticky mat) and the material,
   then **Start cutting**.

## Connecting your cutter

There are three ways to connect. They all send the same commands, so pick whichever needs the least setup on your computer:

| Your computer | Easiest | Also works |
|---|---|---|
| **Windows** | **Desktop app → Direct USB**: install and go, no driver changes or Zadig | **Bluetooth** in the browser or the app; browser USB needs [Zadig](#usb-from-the-browser-webusb) |
| **macOS** | **USB**: works as is, in the browser or the app | Bluetooth |
| **Linux** | **Desktop app → Direct USB**: the `.deb` or `--install` sets up access for you | Browser USB (one-time script below); Bluetooth behind a Chrome flag |
| **ChromeOS / Android** | **Bluetooth** | USB (usually works) |

Before connecting over USB, **close Silhouette Studio**: only one program can use the cutter at a time.

**Using the Auto Sheet Feeder?** The feeder sits between your computer and the cutter: plug the cutter's USB cable
into the feeder, and the computer's USB cable into the feeder too. Then connect over **USB** (or Direct USB) and pick
the **Auto Sheet Feeder** from the device list. The feeder has no Bluetooth: over Bluetooth, the cutter's roller turns
but the feeder never gets the load command.

Choosing **Auto Sheet Feeder** also switches to settings that work for matless sheets: thicker registration marks
(1 mm × 25 mm), a bottom mark 30 mm from the edge (the cutter can't reach marks closer to the bottom without a mat),
and a mark search that starts at the sheet's edge. Print the sheet *after* choosing the feeder. **Fine-tune feeder**
adjusts how far each sheet is pushed in if your feeder stops short (the Portrait 4 default is a sensor distance of 75).

### Bluetooth

No drivers, no setup. Bluetooth is built into the Portrait 3/4, Cameo 4/5 and Cameo Pro Mk II. Turn on the cutter's
Bluetooth, click **Bluetooth** in Print & Cut, and pick the cutter from the list. It's slower than USB, so
large sheets take a little longer to send.

- **Linux:** Chrome keeps Web Bluetooth behind a flag. Open `chrome://flags`, enable
  *Experimental Web Platform features*, and restart Chrome.

### USB from the browser (WebUSB)

Click **Connect USB** in Print & Cut.

- **macOS, ChromeOS:** works as is.
- **Windows:** Windows ties the cutter to its built-in printer driver, which the browser can't use. **Zadig is only
  needed for USB in the web version.** The desktop app's **Direct USB** and **Bluetooth** both work without it.
  If you do want USB in the browser, use [Zadig](https://zadig.akeo.ie/) once to switch the cutter to the WinUSB
  driver. Silhouette Studio (and the desktop app's Direct USB) then can't see the cutter over USB until you switch it back.
- **Linux:** run this once, then unplug and replug the cutter:

  ```bash
  curl -fsSL https://ben-hawks.github.io/sticker-studio/tools/linux-setup.sh | sudo sh
  ```

  It gives your user access to Silhouette cutters and detaches the kernel's printer driver from them (other
  printers are untouched). It prints how to undo it. **Skip this if you use the desktop app**: Direct USB goes through
  that same printer driver, so the script would get in its way.

### Direct USB (desktop app, Windows and Linux)

Click **Direct USB** in Print & Cut. The app talks to the cutter through your operating system's own printer
driver, so nothing has to be switched or detached:

- **Windows:** nothing to set up. **No Zadig** and no driver changes: it uses Windows' own USB printer driver. If you
  previously switched the cutter to WinUSB with Zadig for the web version, switch it back first (Device Manager →
  the cutter → **Update driver** → *USB Printing Support*, or uninstall the device and replug it).
- **Linux:** the `.deb` (or `--install`) adds one udev rule that lets your user open Silhouette cutters (USB vendor
  IDs `0b4d` / `3844` only). Nothing else on the system changes.

## Desktop apps

Prefer a normal app? Grab one from the [Releases](https://github.com/ben-hawks/sticker-studio/releases) page.
It bundles the whole app and opens it in its own Chrome/Edge window, so it works offline, and it adds
**Direct USB** on Windows and Linux.

| Platform | Download | Install |
|---|---|---|
| Windows 10/11 | `StickerStudio-Setup-<ver>.exe` (or the portable `.zip`) | Run the installer. It installs just for you, with no admin rights needed. |
| macOS 11+ (Intel & Apple Silicon) | `StickerStudio-<ver>-macos.zip` | Unzip and drag to Applications. |
| Ubuntu / Debian | `sticker-studio_<ver>_amd64.deb` (or `arm64`) | `sudo apt install ./sticker-studio_<ver>_amd64.deb` |
| Any other Linux | `sticker-studio-<ver>-linux-x86_64` (or `aarch64`) | `chmod +x` it and run it once with `--install`. That adds a menu entry and, after a password prompt, the udev rule. `--uninstall` removes everything. |

**The apps aren't code-signed yet,** so the first launch shows a warning:

- **Windows** ("Windows protected your PC"): click **More info → Run anyway**.
- **macOS:** right-click the app → **Open**, or go to System Settings → Privacy & Security → **Open Anyway**.

The desktop app needs Chrome, Edge, Chromium or Brave installed, because it uses one of them for its window. It runs a
local server on `127.0.0.1:47816` that only accepts requests from its own window, and quits about 20 seconds after you
close the last window. You can build every package from Linux or macOS with `native/build.sh` (needs Go, Python + Pillow, NSIS,
`dpkg-deb`).

### Or install from the browser

In Chrome or Edge, click **Install app** in the toolbar (or the install icon in the address bar). The web version
then runs in its own window, works offline, and opens `.stickers` project files. It doesn't include Direct USB.

## Run locally

It's a static site with no build step:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. WebUSB needs HTTPS or `localhost`.

## Deploy

It's a static site with no build step, so GitHub Pages serves the repo directly:
**Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
Every push to `main` redeploys. (`.nojekyll` makes Pages serve the files as-is.)

## How it talks to the cutter

Silhouette desktop cutters speak a dialect of Graphtec GP-GL. Over USB they show up as a USB printer, and over
Bluetooth the same byte stream runs through a vendor-specific service.
The base command handling follows the battle-tested
[inkscape-silhouette](https://github.com/fablabnbg/inkscape-silhouette) project. `js/cutter/gpgl.js` holds the
command builders for the ES mat, sheet feeder, mats and registration marks.

## Layout

```
index.html, css/app.css     UI shell
js/main.js                  editor, panels, print + cut workflow
js/sheet.js                 sticker geometry, registration marks, sheet rendering
js/geom/trace.js            mask → distance field → contour cut lines
js/pdf.js                   tiny PDF writer (Flate raster + vector marks)
js/cutter/machines.js       machine table, mats, ASF defaults, material presets
js/cutter/gpgl.js           GP-GL command builders + job planner
js/cutter/transport.js      WebUSB, Web Bluetooth and Direct USB transports, simulator
js/cutter/driver.js         job runner (status polling, chunking, cancel/pause)
js/store.js                 autosave (IndexedDB) + settings
sw.js, manifest.webmanifest offline / installable web app
tools/linux-setup.sh        one-time udev setup for browser USB on Linux
native/                     desktop app (Go): bundles the web app, Direct USB via OS printer drivers, packaging
```

## License

[MIT](LICENSE) © 2026 Ben Hawks

Not affiliated with or endorsed by Silhouette America. "Silhouette", "Cameo" and "Portrait" are trademarks of their
respective owners. Base GP-GL handling follows the approach of
[inkscape-silhouette](https://github.com/fablabnbg/inkscape-silhouette) (GPLv2); no code from it is included.
