# Sticker Studio

A small web app for making print-and-cut sticker sheets on **Silhouette** cutters, with no Silhouette Studio
needed. Drop in your art, tweak the cut lines and layout, print the sheet, and the browser drives the cutter
directly over **WebUSB**.

Built and tested against the **Portrait 4** with the **Electrostatic (ES) mat** and **Auto Sheet Feeder (ASF)**.
Cameo 5, Cameo 5 Plus, Cameo Pro Mk II, Cameo 4 and Portrait 3 profiles are included too.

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
* **Cut** over WebUSB:
  * **Auto Sheet Feeder**: runs every page × copies, up to 20 sheets and a 4.4 mm stack. Each sheet is loaded
    (`AF0`), its marks read, cut with that page's design, then ejected (`AH0`). A reverse-order option is included.
  * mats and the ES mat: cut the current page, or all pages with a pause to swap sheets in between
  * **ES mat**: selects the ES mat (`TG13` / `TG12`), switches the cutter's electrostatic grip on and off
    (`TR0,1` / `TR0,0`), shows whether the mat is detected, and caps speed at 10 cm/s while it's in use
  * sticky mats or no mat
  * material presets taken from Silhouette's own material library (sticker paper, clear, glitter, holo, printable vinyl…)
  * pause, resume, cancel, a live command log and a raw GP-GL console
* **Simulator**: runs the whole job against a virtual Portrait 4 and animates the tool path on the sheet, so you
  can check a job without wasting media.

## Use it

Open the GitHub Pages site in **Chrome or Edge** on desktop. WebUSB isn't available in Firefox or Safari.

1. **Add images**, then arrange your sheet.
2. **Print & Cut → Download PDF / Print…** Print at **100% / Actual size**.
3. **Connect cutter (USB)**, choose the feed (ASF / ES mat / mat) and the material, then **Start cutting**.

### USB driver notes

| OS | What to do |
|---|---|
| macOS | Works out of the box. Quit Silhouette Studio first so it doesn't hold the device. |
| Windows | Windows binds the cutter to its "USB Printing Support" driver, which Chrome can't claim. Use [Zadig](https://zadig.akeo.ie/) to switch the cutter's interface to **WinUSB**. (Silhouette Studio stops seeing it until you switch back.) |
| Linux / ChromeOS | Unload the `usblp` kernel module (`sudo rmmod usblp`) and give your user access to vendor `0b4d`, for example with the udev rule from [inkscape-silhouette](https://github.com/fablabnbg/inkscape-silhouette/blob/main/silhouette-udev.rules). |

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

Silhouette desktop cutters speak a dialect of Graphtec GP-GL over a USB printer-class bulk interface.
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
js/cutter/transport.js      WebUSB transport + simulator
js/cutter/driver.js         job runner (status polling, chunking, cancel/pause)
```
