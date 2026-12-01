// Smoke валидации переноса (этап 8Б): запуск node scripts/test-transfer.mjs.
// Проверяет validateTransferText/mergeTransferRules на dist/transfer/transfer.js.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.dirname(fileURLToPath(import.meta.url));
const code = readFileSync(
  path.join(root, "..", "dist", "transfer", "transfer.js"),
  "utf8",
);
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const { validateTransferText, mergeTransferRules } = sandbox;

const rule = {
  id: "r1",
  origin: "https://mail.ru",
  selectors: ["div.ad-slot_x1a2", "#content > div > div[class*=\"slot\"]"],
  mode: "hide",
  createdAt: 1,
  note: "тест",
};

const checks = [];
function check(name, condition) {
  checks.push({ name, condition });
}

// 1. Валидные настройки читаются.
const goodSettings = validateTransferText(
  JSON.stringify({
    format: "clean-internet-settings",
    version: 1,
    data: {
      enabledGlobal: false,
      disabledOrigins: ["https://mail.ru"],
      filtersAutoUpdate: false,
      hoverPicker: true,
    },
  }),
);
check("настройки читаются", goodSettings.ok === true && goodSettings.format === "clean-internet-settings");

// 2. Битый JSON — отказ.
const broken = validateTransferText("{ не-json");
check("битый JSON отклонён", broken.ok === false);

// 3. Неверный формат/версия — отказ.
const wrong = validateTransferText(
  JSON.stringify({ format: "clean-internet-settings", version: 2, data: {} }),
);
check("неверная версия отклонена", wrong.ok === false);

// 4. Правила: валидный файл, включая старое строковое selector (совместимость).
const goodRules = validateTransferText(
  JSON.stringify({
    format: "clean-internet-site-rules",
    version: 1,
    data: {
      origin: "https://mail.ru",
      rules: [
        rule,
        { id: "r2", origin: "https://mail.ru", selector: "div.legacy", mode: "hide", createdAt: 2 },
      ],
    },
  }),
);
check(
  "правила читаются (включая старое поле selector)",
  goodRules.ok === true &&
    Array.isArray(goodRules.data?.rules) &&
    goodRules.data.rules.length === 2 &&
    goodRules.data.rules[1].selectors[0] === "div.legacy",
);

// 5. Лимит ≤5000 правил.
const many = Array.from({ length: 5001 }, (_, i) => ({
  ...rule,
  id: `id-${i}`,
}));
const tooMany = validateTransferText(
  JSON.stringify({
    format: "clean-internet-site-rules",
    version: 1,
    data: { origin: "https://mail.ru", rules: many },
  }),
);
check(">5000 правил отклонено", tooMany.ok === false);

// 6. Дубликат в файле по id — отказ.
const dup = validateTransferText(
  JSON.stringify({
    format: "clean-internet-site-rules",
    version: 1,
    data: { origin: "https://mail.ru", rules: [rule, rule] },
  }),
);
check("дубликат по id в файле отклонён", dup.ok === false);

// 7. Слияние: дедупликация по id (r1) и по origin+селекторам (r3 с другим id, тем же селектором).
const merged = mergeTransferRules(
  [rule, { id: "old", origin: "https://ya.ru", selectors: ["div.x"], mode: "hide", createdAt: 0, note: "" }],
  [
    { ...rule, note: "копия" },
    { id: "r3", origin: "https://mail.ru", selectors: ["div.ad-slot_x1a2", "#content > div > div[class*=\"slot\"]"], mode: "hide", createdAt: 3, note: "" },
  ],
);
check(
  "слияние дедуплицирует по id и origin+селекторам",
  merged.length === 2 && merged[0].id === "r1" && merged[1].id === "old",
);

const pass = checks.every((c) => c.condition === true);
for (const c of checks) {
  console.log(`${c.condition === true ? "PASS" : "FAIL"}: ${c.name}`);
}
console.log(pass ? "TRANSFER SMOKE PASS" : "TRANSFER SMOKE FAIL");
process.exitCode = pass ? 0 : 1;
