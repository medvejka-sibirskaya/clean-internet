// Разбор косметических правил (только ElementHiding "##") из входных списков
// в компактный слой для content-скрипта: dist/cosmetic.json.
// Отсев с отчётом: scriptlet/CSS-инъекции/HTML-фильтр/#?# и исключения #@#.
import { writeFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CosmeticRuleParser } from "@adguard/agtree";

const root = path.dirname(fileURLToPath(import.meta.url));
const filtersDir = path.join(root, "..", "filters", "network");
const outDir = path.join(root, "..", "dist");

const SOURCES = ["easylist.txt", "adguard-russian.txt"];
// Лимит «честности» по объёму: суммарный косметический слой ≤ ~5 МБ.
const SIZE_LIMIT_BYTES = 5 * 1024 * 1024;

/** Наивный eTLD+1: последние две метки (без публичного суффикса — честно отметить). */
function naiveEtolD1(hostname) {
  const labels = hostname.split(".").filter(Boolean);
  return labels.length > 2 ? labels.slice(-2).join(".") : hostname;
}

const counts = {
  input: 0,
  cosmeticRules: 0,
  generic: 0,
  domain: 0,
  skipped: {},
  selectors: 0,
};

function skip(reason) {
  counts.skipped[reason] = (counts.skipped[reason] ?? 0) + 1;
}

const selectors = [];
const selectorIds = new Map();
let generic = [];
let domains = new Map();

for (const file of SOURCES) {
  const text = await readFile(path.join(filtersDir, file), "utf8");
  const lines = text.split(/\r?\n/);
  counts.input += lines.filter((l) => l.trim() !== "").length;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("!")) continue;
    // Косметика — любая линия с "##" / "#@#" / "#?#"; остальное — сетевые, не наш слой.
    if (!/[#@]{2}/.test(trimmed)) continue;

    let rule;
    try {
      rule = CosmeticRuleParser.parse(trimmed);
    } catch {
      skip("непарсируемая");
      continue;
    }
    if (rule === null) {
      skip("не косметика (сеть/прочее с решёткой)");
      continue;
    }
    counts.cosmeticRules += 1;

    if (rule.exception || rule.type === undefined) {
      skip("исключение #@# (этап 5+)");
      continue;
    }
    if (rule.type !== "ElementHidingRule") {
      skip(`тип ${rule.type} (не selector-скрытие)`);
      continue;
    }
    // agtree: одиночный селектор — узел Value; несколько через запятую — SelectorList.
    const selectorList = rule.body?.selectorList;
    const parts = selectorList?.children?.length
      ? selectorList.children.map((c) => c.value)
      : typeof selectorList?.value === "string"
        ? [selectorList.value]
        : [];
    if (parts.length === 0) {
      skip("пустой селектор");
      continue;
    }
    // #?#-расширения и AdGuard-псевдо уже отфильтрованы типом; валидность селектора — парсером.

    const domainList = rule.domains?.children ?? [];
    const positive = domainList
      .filter((d) => !d.exception)
      .map((d) => d.value);
    const negatives = domainList.filter((d) => d.exception);
    if (negatives.length > 0) {
      skip("домен с отрицанием ~ (упростить позже)");
      continue;
    }

    const ids = parts.map((selector) => {
      let id = selectorIds.get(selector);
      if (id === undefined) {
        id = selectors.length;
        selectors.push(selector);
        selectorIds.set(selector, id);
      }
      return id;
    });

    if (positive.length === 0) {
      counts.generic += 1;
      generic.push(...ids);
    } else {
      counts.domain += 1;
      for (const domain of positive) {
        const key = naiveEtolD1(domain);
        const bucket = domains.get(key) ?? [];
        bucket.push(...ids);
        domains.set(key, bucket);
      }
    }
  }
}

// Срез по объёму: если суммарный JSON > лимита — оставляем топ-домены.
const serialize = (dom) => {
  return JSON.stringify({
    generic,
    domains: dom instanceof Map ? Object.fromEntries(dom) : dom,
    selectors,
  });
};
let output = serialize(domains);
let sliced = null;
if (Buffer.byteLength(output, "utf8") > SIZE_LIMIT_BYTES) {
  const sorted = [...domains.entries()].sort(
    (a, b) => b[1].length - a[1].length,
  );
  const kept = new Map();
  let size = Buffer.byteLength(
    JSON.stringify({ generic, domains: {}, selectors }),
    "utf8",
  );
  for (const [key, ids] of sorted) {
    size += Buffer.byteLength(JSON.stringify([key, ids]), "utf8");
    if (size > SIZE_LIMIT_BYTES) break;
    kept.set(key, ids);
  }
  sliced = { kept: kept.size, total: domains.size };
  domains = kept;
  output = serialize(domains);
}

await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, "cosmetic.json"), output, "utf8");
const outSize = Buffer.byteLength(output, "utf8");

const skippedText =
  Object.entries(counts.skipped).length > 0
    ? Object.entries(counts.skipped)
        .map(([r, n]) => `${r} x${n}`)
        .join("; ")
    : "нет";

console.log(
  `косметика: вход(строк) ${counts.input} → прошло ${counts.generic + counts.domain} (общих ${counts.generic}, доменных ${counts.domain}; селекторов уникальных ${selectors.length}) → отсев ${
    Object.values(counts.skipped).reduce((a, b) => a + b, 0)
  } (${skippedText}) → объём ${(outSize / 1024).toFixed(0)} КБ${
    sliced ? `; СРЕЗ: оставлено топ-${sliced.kept} доменов из ${sliced.total}` : ""
  }`,
);
