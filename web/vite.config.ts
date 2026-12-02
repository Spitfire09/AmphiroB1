import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const buildId = randomUUID();
const { GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, GITHUB_SHA } = process.env;
const buildLabel = GITHUB_RUN_NUMBER && GITHUB_RUN_ATTEMPT && GITHUB_SHA
  ? `Build ${GITHUB_RUN_NUMBER}.${GITHUB_RUN_ATTEMPT} · ${GITHUB_SHA.slice(0, 7)} · ${buildId.slice(0, 8)}`
  : `Lokal build · ${buildId.slice(0, 8)}`;

export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
  },
  plugins: [{
    name: "app-version",
    enforce: "post",
    transformIndexHtml(html, context) {
      return html.replace("__APP_VERSION__", context.server ? "Udviklingsversion" : buildLabel);
    },
    generateBundle(_, bundle) {
      const shell = ["./", "./manifest.webmanifest", "./icon.svg", ...Object.keys(bundle).map((file) => `./${file}`)];
      const worker = readFileSync(new URL("./sw.js", import.meta.url), "utf8")
        .replace("__CACHE_NAME__", JSON.stringify(`amphiro-local-shell-${buildId}`))
        .replace("__SHELL_FILES__", JSON.stringify(shell));
      this.emitFile({ type: "asset", fileName: "sw.js", source: worker });
    },
  }],
  test: { environment: "node" },
});
