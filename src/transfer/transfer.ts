/**
 * Перенос настроек и правил (этап 8, часть Б) — чистая валидация и слияние.
 * Классический скрипт БЕЗ обращений к chrome.*: тот же код работает в popup
 * и в smoke-тесте на Node (vm). Экспорт — только эти поля; импортная история
 * не ведётся; при любой ошибке хранилище не меняется.
 */

const TRANSFER_MAX_BYTES = 2 * 1024 * 1024;
const TRANSFER_MAX_RULES = 5000;

const FORMAT_SETTINGS = "clean-internet-settings";
const FORMAT_SITE_RULES = "clean-internet-site-rules";

interface TransferRule {
  id: string;
  origin: string;
  selectors: string[];
  mode: "hide";
  createdAt: number;
  note: string;
}

interface TransferResult {
  ok: boolean;
  reason: string;
  format?: string;
  /** Для settings — значения полей; для site-rules — нормализованные правила. */
  data?: TransferSettingsData | { origin: string | null; rules: TransferRule[] };
}

interface TransferSettingsData {
  enabledGlobal: boolean;
  disabledOrigins: string[];
  filtersAutoUpdate: boolean;
  hoverPicker: boolean;
}

/** Парсит и валидирует файл целиком до любого изменения хранилища. */
function validateTransferText(text: string): TransferResult {
  const tooBig: TransferResult = {
    ok: false,
    reason: `файл больше лимита ${Math.round(TRANSFER_MAX_BYTES / 1024 / 1024)} МБ`,
  };
  if (text.length > TRANSFER_MAX_BYTES / 2) {
    // Консервативная оценка до разбора: юникодные строки шире байтов в 2 раза.
    if (text.length * 2 > TRANSFER_MAX_BYTES) return tooBig;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      reason: `битый JSON (${error instanceof Error ? error.message : "неизвестная ошибка"})`,
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "файл не объект" };
  }
  const root = parsed as Record<string, unknown>;
  if (
    (root["format"] !== FORMAT_SETTINGS && root["format"] !== FORMAT_SITE_RULES) ||
    root["version"] !== 1
  ) {
    return { ok: false, reason: "неверный формат или версия файла" };
  }
  const data = root["data"];
  if (data === null || typeof data !== "object") {
    return { ok: false, reason: "в файле нет блока data" };
  }
  if (root["format"] === FORMAT_SETTINGS) {
    return validateSettingsData(data as Record<string, unknown>);
  }
  return validateSiteRulesData(data as Record<string, unknown>);
}

function validateSettingsData(data: Record<string, unknown>): TransferResult {
  const keys = ["enabledGlobal", "disabledOrigins", "filtersAutoUpdate", "hoverPicker"] as const;
  for (const key of keys) {
    if (!(key in data)) {
      return { ok: false, reason: `в data нет поля ${key}` };
    }
  }
  if (typeof data["enabledGlobal"] !== "boolean") {
    return { ok: false, reason: "enabledGlobal не boolean" };
  }
  if (typeof data["filtersAutoUpdate"] !== "boolean") {
    return { ok: false, reason: "filtersAutoUpdate не boolean" };
  }
  if (typeof data["hoverPicker"] !== "boolean") {
    return { ok: false, reason: "hoverPicker не boolean" };
  }
  const disabledOrigins = data["disabledOrigins"];
  if (
    !Array.isArray(disabledOrigins) ||
    disabledOrigins.some((o) => typeof o !== "string")
  ) {
    return { ok: false, reason: "disabledOrigins не массив строк" };
  }
  return {
    ok: true,
    reason: "ok",
    format: FORMAT_SETTINGS,
    data: {
      enabledGlobal: data["enabledGlobal"] as boolean,
      disabledOrigins: disabledOrigins as string[],
      filtersAutoUpdate: data["filtersAutoUpdate"] as boolean,
      hoverPicker: data["hoverPicker"] as boolean,
    },
  };
}

function validateSiteRulesData(data: Record<string, unknown>): TransferResult {
  if (typeof data["origin"] !== "string" || data["origin"].length === 0) {
    return { ok: false, reason: "в data нет origin сайта" };
  }
  const rawRules = data["rules"];
  if (!Array.isArray(rawRules)) {
    return { ok: false, reason: "rules не массив" };
  }
  if (rawRules.length > TRANSFER_MAX_RULES) {
    return {
      ok: false,
      reason: `слишком много правил: ${rawRules.length} > ${TRANSFER_MAX_RULES}`,
    };
  }
  const rules: TransferRule[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const entry of rawRules) {
    const rule = normalizeTransferRule(entry);
    if (rule === null) {
      return { ok: false, reason: "правила в файле нестандартной формы" };
    }
    if (seenIds.has(rule.id)) {
      return { ok: false, reason: `дубликат правила по id (${rule.id})` };
    }
    const key = `${rule.origin}|${rule.selectors.join("|")}`;
    if (seenKeys.has(key)) {
      return { ok: false, reason: "дубликат правила по origin+селекторам" };
    }
    seenIds.add(rule.id);
    seenKeys.add(key);
    rules.push(rule);
  }
  if (rules.length === 0) {
    return { ok: false, reason: "в файле нет ни одного правила" };
  }
  return {
    ok: true,
    reason: "ok",
    format: FORMAT_SITE_RULES,
    data: { origin: data["origin"] as string, rules },
  };
}

/** Новый формат selectors[] или старый строковый selector — обе формы читаются. */
function normalizeTransferRule(value: unknown): TransferRule | null {
  if (value === null || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  let selectors: string[] = [];
  if (Array.isArray(raw["selectors"])) {
    selectors = raw["selectors"].filter(
      (s): s is string => typeof s === "string" && s.length > 0,
    );
  } else if (typeof raw["selector"] === "string" && raw["selector"].length > 0) {
    selectors = [raw["selector"] as string];
  }
  if (
    selectors.length === 0 ||
    typeof raw["id"] !== "string" ||
    (raw["id"] as string).length === 0 ||
    typeof raw["origin"] !== "string" ||
    (raw["origin"] as string).length === 0 ||
    raw["mode"] !== "hide" ||
    typeof raw["createdAt"] !== "number"
  ) {
    return null;
  }
  return {
    id: raw["id"],
    origin: raw["origin"],
    selectors,
    mode: "hide",
    createdAt: raw["createdAt"],
    note: typeof raw["note"] === "string" ? raw["note"] : "",
  };
}

/** Слияние с дедупликацией: по id и по связке origin+селекторы (зафиксировано). */
function mergeTransferRules(
  existing: unknown[],
  imported: TransferRule[],
): TransferRule[] {
  const merged: TransferRule[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const entry of existing) {
    const rule = normalizeTransferRule(entry);
    if (rule === null) continue;
    merged.push(rule);
    seenIds.add(rule.id);
    seenKeys.add(`${rule.origin}|${rule.selectors.join("|")}`);
  }
  for (const rule of imported) {
    if (seenIds.has(rule.id)) continue;
    if (seenKeys.has(`${rule.origin}|${rule.selectors.join("|")}`)) continue;
    merged.push(rule);
    seenIds.add(rule.id);
    seenKeys.add(`${rule.origin}|${rule.selectors.join("|")}`);
  }
  return merged;
}
