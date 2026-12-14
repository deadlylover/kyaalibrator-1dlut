# kyaalibrator-1dlut

Browser tool for an LG webOS TV's 1D calibration LUT. Part of Kyaalibrator.

**Status: early.** It pairs with the TV and reads the 1D LUT of the active picture mode. The row editor (section 4) is always there: it starts from a TV read, a `.cube`, a backup `.json` or unity and edits the LUT. Writing to a real TV is off until it has been tested more: without `?write=1` in the URL, Upload, Continuous upload, A/B flip, the test patterns and Color Gamut → Auto are shown but disabled.

Every upload reads the TV's current LUT first and keeps it (in this browser, and as a state in the editor's history). It is also downloaded as `.json` the first time the page uploads to that TV and picture mode, and whenever the TV holds a LUT the page hasn't seen. If that read fails, nothing is written. Only the picture mode the TV is showing is written.

Live page: https://deadlylover.github.io/kyaalibrator-1dlut/

## Practice TV

No TV? Press **Try the Practice TV** at the top. It connects to a simulated LG OLED inside the page (nothing is sent anywhere) and can be written even without `?write=1`. Everything works as with a real TV: backups, uploads, continuous upload, read-back checks, the calibration banner, Color Gamut. Each picture mode has its own LUT, kept in this browser until you press **TV settings ▾ → Reset practice TV**.

On the Practice TV the **TV test pattern** strip shows what the simulated TV shows: the Bars around your pick, drawn through the LUT of the mode on screen and a panel with flaws to fix: coarse steps near black, blue that doesn't light below about 2 %, green slightly hot in the mids, red slightly low near white. Click a bar to pick that level. **Brighten** under the strip makes shadow steps visible on a normal monitor. **TV settings ▾ → Practice TV** switches picture mode (as with the remote), picks the panel, can make the TV hide its mode from apps, as 2024 and later TVs do, and resets it.

## Reference screen (phone)

`ref.html` turns a phone or tablet into a guide to hold next to the TV: it shows the grey levels a correctly set up TV should show (BT.1886: gamma 2.4 with an OLED's black), at the same codes as LG's test pattern. Match the phone's brightness to the TV on a full field (white or 50 %), then compare the near-black Bars by eye. The editor's **📱 Same levels on a phone** link (under TV test pattern) opens it on the levels you picked.

Each level is drawn as the light it should give, through the browser's colour management (it assumes the screen shows sRGB with the sRGB curve, as Apple's devices do). Near black that light is finer than the screen's 8-bit steps, so each patch mixes two neighbouring steps pixel by pixel to the exact average. An iPhone can't show a web page truly full screen: Add to Home Screen and open it from there. A phone's own near black isn't perfect either, so it is a guide, not a measurement.

## Use

1. Same network as the TV. Enter the TV's IP and press **Connect**.
2. The first time, the browser has to accept the TV's self-signed certificate: open `https://<tv-ip>:3001`, click past the warning (Chrome: Advanced → Proceed), come back and press Connect again.
3. Accept the pairing prompt on the TV. The pairing key is kept in this browser only (`localStorage`).
4. **Read 1D LUT**, then download it as `.cube` or a raw `.json` backup.
5. To write (only with `?write=1`): load a LUT into the editor, edit it, then **Back up, then upload**. To go back, pick an earlier state (or the backup on the Uploads tab) and upload that.

Chrome may also ask to allow access to devices on your local network.

## Editor

The editor works on the TV's own values: 0–32767 per row and channel ("words", one 10-bit code step ≈ 32 words). What you see is exactly what uploads. Values can be shown and typed as words, 10-bit codes or percent.

