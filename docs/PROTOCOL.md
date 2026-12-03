# Amphiro B1 protocol notes

Protocol work is based on the original application evidence, captured Bluetooth advertisements supplied in the private handover archive, and the independent [LukasSkywalker/ha-amphiro](https://github.com/LukasSkywalker/ha-amphiro) reverse-engineering project. The latter reports real-device validation of its live/history implementation; that is useful secondary evidence, not a physical test of this PWA. The private MAC, real wire packets, original APK, and screenshots are intentionally excluded from this repository. `web/src/protocol.test.ts` uses synthetic values.

## Advertisement and encryption

- Device name prefix: `amphiro_b1`; custom serial service UUID: `0d27fa90-f0d4-469d-afd3-605a6ebbdb13`.
- An advertising packet has 18 encrypted bytes followed by ASCII `B1` (`42 31`). GATT frames are 18 bytes.
- The first two encrypted bytes are surfaced as a little-endian manufacturer ID in browser APIs. That value rotates; restore it as the first two packet bytes, preserving `DataView` offset and length.
- The 16-byte AES key can derive from six colon-separated MAC octets (the default unpaired-device code) or a user-entered pairing code. Pairing codes have up to four letters and one to four digits; short displayed codes are left-padded with `A` and `0`. The code is used only in memory and is never persisted. The protocol encrypts two AES-128 blocks with an overlapping construction; it is not standard padded ECB over the full packet.
- Plaintext byte 2 is a BSD checksum over bytes 3–17. Multi-byte measurements are unsigned big-endian.

`web/src/protocol.ts` is UI- and transport-independent. It rejects invalid lengths, B1 suffixes, checksums, types, and IDs. AES uses the pinned `@noble/ciphers` ECB block primitive without padding.

## Measurement fields

Live types `0x11` and `0x41`: shower ID at 3–4, volume u32/10 L at 5–8, measured energy u32/1000 kWh at 9–12, temperature °C at 13, flow/10 L/min at 14, duration seconds u16 at 15–16.

Historical types `0x12` and `0x42`: shower ID at 3–4, volume u16/10 L at 7–8, average temperature at 9, cold temperature at 10, heating efficiency at 11, average flow/10 L/min at 12, and an unverified raw break field at 13. Historical records contain no verified date or duration. Energy is estimated only when the necessary fields are valid; source is retained as estimated.

The independent Home Assistant project notes that older unnamed firmware may omit the live flow byte and encode duration differently. This PWA intentionally filters for the observed `amphiro_b1` name and does not claim support for that older layout.

## GATT

- TX: `0d27fb90-f0d4-469d-afd3-605a6ebbdb13` (write); RX: `0d27fb91-f0d4-469d-afd3-605a6ebbdb13` (notify).
- MAC service: `7f40a5b1-504f-4c41-5261-6d706869726f`; read characteristic: `7f40a501-504f-4c41-5261-6d706869726f`.
- History request command `0x22` is derived from the original application and is still experimental. Subscribe to RX first, then write one to nine requested IDs. A user has reported successful manual history retrieval in the PWA; automated batching and recovery remain physically unverified.
- The app disconnects GATT after reading the MAC and listens for live advertisements while disconnected; it reconnects only for a history request, then resumes advertisement listening. This avoids relying on the B1 advertising while a GATT connection is active, but still requires physical verification.
- Automatic catch-up excludes the current live ID, prioritizes newest missing history, and skips locally finalized records for the same device. The initial window without earlier local records is 220 IDs, following the original-app behavior documented by the independent project; this is a starting window, not a hard retention limit. With earlier local records, older gaps are attempted too. The target start is persisted before requests so reloads preserve outstanding gaps. Each request covers at most nine IDs, with 1.5 seconds between requests and one retry for missing replies. Three consecutive empty batches stop the run, leaving gaps unresolved. A user can stop/resume or supply an older manual interval. No additional command types are used.

## Evidence status

The private handover Node test suite passed 8/8 and Java protocol tests passed against four real captured advertisements, the request roundtrip, and synthetic history. Web tests use synthetic packets only. A user reports that live readings and manual history requests now work in the PWA; no private capture is committed, and the new automatic catch-up flow has not been physically verified. See [PWA plan](./PWA-PLAN.md).
