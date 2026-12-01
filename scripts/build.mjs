// Сборочный шаг: копирует «статические» файлы (манифест, popup.html) в dist/.
// Компиляцию TypeScript выполняет tsc (npm run build). Без сторонних зависимостей.
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, "..", "src");
const dist = path.join(root, "..", "dist");

for (const rel of [".", "popup"]) {
  await mkdir(path.join(dist, rel), { recursive: true });
}

await copyFile(path.join(src, "manifest.json"), path.join(dist, "manifest.json"));
await copyFile(
  path.join(src, "popup", "popup.html"),
  path.join(dist, "popup", "popup.html"),
);

console.log("Сборка завершена: dist/ готов к установке unpacked.");
