// Конвертация входных списков (filters/network/*.txt) в статические DNR-наборы.
// Запускается из npm run build. Отчёт: вход → прошло → пропущено по причинам → итог.
import { writeFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Filter, FilterConverter } from "@adguard/dnr-converter";

const root = path.dirname(fileURLToPath(import.meta.url));
const filtersDir = path.join(root, "..", "filters", "network");
const outDir = path.join(root, "..", "dist", "rules");

const SETS = [
  { id: "easylist", file: "easylist.txt" },
  { id: "adguard-russian", file: "adguard-russian.txt" },
];

// Квоты ТЗ (CI-02/CI-08): 30 000 статических правил суммарно; 1 000 regex на набор.
const STATIC_QUOTA_TOTAL = 30000;
const REGEX_QUOTA_PER_SET = 1000;

await mkdir(outDir, { recursive: true });

let total = 0;
let budgetLeft = STATIC_QUOTA_TOTAL;
for (const [index, set] of SETS.entries()) {
  const text = await readFile(path.join(filtersDir, set.file), "utf8");
  const inputLines = text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("!"))
    .length;

  const converter = new FilterConverter();
  const [result] = await converter.convert([new Filter(1, text)]);
  if (!result) {
    throw new Error(`${set.id}: конвертация не дала результата`);
  }

  let rules = await result.ruleset.getDeclarativeRules();
  const regexCount = rules.filter((r) => r.condition?.regexFilter).length;

  // Причины пропуска конвертации.
  let skippedConvert = 0;
  const reasons = new Map();
  if (result.errors) {
    skippedConvert = result.errors.length;
    for (const err of result.errors) {
      const message = String(err?.message ?? "unknown").slice(0, 80);
      reasons.set(message, (reasons.get(message) ?? 0) + 1);
    }
  }

  // Лимит суммарной квоты: детерминированная обрезка с честной причиной.
  // Бюджет делится поровну между оставшимися наборами; остаток переходит дальше.
  let skippedQuota = 0;
  const remainingSets = SETS.length - index;
  const cap = Math.floor(budgetLeft / remainingSets);
  if (rules.length > cap) {
    skippedQuota = rules.length - cap;
    rules = rules.slice(0, cap);
  }
  budgetLeft -= rules.length;

  await writeFile(
    path.join(outDir, `${set.id}.json`),
    JSON.stringify(rules),
    "utf8",
  );
  total += rules.length;

  const reasonLine =
    reasons.size > 0
      ? [...reasons.entries()]
          .map(([msg, count]) => `${msg} x${count}`)
          .join("; ")
      : "нет";
  console.log(
    `${set.id}: вход(строк) ${inputLines} → прошло ${rules.length + skippedQuota} → пропущено ${skippedConvert + skippedQuota} (конвертация: ${reasonLine}; лимит квоты: ${skippedQuota}) → итог ${rules.length} (regex ${regexCount}/${REGEX_QUOTA_PER_SET})`,
  );
  }

console.log(
  `Итого по квотам: статических правил ${total}/${STATIC_QUOTA_TOTAL}; активных наборов 2/50.`,
);
