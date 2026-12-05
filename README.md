# kyaalibrator-1dlut

Browser tool for an LG webOS TV's 1D calibration LUT. Part of Kyaalibrator.

**Status: early.** It pairs with the TV and reads the 1D LUT of the active picture mode. Uploading is built but hidden until it has been tested on a TV: add `?write=1` to the URL to show it. Upload takes a 1D LUT from a `.cube`, a backup `.json`, the last TV read, or unity. The per-row editor isn't built yet.

Every upload backs up the TV's current LUT first (downloaded as `.json` and kept in this browser), and only writes the picture mode the TV is showing.

Live page: https://deadlylover.github.io/kyaalibrator-1dlut/

## Use

1. Same network as the TV. Enter the TV's IP and press **Connect**.
2. The first time, the browser has to accept the TV's self-signed certificate: open `https://<tv-ip>:3001`, click past the warning (Chrome: Advanced → Proceed), come back and press Connect again.
3. Accept the pairing prompt on the TV. The pairing key is kept in this browser only (`localStorage`).
4. **Read 1D LUT**, then download it as `.cube` or a raw `.json` backup.
5. To write (only with `?write=1`): load the edit buffer, then **Back up, then upload**. To undo, load the backup into the edit buffer and upload it.

Chrome may also ask to allow access to devices on your local network.

## How it works

webOS SSAP over `wss://<tv>:3001`: register, then `ssap://externalpq/getExternalPqData` with `GET_1D_DPG_DATA`. The reply is 3 × 1024 little-endian uint16, channel-major (all R, then G, then B), scaled by 1/32767.

Upload is `ssap://externalpq/setExternalPqData`: `CAL_START` (picMode) → `1D_DPG_DATA` (same packing, `dataOpt: 1`) → `CAL_END`, then a read-back to verify. A failed upload still sends `CAL_END`.

### Why the iframe

The TV closes any WebSocket whose `Origin` is an http(s) site with `1008 invalid origin`, including GitHub Pages and localhost. It accepts no Origin, `null`, `file://` and `chrome-extension://`. So `index.html` is a thin shell that runs the tool (`app.html`) in a sandboxed iframe without `allow-same-origin`: the frame's origin is opaque and its socket sends `Origin: null`. The frame has no web storage of its own, so the shell keeps the TV IP and pairing key in its `localStorage` (`lgweblut.*`) and hands them over with `postMessage`.

### Row mapping and shadows

On an LG C4 fed full-range RGB, the TV scales to video range before the 1D LUT: code `c` reads row `c · 940/1023`, so white is row ≈ 940 and rows 941–1023 are headroom. (Video-range input is not confirmed yet.)

`lut.js` includes a shadow solve: measure a straight-line shadow table, fit the readings with isotonic regression, invert per row to the target, ease into the untouched curve, and keep every channel non-decreasing. It also includes a shadow-preset splice. There is no smoothing filter.

### Tests

```
node --test test/*.test.js
```

When changing `lut.js` or `app.html`, bump the `?v=` in `index.html` (where it sets the iframe `src`) / `app.html`: Pages lets browsers cache files for 10 minutes and the hard refresh only reloads the outer page.
