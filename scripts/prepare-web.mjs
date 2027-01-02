import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const webDir = join(root, "www");

await mkdir(webDir, { recursive: true });

await copyFile(join(root, "index.html"), join(webDir, "index.html"));
await copyFile(join(root, "icon-192(2)-1.png"), join(webDir, "icon-192.png"));
await copyFile(join(root, "icon-512(2)-2.png"), join(webDir, "icon-512.png"));

const manifest = {
  name: "KONEKTE - Vwa Mond lan",
  short_name: "KONEKTE",
  description: "Yon platfòm sosyal pou konekte moun atravè LIVE, kominote, mesaj, vòt ak defi.",
  start_url: "./",
  scope: "./",
  display: "standalone",
  orientation: "portrait",
  background_color: "#10152F",
  theme_color: "#10152F",
  lang: "ht",
  icons: [
    { src: "./icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "./icon-512.png", sizes: "512x512", type: "image/png" }
  ]
};

await writeFile(
  join(webDir, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
  "utf8"
);

console.log("KONEKTE web assets prepared in ./www");
