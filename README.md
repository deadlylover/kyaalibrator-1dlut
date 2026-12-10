# kyaalibrator-1dlut

Browser tool for an LG webOS TV's 1D calibration LUT. Part of Kyaalibrator.

**Status: early.** It pairs with the TV and reads the 1D LUT of the active picture mode. Writing is built but hidden until it has been tested on a TV: add `?write=1` to the URL to show the row editor (section 4). It starts from a TV read, a `.cube`, a backup `.json` or unity, edits the LUT row by row and uploads it.

Every upload reads the TV's current LUT first and keeps it (in this browser, and as a state in the editor's history). It is also downloaded as `.json` the first time the page uploads to that TV and picture mode, and whenever the TV holds a LUT the page hasn't seen. If that read fails, nothing is written. Only the picture mode the TV is showing is written.

Live page: https://deadlylover.github.io/kyaalibrator-1dlut/

## Practice TV

No TV? Press **Practice TV** in section 1. It connects to a simulated LG OLED inside the page (nothing is sent anywhere) and opens the editor, even without `?write=1`. Everything works as with a real TV: backups, uploads, continuous upload, read-back checks, the calibration banner, Color Gamut. Each picture mode has its own LUT, kept in this browser until you press **Reset practice TV**.

Section 2 shows the practice TV's screen (in the editor it sits above the chart; click a step on it to pick that level): a test pattern (near-black steps, greyscale, ramps) drawn through the LUT of the mode on screen and a panel with flaws to fix: coarse steps near black, blue that doesn't light below about 2 %, green slightly hot in the mids, red slightly low near white. **Preview boost** brightens the picture so shadow steps are visible on a normal monitor. You can switch picture mode (as with the remote) and make the TV hide its mode from apps, as 2024 and later TVs do.

## Use

1. Same network as the TV. Enter the TV's IP and press **Connect**.
2. The first time, the browser has to accept the TV's self-signed certificate: open `https://<tv-ip>:3001`, click past the warning (Chrome: Advanced → Proceed), come back and press Connect again.
3. Accept the pairing prompt on the TV. The pairing key is kept in this browser only (`localStorage`).
4. **Read 1D LUT**, then download it as `.cube` or a raw `.json` backup.
5. To write (only with `?write=1`): load a LUT into the editor, edit it, then **Back up, then upload**. To go back, pick an earlier state (or the backup on the Uploads tab) and upload that.

Chrome may also ask to allow access to devices on your local network.

## Editor (`?write=1`)

The editor works on the TV's own values: 0–32767 per row and channel ("words", one 10-bit code step ≈ 32 words). What you see is exactly what uploads. Values can be shown and typed as words, 10-bit codes or percent.

