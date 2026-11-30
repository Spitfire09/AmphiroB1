# Continue Amphiro Local

Read `README.md`, `.github/copilot-instructions.md`, `docs/PROTOCOL.md`, and `docs/PWA-PLAN.md`.

The standalone PWA lives in `web/`. Use `cd web && npm ci && npm test && npm run build` to validate it. Develop and test with synthetic fixtures; the physical B1 device is not currently available.

Do not commit the original APK, screenshots, the private MAC, or real packet captures. Do not claim that GATT history or browser advertisements work on hardware until physically verified. Keep Google Sheets/cloud sync out of scope unless explicitly requested as a separate opt-in feature.
