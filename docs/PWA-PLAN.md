# PWA status and hardware test plan

The implementation is a TypeScript/Vite static PWA under `web/`; there is no backend. It uses IndexedDB, a service-worker app shell, and a pinned AES block library. `web/` builds to static files suitable for HTTPS hosting.

## Browser and data limitations

- Web Bluetooth requires Chrome on a secure context. `watchAdvertisements()` is experimental and manufacturer-data permissions may not expose rotating company IDs; feature-detect and report failures, do not claim a live reading.
- The device chooser requests all 65,536 possible manufacturer IDs only for the selected `amphiro_b1` device, since the ID consists of ciphertext bytes and changes between packets. Older app versions omitted this permission, allowing GATT history but leaving live manufacturer data inaccessible. Disconnect and select the device again after updating to request the added permission. This does not bypass browser blocklists or guarantee that the device advertises while connected.
- GATT MAC reading, the manual MAC fallback, in-memory pairing-code support, and encrypted history command `0x22` are implemented but not physically tested. GATT is disconnected while listening for live advertisements and reconnects only for history; live advertisement reception and resumption after history remain unverified on hardware. History begins with a manually entered prior shower ID; do not assume any captured ID remains current.
- The PWA operates only while open. A service worker cannot scan BLE in the background. iOS Safari is not a supported Bluetooth target.
- Optional Auto Connect remembers the browser-authorized device ID locally and tries it on app startup. The first selection still needs the browser chooser, `getDevices()` and `watchAdvertisements()` may be unavailable or denied, and reconnect does not work in the background. Pairing codes and manually entered MAC addresses are not persisted; users of those fallbacks must enter them again and connect manually.
- Historical observation dates and durations remain unknown. Live values are monotonic, historical records supersede live records, and unknown energy remains null. Exported JSON may contain device identifiers and should be kept private.
- Storage currently uses one record per device/shower-ID. A hardware counter reset or ID reuse can collide with an older record; do not assume reset/wraparound handling is verified.
- Google Sheets is not connected. Keep local-only behavior until a separately requested and consented opt-in export is designed.

## Deferred physical checklist

1. Use Chrome on the target Samsung S23 over HTTPS; verify demo, reload persistence, offline shell, prices, CSV, backup, and restore first.
2. With the device active, test the chooser, GATT MAC characteristic, manual MAC fallback, and GATT disconnection before advertisement listening. Compare returned MAC bytes with a private local fixture.
3. Enable Auto Connect after the first successful device selection, close and reopen the app, and verify that Chrome returns the previously authorized device. Check `watchAdvertisements()` support (enable `chrome://flags/#enable-experimental-web-platform-features` and restart Chrome if needed) and which manufacturer-data IDs Chrome actually exposes. Reselect the device after updating permissions. With water running and the app visible, confirm that updates continue across rotating IDs while GATT is disconnected; compare decoded volume, temperature, flow, duration, and measured energy with the device display. Record browser/OS/firmware and permission outcomes.
4. Request one known prior ID with read-only `0x22`. Verify that GATT reconnects, RX is subscribed before the write, response framing, checksum, deduplication, timeout and partial result behavior against a known shower, and that advertisement listening resumes afterward. Do not test any write command other than history retrieval.
5. Confirm local storage and exports preserve unknown historical dates and measured/estimated energy provenance. Do not report the physical tests complete until performed.

## Validation

In `web/`, run `npm test` and `npm run build`. The development server is `npm run dev`; production files are built with `npm run build` and must be served from HTTPS for Bluetooth.