- **It starts simple:** White balance → 220-point, one level at a time. **⚙ Chart → Advanced** turns on the rest, each on its own: level ranges and Spread; LG's 2-point and 22-point tabs and LG's own table; and row editing (the tools on the chart, the Rows panel, locks, typing values in the table, more zoom controls). The bullets below that describe row editing need it on.
- **Pick rows** in the chart or the **Table** tab (every row, or one line per input level), or pick an input level on the strip under the chart (8-bit level or 10-bit code). A level reads one whole row, so that is the row you edit. The strip and the table mark where a step differs from an untouched table's (grey: the same as the one below, blue: under half, purple: over twice), and the buttons above the table jump to the next one. These are not errors: a table often needs uneven steps to even out the panel (for example to step over a level it posterises), so go by the screen.
- **Input signal** (the **Input** button under the chart, or **⚙ Chart**). Which row a level reads depends on what the TV is fed and on its Contrast. It starts on video range (players, consoles), which uses the measured formula. The others are full-range RGB (PC, Mac; marked **≈** because a level could be one row off), full-range RGB at Contrast 100, or a custom line; see [Row mapping](#row-mapping) for what was measured. This only moves the guide; it never changes the table. In video range, 65 rows are read by no code. They show as hollow dots on the chart, as gaps in the 10-bit strip and as **–** in the table. Changing one alone changes no plain grey, but keep it in line with its neighbours, because another Contrast or source reads different rows. If you aren't sure what your source sends, use your eyes: continuous upload shows whether a row you edit is one the picture reaches.
- **Nudge** with ↑/↓ or the buttons: 1 word to 4 codes, or 0.1–5 % of the row's value (⇧ ×10), on all channels (W) or R, G, B alone. The default is 1 code (32 words) with an 8-row feather: shadow fixes typically move rows by hundreds of words, and a percent step barely moves a crushed row (a few % of almost nothing). **Feather** fades the change over neighbouring rows. After every edit each channel stays non-decreasing: a raise pushes the rows above up, a lower pulls the rows below down. **Locked** rows never move.
- **Tools** (row editing; above the chart, and a line under them explains the active one): Select, Raise / lower (drag the selection up or down), Draw (draw the curve; with several channels their average follows the pointer and each keeps its offset, so white balance holds), Restore (brush rows back to the compare state). Also: type a value, and under **Shape ▾** a straight line between the ends, a straight line from black that keeps that row's R:G:B, or revert to compare.
- **⚙ Chart** picks what the chart shows: change from identity, output value, step from the row below, or change from the compare state. It also holds the units (words, 10-bit codes, %), which curves to draw, the strip's 8-bit or 10-bit levels and the input signal, and **Compare** (the dashed lines) with what the TV last held, the LUT as it was loaded, or any state. **A/B flip** (More ▾) uploads the compare state and the current state in turn.
- **White balance** (the right-hand panel) is 220-point (one point per 8-bit video level) and 877-point (one per 10-bit video code), plus LG's 2-point and 22-point menu with finer steps (⚙ Chart → Advanced); see [White balance](#white-balance).
- **History** works like a painting program: undo / redo, and nothing is lost (an edit after an undo starts a branch). A run of nudges on the same rows is one step. **★ Save state** names a state so it's easy to find, compare against or upload later.
- **Timeline:** dots are edits, blue squares loaded LUTs, purple diamonds LUTs that came from the TV, filled circles uploads (green verified, amber not verified, red failed), a hollow red ring an upload stopped before it wrote anything, a purple ring a TV read, a gold star a save state. The ringed mark is where you are; faded marks are on another branch. Click a mark to go there.
- **Continuous upload** keeps the TV in calibration mode while you edit (on the Practice TV it is the big **Continuous upload to Practice TV** button, the natural way to use it; it only ever changes the simulated TV). It backs up once and sends `CAL_START` once (the TV shows its calibration banner once), then writes each change about 0.15 s after you stop, with no banner, and reads it back. It ends (`CAL_END`) when you press **Stop continuous upload**, after the idle limit with no edits, keys or clicks (2–30 min, 5 by default, with a 30 s warning), on Disconnect, when another LUT is loaded, or when a check fails (the idle limit is under More ▾). Don't change the picture mode while it is on: the TV keeps writing to the mode it started in while showing another. Before every write it checks that the screen still shows what it last wrote, and ends without writing if not. If the page closes or crashes during continuous upload, it sends `CAL_END` on the way out if it can, and the next connect from this browser sends it otherwise.
- **TV test pattern (iTPG)** (above the chart) shows the picked level on the TV itself with LG's built-in test pattern generator (iTPG), so you don't need a pattern source. **Bars** shows the picked level and its neighbours as nine full-height grey bars covering the screen, the picked one wider; **Full field** fills the screen with the picked level alone, for measuring it with a probe. It follows your pick and is **Off** by default; the whole row has an orange ring, with **Bars** in orange, until a pattern is on. A strip under the buttons shows what the TV is drawing (on the Practice TV, as its simulated panel shows it): each bar shaded by your current table (stretched so near-black steps are visible), black labelled, the picked bar marked underneath; click a bar to pick it. Near black, black stays the leftmost bar, next to the first steps. It stays on through uploads and continuous upload, so each edit shows in the pattern, and turns off on Disconnect, when the page closes (if it can) and after the idle limit. Checked on one LG C4 against an external video source: the pattern goes through the 1D LUT, a code reads the same row as a video-range input (64 black, 940 white) and the light of a full field matches the same code from the input within 0.1 %, and the bars within about 1 %. A small patch on a black surround does not: that TV changes the light of a pattern window by what is around it, by up to +12 % near black, so the bars cover the screen. Each change of level, and Off, makes the screen tint magenta (dark levels) or green (bright levels) for one frame; showing the pattern, and uploading under it, don't. Other models and firmware may differ, so the first use asks first. A pattern that sticks after a crash is turned off on the next connect from this browser, or by switching the TV off. On the Practice TV, **through the 1D LUT** (in TV settings ▾) is on, as on the C4; turn it off to see the bars without the table.
- **Session** (the button next to the editor's title, showing when it last saved): every state, save state, upload and lock autosaves in this browser and comes back after a reload. Export it as `.json` to keep it or move it, import one, tidy up, or start a new session (also in Open ▾, and offered when an old session comes back on load). **Send CAL_END** (More ▾) is there in case an interrupted upload or continuous upload session left the TV in calibration mode. **? Help** has a getting-started guide and the keyboard shortcuts.

## White balance

An uploaded 1D LUT greys out the TV's own Gamma and White Balance settings. This panel gives you a menu like LG's that works on top of any table, and it is also a middle way between single rows and LG's coarse sliders.

- **22-point:** pick a level, then move Red, Green, Blue or Luminance. **2-point:** High and Low for each colour. Steps are 1 click (as on the TV), 0.1 click or 1 word. Levels up to 10 % remember their own step, 0.1 click to start with.
- **220-point:** one point for every 8-bit video level from 16 (black) to 235 (white), each on the exact row that level reads in video range (4 to 5 rows apart). Between two levels the change follows a smooth curve that never goes past either of them. Pick a level by typing it into the box between **‹ ›** at the top of the panel, with ‹ › or ← →, or on the chart or the strip (dragging along the chart moves through the levels). With **Level ranges and Spread** on (⚙ Chart → Advanced) you can type a range such as `40-60`, or ⇧-click or drag for one, which moves as one, and **Spread** lets 1–16 levels on each side follow, less and less ([ and ]). Level 16 is video black, so it stays locked until you press **Unlock black**. Level 235 also moves everything above white. A click is 37⅓ words all the way. With another input signal the rows are still right, but the levels shown on the chart aren't these; the panel says so.
- **877-point:** the same with one point for every 10-bit video code from 64 to 940 (1 or 2 rows apart), and a Spread of 4–64 codes. A level is 4 codes, so 8-bit level 17 is code 68. Code 64 is the same black, locked the same way. Both have two steps: **Small** (0.1 click) and **Tiny** (1 word, the smallest the table holds).
- **A point stops at its neighbour.** The table must not fall from one row to the next, so a point can only go so far before the one next to it would have to move as well. The slider stops there and says which point is in the way; the next step the same way pushes the points on that side along, fading out, as few as it needs. ⚙ Chart → Advanced sets this to push at once or never. On a smooth table a level gets a few clicks each way, a code one or two.
- **2-point, 22-point, 220-point and 877-point add up.** A dot on a tab means it has changes. LG's two tabs stay visible while they have changes, even with Advanced off. **Reset ▾ → Reset all white balance** clears all four.
- **Where it applies:** for the selected point the panel gives its peak row, the rows it changes, and the 10-bit codes and 8-bit levels that read them with your input signal. The chart shades those rows by how much of the slider each one gets. **⚙ Chart → WB change** draws only what white balance adds or takes away.
- **It is a layer.** The table under it isn't touched, so a slider moved up and back gives the same words. **Reset ▾** puts the picked level, the tab or everything back to 0, turns white balance off and on to compare, and **Apply to table** makes it part of the table and zeroes the sliders. Undo covers all of it, and it is saved with the session. Row edits go into the table underneath; locked rows hold.
- **Points can move.** Drag a handle along the bottom of the chart or type a row, and add or remove points. **Points ▾** puts LG's 22 back, or lines the levels up with your input signal if Contrast isn't 85.
- **Shape** (2-point and 22-point): **LG** works as the TV does: straight lines between the points, and clicks that get smaller past 30. **Smooth** draws a rounded curve that never goes past a point, with even clicks.
- If a raised colour runs out of range, the panel says which rows are cut off and can lower the other two instead.
- **Start from LG's own table** makes the table the TV would make for a Gamma and Colour Temperature. It is calculated, not read from your TV.

Set Contrast and Black Level on the TV first. They act before the 1D LUT, so changing them later shifts every point.

## How it works

webOS SSAP over `wss://<tv>:3001`: register, then `ssap://externalpq/getExternalPqData` with `GET_1D_DPG_DATA`. The reply is 3 × 1024 little-endian uint16, channel-major (all R, then G, then B), scaled by 1/32767.

Upload is `ssap://externalpq/setExternalPqData`: `CAL_START` (picMode) → `1D_DPG_DATA` (same packing, `dataOpt: 1`) → `CAL_END`, then a read-back to verify (retried for up to a second, because the TV answers a write a little before it applies it). Calibration mode is required: outside it the TV answers a 1D write with success but doesn't apply it, so only the read-back proves an upload landed. `CAL_END` goes out whenever `CAL_START` did, even if the upload failed or `CAL_START` got no answer. Inside calibration mode each write applies at once (read-back matches within about 50 ms, but a read sent the moment the write is answered can still show the old table). Calibration mode lasted over 11 minutes in testing with no timeout, survives a closed connection, and survives a picture-mode change: writes keep going to the mode named in `CAL_START`, while reads return the mode on screen. Calibration mode also switches Color Gamut to Native; with `?write=1`, **TV settings ▾ → Color Gamut → Set back to Auto** puts it back (through a blank alert that flashes on the TV). Some firmware won't tell apps the picture mode; then section 2 asks which mode the TV is showing (remembered per TV), and that name goes to `CAL_START`.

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

**Full-range RGB** (a Mac's HDMI output): row ≈ 0.92 × code, with black on row 0 and white on about row 941. The editor uses the nearest whole row. This has not been read code by code, so the exact rounding is unknown and a code could be one row off.

Rows 942–1023 are headroom at these settings. The factor comes from the Contrast setting. It is not a conversion from full to video range, as earlier versions of this page said.

### LG's white balance rules

Measured on one LG C4 in Filmmaker, SDR, at Contrast 85, Black Level 50, where the TV bakes its menu into the 1D LUT. Other modes and models may differ. Values are words (0–32767).

- **Gamma:** 32767 × (row / 1023)^(power / 2.2), with power 1.9, 2.2 or 2.4. BT.1886 is the 2.4 curve with a small lift in rows 1–12.
- **Colour Temperature:** a gain of n/192 for each colour, in half steps of n.
- **2-point High:** adds half a click to n, so it scales the whole colour.
- **2-point Low:** 32 words a click. It starts above row 102, is full from 256 to 614 and ends at 819.
- **22-point:** a level peaks at row round(942 × level) and falls in a straight line to nothing at the neighbouring levels. A click is 37⅓ words up to 30 clicks, then 24 (32 past 50, when a colour and Luminance add up), times n/192.

With whole clicks the LG shape rebuilt 195 of 198 tables read from the TV word for word. The other three had red High raised past full scale.

### Shadow solve

`lut.js` includes a shadow solve: measure a straight-line shadow table, fit the readings with isotonic regression, invert per row to the target, ease into the untouched curve, and keep every channel non-decreasing. It also includes a shadow-preset splice. There is no smoothing filter. It keeps the scale it was measured with, row = 940/1023 × code for full-range RGB, which is within a fifth of a row of the line above in the rows it touches.

### Tests

```
node --test test/*.test.js
```

Some tests compare with measurements and reference code that aren't in this repo. They are skipped unless their environment variable is set (`LG_SHADOW_RUN`, `LG_SHADOW_PRESET`, `LG_SPLICE_PY`, `LG_WB_RUNS`, `LG_WB_PY`).

When changing `app.html` or any script, bump its `?v=`: `app.html?v=` in `index.html` (where it sets the iframe `src`), and `lut.js?v=`, `editor.js?v=`, `practice.js?v=`, `practice-c4.js?v=` and `ref.html?v=` (the phone link) in `app.html`. A bump in `app.html` changes `app.html`, so bump that too. Pages lets browsers cache files for 10 minutes and the hard refresh only reloads the outer page.
