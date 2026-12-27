// Bundles the extension into ./dist (stable file names, referenced by the Xcode project).
import { build, context } from "esbuild";
import { fileURLToPath } from "node:url";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";

const watch = process.argv.includes("--watch");
const out = fileURLToPath(new URL("./dist/", import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(fileURLToPath(new URL("./static/", import.meta.url)), out, { recursive: true });

const common = {
  bundle: true,
  loader: { ".css": "css" },
  target: ["safari17"],
  format: "iife",
  legalComments: "eof",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' },
  logLevel: "info",
};
const entries = [
  { entryPoints: ["src/background/background.ts"], outfile: `${out}background.js` },
  { entryPoints: ["src/content/shortcut.ts"], outfile: `${out}shortcut.js` },
  { entryPoints: ["src/content/content.ts"], outfile: `${out}content.js` },
  { entryPoints: ["src/panel/panel.tsx"], outfile: `${out}panel.js` },
];
// Ship the upstream and runtime dependency notices inside the extension.
const licenses = [readFileSync(new URL("../LICENSE", import.meta.url), "utf8")];
for (const name of ["dompurify", "highlight.js", "marked", "react", "react-dom", "scheduler", "js-tokens", "loose-envify"]) {
  const dir = new URL(`./node_modules/${name}/`, import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL("package.json", dir), "utf8"));
  const path = name === "marked" ? "LICENSE.md" : "LICENSE";
  licenses.push(name + " " + version + "\n" + readFileSync(new URL(path, dir), "utf8"));
}
writeFileSync(out + "THIRD_PARTY_NOTICES.txt", licenses.join("\n\n"));
if (watch) {
  for (const e of entries) await (await context({ ...common, ...e })).watch();
} else {
  await Promise.all(entries.map((e) => build({ ...common, ...e })));
}