- **Pick rows** in the chart or the **Table** tab (every row, or one line per input level), or pick an input level on the strip under the chart (8-bit level or 10-bit code). In video range a level reads one whole row, so that is the row you edit. With full-range RGB the exact row isn't known and a level is shown between its two nearest rows; a nudge there moves both, weighted by distance. The strip and the table mark where a step differs from an untouched table's (grey: the same as the one below, blue: under half, purple: over twice), and the buttons above the table jump to the next one. These are not errors: a table often needs uneven steps to even out the panel (for example to step over a level it posterises), so go by the screen.
- **Input signal** (the **Input** button under the chart, or **⚙ Chart**). Which row a level reads depends on what the TV is fed and on its Contrast. Pick video range (players, consoles), full-range RGB (PC, Mac), full-range RGB at Contrast 100, or a custom line; see [Row mapping](#row-mapping) for what was measured. This only moves the guide; it never changes the table. In video range, 65 rows are read by no code. They show as hollow dots on the chart, as gaps in the 10-bit strip and as **–** in the table. Changing one alone changes no plain grey, but keep it in line with its neighbours, because another Contrast or source reads different rows. If you aren't sure what your source sends, use your eyes: continuous upload shows whether a row you edit is one the picture reaches.
- **Nudge** with ↑/↓ or the buttons: 1 word to 4 codes, or 0.1–5 % of the row's value (⇧ ×10), on all channels (W) or R, G, B alone. The default is 1 code (32 words) with an 8-row feather: shadow fixes typically move rows by hundreds of words, and a percent step barely moves a crushed row (a few % of almost nothing). **Feather** fades the change over neighbouring rows. After every edit each channel stays non-decreasing: a raise pushes the rows above up, a lower pulls the rows below down. **Locked** rows never move.
- **Tools** (above the chart; a line under them explains the active one): Select, Raise / lower (drag the selection up or down), Draw (draw the curve; with several channels their average follows the pointer and each keeps its offset, so white balance holds), Restore (brush rows back to the compare state). Also: type a value, and under **Shape ▾** a straight line between the ends, a straight line from black that keeps that row's R:G:B, or revert to compare.
- **⚙ Chart** picks what the chart shows: change from identity, output value, step from the row below, or change from the compare state. It also holds the units (words, 10-bit codes, %), which curves to draw, the strip's 8-bit or 10-bit levels and the input signal. **Compare** with what the TV last held, the LUT as it was loaded, or any state. **A/B flip** (TV ▾) uploads the compare state and the current state in turn.
- **History** works like a painting program: undo / redo, and nothing is lost (an edit after an undo starts a branch). A run of nudges on the same rows is one step. **★ Save state** names a state so it's easy to find, compare against or upload later.
- **Timeline:** dots are edits, blue squares loaded LUTs, purple diamonds LUTs that came from the TV, filled circles uploads (green verified, amber not verified, red failed), a hollow red ring an upload stopped before it wrote anything, a purple ring a TV read, a gold star a save state. The ringed mark is where you are; faded marks are on another branch. Click a mark to go there.
- **Continuous upload** keeps the TV in calibration mode while you edit (on the Practice TV it is the big **Continuous upload to Practice TV** button, the natural way to use it; it only ever changes the simulated TV). It backs up once and sends `CAL_START` once (the TV shows its calibration banner once), then writes each change about 0.15 s after you stop, with no banner, and reads it back. It ends (`CAL_END`) when you press **Stop continuous upload**, after the idle limit with no edits, keys or clicks (2–30 min, 5 by default, with a 30 s warning), on Disconnect, when another LUT is loaded, or when a check fails (the idle limit is under TV ▾). Don't change the picture mode while it is on: the TV keeps writing to the mode it started in while showing another. Before every write it checks that the screen still shows what it last wrote, and ends without writing if not. If the page closes or crashes during continuous upload, it sends `CAL_END` on the way out if it can, and the next connect from this browser sends it otherwise.
- **Session** (the button next to the editor's title, showing when it last saved): every state, save state, upload and lock autosaves in this browser and comes back after a reload. Export it as `.json` to keep it or move it, import one, tidy up, or start a new session. **Send CAL_END** (TV ▾) is there in case an interrupted upload or continuous upload session left the TV in calibration mode. **? Help** has a getting-started guide and the keyboard shortcuts.

## How it works

webOS SSAP over `wss://<tv>:3001`: register, then `ssap://externalpq/getExternalPqData` with `GET_1D_DPG_DATA`. The reply is 3 × 1024 little-endian uint16, channel-major (all R, then G, then B), scaled by 1/32767.

Upload is `ssap://externalpq/setExternalPqData`: `CAL_START` (picMode) → `1D_DPG_DATA` (same packing, `dataOpt: 1`) → `CAL_END`, then a read-back to verify (retried for up to a second, because the TV answers a write a little before it applies it). Calibration mode is required: outside it the TV answers a 1D write with success but doesn't apply it, so only the read-back proves an upload landed. `CAL_END` goes out whenever `CAL_START` did, even if the upload failed or `CAL_START` got no answer. Inside calibration mode each write applies at once (read-back matches within about 50 ms, but a read sent the moment the write is answered can still show the old table). Calibration mode lasted over 11 minutes in testing with no timeout, survives a closed connection, and survives a picture-mode change: writes keep going to the mode named in `CAL_START`, while reads return the mode on screen. Calibration mode also switches Color Gamut to Native; with `?write=1`, **Color Gamut → Auto** in section 2 puts it back (through a blank alert that flashes on the TV). Some firmware won't tell apps the picture mode; then section 2 asks which mode the TV is showing (remembered per TV), and that name goes to `CAL_START`.

### Why the iframe

The TV closes any WebSocket whose `Origin` is an http(s) site with `1008 invalid origin`, including GitHub Pages and localhost. It accepts no Origin, `null`, `file://` and `chrome-extension://`. So `index.html` is a thin shell that runs the tool (`app.html`) in a sandboxed iframe without `allow-same-origin`: the frame's origin is opaque and its socket sends `Origin: null`. The frame has no web storage of its own, so the shell keeps the TV IP and pairing key in its `localStorage` (`lgweblut.*`) and hands them over with `postMessage`.

### Row mapping

Measured on one LG C4 in SDR at **Contrast 85, Black Level 50**. Contrast and Black Level act before the 1D LUT, so other settings read other rows. At Contrast 100, row = code.

**Video range**, 10-bit, codes 64 (black) to 940 (white):

```
row = (4399 * (code - 64) + 2048) >> 12
```

- 876 of the 877 codes were read and all of them match. Use the whole formula: 4399/4096 is about 1.074, but multiplying by 1.074 and rounding gets 11 codes wrong.
- Each code reads one whole row; there is no blending between rows. Row 472 was changed on its own and no code moved.
- White is row 941. Codes above 940 clip to it.
- The scale is a little over 1, so 65 rows (7, 22, 36 … 936) are read by no code.

**Full-range RGB** (a Mac's HDMI output): row ≈ 0.92 × code, with black on row 0 and white on about row 941. This has not been read code by code, so the exact rounding and any skipped rows are unknown.

Rows 942–1023 are headroom at these settings. The factor comes from the Contrast setting. It is not a conversion from full to video range, as earlier versions of this page said.

### Shadow solve

`lut.js` includes a shadow solve: measure a straight-line shadow table, fit the readings with isotonic regression, invert per row to the target, ease into the untouched curve, and keep every channel non-decreasing. It also includes a shadow-preset splice. There is no smoothing filter. It keeps the scale it was measured with, row = 940/1023 × code for full-range RGB, which is within a fifth of a row of the line above in the rows it touches.

### Tests

```
node --test test/*.test.js
```

When changing `app.html` or any script, bump its `?v=`: `app.html?v=` in `index.html` (where it sets the iframe `src`), and `lut.js?v=`, `editor.js?v=`, `practice.js?v=` and `practice-c4.js?v=` in `app.html`. A bump in `app.html` changes `app.html`, so bump that too. Pages lets browsers cache files for 10 minutes and the hard refresh only reloads the outer page.
