# kyaalibrator-1dlut

Browser tool for an LG webOS TV's 1D calibration LUT. Part of Kyaalibrator.

**Status: read-only test.** It pairs with the TV and reads the 1D LUT of the active picture mode. It never writes to the TV.

Live page: https://deadlylover.github.io/kyaalibrator-1dlut/

## Use

1. Same network as the TV. Enter the TV's IP and press **Connect**.
2. The first time, the browser has to accept the TV's self-signed certificate: open `https://<tv-ip>:3001`, click past the warning (Chrome: Advanced → Proceed), come back and press Connect again.
3. Accept the pairing prompt on the TV. The pairing key is kept in this browser only (`localStorage`).
4. **Read 1D LUT**, then download it as `.cube` or a raw `.json` backup.

Chrome may also ask to allow access to devices on your local network.

## How it works

webOS SSAP over `wss://<tv>:3001`: register, then `ssap://externalpq/getExternalPqData` with `GET_1D_DPG_DATA`. The reply is 3 × 1024 little-endian uint16, channel-major (all R, then G, then B), scaled by 1/32767.
