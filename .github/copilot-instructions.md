# Amphiro Local contribution instructions

- Build a standalone, offline-first PWA for Amphiro B1 Connect, not a newer shower model. Danish UI, SI units, DKK, responsive Chrome/Samsung S23 support. No login, measurement server, telemetry, or external runtime dependencies.
- Read `README.md`, `docs/PROTOCOL.md`, and `docs/PWA-PLAN.md` before protocol or BLE changes. Keep protocol logic independent from UI, Bluetooth, and persistence.
- Protocol code must use `Uint8Array`, explicit lengths and byte order, and a maintained AES-128 raw block primitive. Support the MAC-derived key or a user-entered pairing code without persisting the code. Keep the AES dependency exactly pinned and test the protocol with synthetic public fixtures. The real packet capture and MAC must stay private.
- Validate B1 suffix, packet length, checksum, type, ID, and justified ranges. Preserve unknown values as `null`, retain raw measurement values, and do not log personal identifiers.
- Manufacturer IDs rotate. Never filter on a fixed company identifier. Reconstruct the manufacturer ID as little-endian bytes and respect `DataView` offsets. Feature-detect `watchAdvertisements` and report browser permission/API limitations honestly.
- GATT history is experimental and read-only: subscribe to RX before writing only command `0x22`, limit requests to 1–9 records, handle timeout/disconnect/partial data, and deduplicate. Never send reset, configuration, or firmware commands.
- Keep imported observation time distinct from import time. Historical dates and durations remain unknown unless observed; do not overwrite final history with stale live data. Preserve measured-vs-estimated energy and do not fill unknown data with defaults.
- Persist locally in IndexedDB and support backup/export. No cloud synchronization; any future Google Sheets feature must be an explicit, separately reviewed opt-in.
- Include demo mode and protocol tests. Never claim a physical test passed without real device evidence. A service worker cannot provide background Bluetooth.
- Do not add the original APK, proprietary source, screenshots, private MAC, or real capture fixture to version control. Use synthetic test data; leave `android-reference/` unchanged.
- Keep changes incremental and focused. Document HTTPS setup, browser limitations, and a physical test plan. Run `npm test` and `npm run build` in `web/` for web changes.
