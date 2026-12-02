// Builds the static site into docs/ (served by GitHub Pages).
import { build } from "esbuild";
import { cpSync, mkdirSync, writeFileSync, existsSync } from "node:fs";

mkdirSync("docs/tess", { recursive: true });
mkdirSync("docs/data", { recursive: true });
await build({ entryPoints: ["src/main.js"], bundle: true, format: "esm", platform: "browser", target: "es2020", minify: true, outfile: "docs/app.js", legalComments: "linked" });
cpSync("src/index.html", "docs/index.html");
cpSync("node_modules/tesseract.js/dist/worker.min.js", "docs/tess/worker.min.js");
for (const f of ["tesseract-core-relaxedsimd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-lstm.wasm.js"])
  cpSync(`node_modules/tesseract.js-core/${f}`, `docs/tess/${f}`);
cpSync("node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "docs/tess/eng.traineddata.gz");
if (!existsSync("docs/data/db.json")) console.warn("docs/data/db.json missing – copy the card database from the Kartenordner build");
writeFileSync("docs/.nojekyll", "");
console.log("built docs/");
