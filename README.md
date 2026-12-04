# Amphiro Local

Standalone, Danish, local-first PWA for the Amphiro B1 Connect. No account, server, analytics, or cloud sync is used for measurements. The app can be used in synthetic demo mode without the physical shower. A user reports working live data and manual history retrieval; automatic catch-up and recovery still require physical verification.

## Run locally

Requires Node.js 22.12+ and npm.

```sh
cd web
npm ci
npm test
npm run build
npm run dev -- --host 0.0.0.0
```

Open the Vite URL in Chrome. Demo and local history work on localhost. Web Bluetooth requires a supported Chrome browser and a secure context (HTTPS or localhost). Static production files are in `web/dist/`; serve that directory over HTTPS to install the PWA. No runtime network requests or external font/CDN dependencies are required.

## GitHub Pages

The `Deploy GitHub Pages` workflow tests and builds the app on pushes to `main` and deploys `web/dist`. In the repository's **Settings → Pages**, set the build and deployment source to **GitHub Actions**. After the first successful workflow run, the app is available at <https://spitfire09.github.io/AmphiroB1/>.

Pages serves the app over HTTPS, but Web Bluetooth still depends on Chrome support and browser permissions. Data remains in the browser's local IndexedDB; it is not uploaded to GitHub Pages.

The footer shows the build ID. Each production build gets a new ID; GitHub Pages builds also show the workflow run, attempt and commit. Pull requests do not change the deployed app until merged and deployed. The offline cache updates with each build; after the browser has installed the update, reload to use it. Offline, the last installed build remains available. This is a build identifier, not an automatically incremented semantic release version.

## What is implemented

- Synthetic demo stream, responsive live dashboard, seven-day totals for records with known observation time.
- Home-page comparison chart for litres, energy, or current-price DKK per shower ID, with all locally saved showers listed below. Water and price scales use round multiples of ten; energy uses smaller steps when needed. The list shows the first local import time separately from the shower's observation date; fetching a record again preserves its first import time. Unknown values, demo data, estimated energy, and partial prices are labelled; ID order is not a historical date.
- IndexedDB storage, monotonic live updates, final-history precedence, configurable DKK water/energy prices.
- Danish semicolon CSV and versioned JSON backup/restore.
- Isolated, tested B1 protocol module with AES-128 block encryption via pinned `@noble/ciphers`; synthetic protocol tests only.
- Optional Web Bluetooth, MAC read with manual fallback, optional in-memory pairing code, and live advertisement decoding while GATT is disconnected. Auto Connect can retry a previously authorized device when the open app starts; the browser chooser is still required the first time, and GATT reconnects only for the explicitly experimental, read-only `0x22` history request.
- Automatic history catch-up when a live ID arrives: newest missing completed showers first, at most nine IDs per request, a 1.5-second gap, one retry for missing replies, and stop/resume controls under **Opsætning**. Existing final history is skipped; live-only records are finalized by history. Without earlier local records, the first attempt covers the previous 220 IDs. Otherwise, gaps from the oldest earlier local record are attempted. The target start is saved before retrieval so interruptions and reloads do not silently drop older gaps. Three empty batches stop the run without claiming those IDs were fetched. Manual intervals are also split into batches and can reach older IDs.
- A local **Log** tab keeps the latest 500 connection, live-ID-change, and batch events, including received/missing IDs, timings, timeout/disconnect outcomes, invalid-packet counts, and errors. Export JSON to share diagnostics or clear the log without deleting showers. Logs survive reloads but are separate from shower backups. No MAC, Bluetooth device ID, pairing code, raw packets, or unrestricted browser error text is logged; timestamps and shower IDs can still disclose usage patterns.
- Offline app shell and PWA manifest.

## Important limitations

- Four captured advertisements, Node reference tests (8/8), and Java reference tests passed offline before web implementation. Real captures, the device MAC, original APK, and screenshots are not included in this repository.
- A user has reported successful live data and manual history retrieval in the PWA. Automatic catch-up, retries and recovery still require physical testing; synthetic tests are not hardware evidence. Chrome may hide the device's rotating manufacturer identifiers; no live data is fabricated when permissions or APIs are unavailable.
- The browser chooser currently targets the documented `amphiro_b1` name and parses its live layout. Older unnamed B1 firmware may use a different live packet layout and is not supported.
- Automatic history needs an observed live ID and runs only while the app is open and the device is active. Retrieval can interrupt live advertisements while GATT is connected. Requests may time out or return partial data, and the device's history retention limit is unverified. Older IDs remain available through manual requests; no historical timestamp or duration is inferred.
- Background Bluetooth is not provided by a PWA. If Chrome cannot expose live advertisements, use the preserved native Android alternative from the original handover material.
- Auto Connect depends on the browser retaining the device permission and supporting `getDevices()`; it runs only while the app is open. A pairing code or manually supplied MAC is never stored, so those connection methods require manual input again after restarting the app.
- Live advertisements require `watchAdvertisements()` (which may require Chrome's `chrome://flags/#enable-experimental-web-platform-features` flag and a browser restart) and manufacturer-data permission. The chooser requests every 16-bit manufacturer ID for the selected device because B1's ID rotates; it does not scan all devices. After updating from a version without this permission, disconnect and select the device again through **Forbind Amphiro**. Keep the app visible and the device active during live testing; GATT history working alone does not establish live support.
- Prices are unset until configured. Historical energy is labelled as an estimate and remains unknown when source fields are missing or invalid.
- Browser storage can be cleared or evicted. Export backups regularly; the backup can include a manually supplied device MAC as a local device identifier.
- Records are keyed by device and shower ID. A device counter reset that reuses an existing ID may need manual backup/reconciliation; this edge case is not hardware-verified.
- No Google Sheets integration is enabled. The VingateFuel archive is a reference for a possible future opt-in export, not a backend used by this offline app.

See [docs/PROTOCOL.md](./docs/PROTOCOL.md), [docs/PWA-PLAN.md](./docs/PWA-PLAN.md), and [.github/copilot-instructions.md](./.github/copilot-instructions.md).
