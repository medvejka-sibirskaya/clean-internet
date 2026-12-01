// Единоразовая загрузка входных списков фильтров в repo (воспроизводимая сборка).
// Запуск: npm run fetch-filters. Если файл уже есть — пропускает.
import { writeFile, readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(root, "..", "filters", "network");

const SOURCES = [
  {
    file: "easylist.txt",
    url: "https://easylist.to/easylist/easylist.txt",
    title: "EasyList",
  },
  {
    file: "adguard-russian.txt",
    url: "https://filters.adtidy.org/extension/chromium/filters/1.txt",
    title: "AdGuard Russian filter",
  },
];

await mkdir(outDir, { recursive: true });

for (const source of SOURCES) {
  const dest = path.join(outDir, source.file);
  const exists = await readFile(dest, "utf8").then(
    () => true,
    () => false,
  );
  if (exists) {
    console.log(`${source.title}: уже скачан (${source.file}) — пропуск.`);
    continue;
  }
  const res = await fetch(source.url, {
    headers: { "User-Agent": "clean-internet-build/0.1.0" },
  });
  if (!res.ok) {
    throw new Error(`${source.title}: HTTP ${res.status} от ${source.url}`);
  }
  const text = await res.text();
  const lines = text.split(/\r?\n/).slice(0, 20);
  const meta = lines.filter((l) => l.startsWith("!")).slice(0, 6);
  await writeFile(dest, text, "utf8");
  console.log(
    `${source.title}: ${source.url} → ${source.file} (${(text.length / 1024 / 1024).toFixed(1)} MB)`,
  );
  for (const line of meta) {
    console.log(`  ${line}`);
  }
}
