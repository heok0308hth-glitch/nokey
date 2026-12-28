import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
rmSync("dist", { recursive: true, force: true }); mkdirSync("dist/fonts", { recursive: true }); cpSync("public", "dist", { recursive: true });
const src = "node_modules/wanted-sans/fonts/webfonts/variable/split";
writeFileSync("dist/fonts/font.css", readFileSync(src + "/WantedSansVariable.css", "utf8").replace(/url\((['"]?)[^)'"]*woff2\//g, "url($1")); for (const f of readdirSync(src + "/woff2")) cpSync(`${src}/woff2/${f}`, "dist/fonts/" + f); cpSync("node_modules/wanted-sans/fonts/OFL.txt", "dist/fonts/OFL.txt");
cpSync("runner/nokey.mjs", "dist/nokey.mjs");
const r = await build({ entryPoints: ["src/web/main.tsx"], bundle: true, minify: !process.argv.includes("--dev"), format: "esm", target: "es2022", outfile: "dist/app.js", jsx: "automatic", jsxImportSource: "preact", metafile: true });
await build({ entryPoints: ["src/web/app.css"], minify: true, outfile: "dist/app.css" });
console.log("app.js", Math.round(Object.values(r.metafile.outputs)[0].bytes / 1024) + " KB");
