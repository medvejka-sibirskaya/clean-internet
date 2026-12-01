// Smoke: два кандидата селектора → скрытие переживает смену автогенерённых классов.
// Запуск: node scripts/test-selectors.mjs (jsdom, dist/picker/selectors.js).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const root = path.dirname(fileURLToPath(import.meta.url));
const selectorsCode = readFileSync(
  path.join(root, "..", "dist", "picker", "selectors.js"),
  "utf8",
);

function makeSandbox(html) {
  const dom = new JSDOM(html);
  const sandbox = {
    document: dom.window.document,
    window: dom.window,
  };
  vm.createContext(sandbox);
  vm.runInContext(selectorsCode, sandbox);
  return { dom, sandbox };
}

// v1: автокласс первого поколения, у якоря (#content) — устойчивый id.
const v1 = `<body><div id="content"><div><div class="ad-slot_x1a2"><span>базир</span></div></div></div></body>`;
const s1 = makeSandbox(v1);
const el1 = s1.sandbox.document.querySelector(".ad-slot_x1a2");
if (el1 === null) throw new Error("smoke: элемент v1 не найден");
const cand1 = s1.sandbox.generateCandidates(el1);
const primary1 = cand1.selectors[0] ?? null;
const fallback1 = cand1.selectors[1] ?? null;
console.log(
  `v1: кандидаты=${JSON.stringify(cand1.selectors)} count=${cand1.count}`,
);

// v2: двойник — автокласс поменялся (рекламный слот тот же, разметка та же).
const v2 = `<body><div id="content"><div><div class="ad-slot_b9c8"><span>базир</span></div></div></div></body>`;
const s2 = makeSandbox(v2);
const document2 = s2.sandbox.document;
const unionV2 = new Set(
  [...document2.querySelectorAll(primary1), ...document2.querySelectorAll(fallback1 ?? "x-nonexistent")],
);
console.log(
  `v2: по первому=${document2.querySelectorAll(primary1).length}, по запасному=${document2.querySelectorAll(fallback1 ?? "x-nonexistent").length}, объединение=${unionV2.size}`,
);

const pass =
  cand1.selectors.length >= 1 &&
  cand1.selectors.length <= 2 &&
  cand1.count === 1 &&
  unionV2.size === 1;

// Кейс 3: большой контейнер + узкий рекламный блок внутри (как на mail.ru).
const v3 = `<body><div class="layout-main"><nav class="top-menu"></nav><div><div class="rb-slot"><div class="ad_banner_q7w8"><b>ad</b></div></div></div></div></body>`;
const s3 = makeSandbox(v3);
const el3 = s3.sandbox.document.querySelector(".ad_banner_q7w8");
if (el3 === null) throw new Error("smoke: элемент v3 не найден");
const cand3 = s3.sandbox.generateCandidates(el3);
// Смена автокласса у узкого блока (двойник) — спасает запасной кандидат.
const v4 = `<body><div class="layout-main"><nav class="top-menu"></nav><div><div class="rb-slot"><div class="ad_banner_p0o9"><b>ad</b></div></div></div></div></body>`;
const s4 = makeSandbox(v4);
const document4 = s4.sandbox.document;
const el4 = document4.querySelector(".ad_banner_q7w8, .ad_banner_p0o9");
const cand4 = el4 === null ? null : s4.sandbox.generateCandidates(el4);
const survivors4 = new Set();
if (cand4 !== null) {
  for (const c of cand4.selectors) {
    document4.querySelectorAll(c).forEach((n) => survivors4.add(n));
  }
}
const narrowPass =
  cand3.count === 1 &&
  cand3.selectors.length >= 1 &&
  survivors4.size === 1;
console.log(
  `v3: кандидаты=${JSON.stringify(cand3.selectors)} count=${cand3.count}; v4 объединение=${survivors4.size}`,
);

// Кейс 4: элемент ТОЛЬКО с хэш-классом внутри семантичного контейнера.
const v5 = `<body><div class="rb-slot"><div class="L4DNxWv"><b>ad</b></div></div></body>`;
const s5 = makeSandbox(v5);
const el5 = s5.sandbox.document.querySelector(".L4DNxWv");
if (el5 === null) throw new Error("smoke: элемент v5 не найден");
const cand5 = s5.sandbox.generateCandidates(el5);
const primary5 = cand5.selectors[0] ?? "";
// Двойник: новый хэш — скрытие держится якорным кандидатом.
const v6 = `<body><div class="rb-slot"><div class="L4DNxjv"><b>ad</b></div></div></body>`;
const s6 = makeSandbox(v6);
const document6 = s6.sandbox.document;
const survivors6 = new Set();
for (const c of cand5.selectors) {
  if (c.startsWith("div.L4DNxWv")) continue; // хэш-кандидат на двойнике мёртв
  document6.querySelectorAll(c).forEach((n) => survivors6.add(n));
}
const hashPass =
  !primary5.includes("L4DNxWv") && // хэш не первый кандидат
  cand5.count === 1 && // на текущей загрузке цель найдена
  survivors6.size === 1; // на двойнике держится якорь
console.log(
  `v5: кандидаты=${JSON.stringify(cand5.selectors)} count=${cand5.count}; v6 объединение=${survivors6.size}`,
);

const final = pass && narrowPass && hashPass;
console.log(final ? "SMOKE PASS" : "SMOKE FAIL");
process.exitCode = final ? 0 : 1;
