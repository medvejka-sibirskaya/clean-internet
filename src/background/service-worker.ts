/**
 * Service worker «Чистого интернета».
 * Контракт ТЗ: события регистрируются на верхнем уровне, состояние —
 * только из chrome.storage.local, ничего лишнего и никакой истории.
 */

/** Состояние расширения — единственный источник истины. */
interface ExtensionState {
  /** Глобальный режим: true — фильтрация активна, false — OFF. */
  enabledGlobal: boolean;
  /** Origin'ы верхних страниц (канонический ключ — origin, пути не храним), где фильтрация выключена. */
  disabledOrigins: string[];
}

const defaults = {
  enabledGlobal: true,
  disabledOrigins: [] as string[],
};

/** Читает состояние из storage с проверкой типов; неверные значения → дефолт. */
async function readState(): Promise<ExtensionState> {
  const stored = await chrome.storage.local.get<
    Partial<Record<keyof ExtensionState, unknown>>
  >({
    enabledGlobal: defaults.enabledGlobal,
    disabledOrigins: defaults.disabledOrigins,
  });

  const enabledGlobal =
    typeof stored["enabledGlobal"] === "boolean"
      ? (stored["enabledGlobal"] as boolean)
      : defaults.enabledGlobal;

  const rawOrigins = stored["disabledOrigins"];
  const disabledOrigins = Array.isArray(rawOrigins)
    ? rawOrigins.filter((o): o is string => typeof o === "string")
    : [...defaults.disabledOrigins];

  return { enabledGlobal, disabledOrigins };
}

/**
 * Этап 3: здесь будет конвертация активных наборов в DNR-правила.
 * Пока — всегда пустой набор: каркас только пересчитывает динамический слой.
 */
/** Динамический слой: правила, применённые обновлением фильтров (этап 8). */
async function computeDynamicRules(
  _state: ExtensionState,
): Promise<chrome.declarativeNetRequest.Rule[]> {
  const snapshots = await readFilterSnapshots();
  return snapshots?.current ?? [];
}

/** Статические наборы (этап 3): включены, когда глобальный режим включён. */
const STATIC_RULESET_IDS = ["easylist", "adguard-russian"] as const;

/** Синхронизирует включённые статические наборы с состоянием enabledGlobal. */
async function syncStaticRulesets(): Promise<void> {
  const state = await readState();
  const expected = state.enabledGlobal ? [...STATIC_RULESET_IDS] : [];
  const now = await chrome.declarativeNetRequest.getEnabledRulesets();
  const enableRulesetIds = expected.filter((id) => !now.includes(id));
  const disableRulesetIds = STATIC_RULESET_IDS.filter(
    (id) => !expected.includes(id) && now.includes(id),
  );
  if (enableRulesetIds.length > 0 || disableRulesetIds.length > 0) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds,
      disableRulesetIds,
    });
  }
}

/** Пересчитывает и применяет динамический слой DNR (замена целиком, атомарно). */
async function applyDynamicRules(): Promise<void> {
  const state = await readState();
  const addRules = await computeDynamicRules(state);
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((rule) => rule.id);
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds,
    addRules,
  });
}

// Listeners — только на верхнем уровне: worker может уснуть в любой момент.
chrome.runtime.onInstalled.addListener(() => {
  buildMenus();
  void checkPendingFilterApply();
  void syncFilterAlarm();
  void applyDynamicRules();
  void syncStaticRulesets();
});

chrome.runtime.onStartup.addListener(() => {
  void refreshMenus();
  void checkPendingFilterApply();
  void syncFilterAlarm();
  void applyDynamicRules();
  void syncStaticRulesets();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if ("enabledGlobal" in changes || "disabledOrigins" in changes) {
    void applyDynamicRules();
    void syncStaticRulesets();
    void refreshMenus();
  }
  if ("filtersAutoUpdate" in changes) {
    void syncFilterAlarm();
  }
});

// ---------- Контекстное меню (правый клик, 01.12) ----------

const MENU_SITE = "ciad-site";
const MENU_GLOBAL = "ciad-global";

function buildMenus(): void {
  chrome.contextMenus.removeAll(() => {
    // documentUrlPatterns прячет посайтовый пункт на служебных страницах.
    chrome.contextMenus.create({
      id: MENU_SITE,
      title: "Чистый интернет: выключить на этом сайте",
      contexts: ["page"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    });
    chrome.contextMenus.create({
      id: MENU_GLOBAL,
      title: "Чистый интернет: выключить везде",
      contexts: ["page"],
    });
  });
}

/** Подписи по текущему состоянию; посайтовая — по последнему известному origin. */
async function refreshMenus(knownOrigin: string | null = null): Promise<void> {
  const state = await readState();
  const siteTitle = "Чистый интернет: " + (knownOrigin !== null && state.disabledOrigins.includes(knownOrigin) ? "включить" : "выключить") + " на этом сайте";
  chrome.contextMenus.update(MENU_SITE, { title: siteTitle }, () => {
    void chrome.runtime.lastError;
  });
  chrome.contextMenus.update(MENU_GLOBAL, {
    title: state.enabledGlobal
      ? "Чистый интернет: выключить везде"
      : "Чистый интернет: включить везде",
  }, () => {
    void chrome.runtime.lastError;
  });
}

/** Origin верхней страницы: вызов пункта меню даёт activeTab → tab.url. */
function pageOrigin(tab: chrome.tabs.Tab | undefined): string | null {
  if (tab?.url === undefined) return null;
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function toggleSite(origin: string): Promise<void> {
  const state = await readState();
  const disabled = state.disabledOrigins.includes(origin);
  const disabledOrigins = disabled
    ? state.disabledOrigins.filter((o) => o !== origin)
    : [...state.disabledOrigins, origin];
  await chrome.storage.local.set({ disabledOrigins });
  await refreshMenus(origin);
}

async function toggleGlobal(): Promise<void> {
  const state = await readState();
  await chrome.storage.local.set({ enabledGlobal: !state.enabledGlobal });
  await refreshMenus(null);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_GLOBAL) {
    void toggleGlobal();
    return;
  }
  if (info.menuItemId === MENU_SITE) {
    const origin = pageOrigin(tab);
    if (origin === null) return; // служебные страницы — пункты скрыты, страхуемся
    void toggleSite(origin);
  }
});

// ---------- Обновление фильтров (этап 8, часть А) ----------

/**
 * Источник обновлений: НЕ ПОДТВЕРЖДЁН (проверка 01.12: AdguardTeam/dnr-rulesets
 * не существует, uBOL-home публикует только собранные пакеты, сырые списки
 * в рантайме не конвертируются). Пока url: null — автообновление честно
 * отключено и кнопка «Обновить сейчас» об этом сообщает. Решение владельца.
 */
const FILTER_UPDATE_SOURCE: {
  url: string | null;
  maxBytes: number;
  timeoutMs: number;
} = {
  url: null,
  maxBytes: 5 * 1024 * 1024,
  timeoutMs: 30_000,
};

const FILTER_ALARM_NAME = "filter-update";
const DYNAMIC_RULE_LIMIT = 30_000;
const DYNAMIC_REGEX_LIMIT = 1_000;
const MAX_RULE_ID = Number.MAX_SAFE_INTEGER;

interface FilterSnapshots {
  previous: chrome.declarativeNetRequest.Rule[];
  current: chrome.declarativeNetRequest.Rule[];
  savedAt: number;
}

/** Валидация кандидата: структура DNR, лимиты динамического слоя, без scriptlet/redirect. */
function validateDynamicRuleset(value: unknown): {
  ok: boolean;
  reason: string;
  rules?: chrome.declarativeNetRequest.Rule[];
} {
  if (!Array.isArray(value)) {
    return { ok: false, reason: "кандидат не массив правил DNR" };
  }
  if (value.length > DYNAMIC_RULE_LIMIT) {
    return {
      ok: false,
      reason: `слишком много правил: ${value.length} > ${DYNAMIC_RULE_LIMIT}`,
    };
  }
  const seenIds = new Set<number>();
  let regexCount = 0;
  const allowedAction = new Set(["block", "allow", "allowAllRequests"]);
  const allowedCondition = new Set([
    "urlFilter",
    "regexFilter",
    "isUrlFilterCaseSensitive",
    "initiatorDomains",
    "excludedInitiatorDomains",
    "requestDomains",
    "excludedRequestDomains",
    "resourceTypes",
    "excludedResourceTypes",
    "requestMethods",
    "excludedRequestMethods",
    "tabIds",
    "excludedTabIds",
  ]);
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") {
      return { ok: false, reason: "правило не объект" };
    }
    const rule = entry as Record<string, unknown>;
    if (
      typeof rule["id"] !== "number" ||
      !Number.isInteger(rule["id"]) ||
      rule["id"] < 1 ||
      rule["id"] > MAX_RULE_ID
    ) {
      return { ok: false, reason: "некорректный id правила" };
    }
    if (seenIds.has(rule["id"])) {
      return { ok: false, reason: `дубликат id ${rule["id"]}` };
    }
    seenIds.add(rule["id"]);
    const action = rule["action"] as Record<string, unknown> | undefined;
    if (
      action === null ||
      typeof action !== "object" ||
      typeof action["type"] !== "string" ||
      !allowedAction.has(action["type"])
    ) {
      return { ok: false, reason: `недопустимое действие правила ${rule["id"]}` };
    }
    if (
      "redirect" in action ||
      "requestHeaders" in action ||
      "responseHeaders" in action
    ) {
      return {
        ok: false,
        reason: `правило ${rule["id"]}: redirect/заголовки запрещены обновлениями`,
      };
    }
    const condition = rule["condition"];
    if (condition !== undefined) {
      if (condition === null || typeof condition !== "object") {
        return { ok: false, reason: `некорректное условие правила ${rule["id"]}` };
      }
      for (const key of Object.keys(condition as object)) {
        if (!allowedCondition.has(key)) {
          return {
            ok: false,
            reason: `правило ${rule["id"]}: недопустимое условие "${key}"`,
          };
        }
      }
      const regexFilter = (condition as Record<string, unknown>)["regexFilter"];
      if (typeof regexFilter === "string") {
        regexCount += 1;
        if (regexFilter.length > 999) {
          return {
            ok: false,
            reason: `правило ${rule["id"]}: regex длиннее 999 символов`,
          };
        }
      }
    }
  }
  if (regexCount > DYNAMIC_REGEX_LIMIT) {
    return {
      ok: false,
      reason: `слишком много regex-правил: ${regexCount} > ${DYNAMIC_REGEX_LIMIT}`,
    };
  }
  // Кандидат пригоден по форме; приведение типов выполняет браузер при применении.
  return { ok: true, reason: "ok", rules: value as chrome.declarativeNetRequest.Rule[] };
}

async function readFilterSnapshots(): Promise<FilterSnapshots | null> {
  const stored = await chrome.storage.local.get({ lastFilterSnapshots: null });
  const raw = stored["lastFilterSnapshots"];
  if (raw === null || typeof raw !== "object") return null;
  const snap = raw as Partial<FilterSnapshots>;
  if (
    !Array.isArray(snap["current"]) ||
    !Array.isArray(snap["previous"]) ||
    typeof snap["savedAt"] !== "number"
  ) {
    return null;
  }
  const checked = validateDynamicRuleset(snap["current"]);
  if (!checked.ok) return null;
  return {
    previous: snap["previous"] as chrome.declarativeNetRequest.Rule[],
    current: checked.rules ?? [],
    savedAt: snap["savedAt"],
  };
}

async function readFilterFlags(): Promise<{
  autoUpdate: boolean;
  pending: boolean;
  failures: number;
}> {
  const stored = await chrome.storage.local.get({
    filtersAutoUpdate: false,
    filterPending: false,
    filterFailures: 0,
  });
  return {
    autoUpdate: stored.filtersAutoUpdate === true,
    pending: stored.filterPending === true,
    failures: typeof stored.filterFailures === "number" ? stored.filterFailures : 0,
  };
}

/** Расписание суточной автопроверки: только по явной галочке владельца. */
async function syncFilterAlarm(): Promise<void> {
  const { autoUpdate } = await readFilterFlags();
  const existing = await chrome.alarms.get(FILTER_ALARM_NAME);
  if (autoUpdate && existing === undefined) {
    chrome.alarms.create(FILTER_ALARM_NAME, { periodInMinutes: 24 * 60 });
  } else if (!autoUpdate && existing !== undefined) {
    await chrome.alarms.clear(FILTER_ALARM_NAME);
  }
}

/** Сверка при старте worker: незавершённое применение → откат к снимку. */
async function checkPendingFilterApply(): Promise<void> {
  const { pending, failures } = await readFilterFlags();
  if (!pending) return;
  const snapshots = await readFilterSnapshots();
  const previous = snapshots?.previous ?? [];
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: existing.map((rule) => rule.id),
    addRules: previous,
  });
  await chrome.storage.local.set({
    filterPending: false,
    filterFailures: failures + 1,
    lastFilterSnapshots: { previous: [], current: previous, savedAt: Date.now() },
  });
}

/**
 * Полный цикл обновления: fetch фиксированного URL (без cookies/referrer,
 * лимит размера и времени) → валидация → атомарная замена dynamic-слоя
 * со снимком предыдущего состояния и отметкой незавершённого применения.
 */
async function runFilterUpdate(
  manual: boolean,
  respond?: (result: unknown) => void,
): Promise<void> {
  const finish = (ok: boolean, reason: string) => {
    if (respond !== undefined) respond({ ok, reason });
  };
  const { url } = FILTER_UPDATE_SOURCE;
  if (url === null) {
    finish(
      false,
      "источник обновлений не подтверждён — автообновление отключено до решения владельца",
    );
    return;
  }
  let candidate: chrome.declarativeNetRequest.Rule[];
  try {
    const response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(FILTER_UPDATE_SOURCE.timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > FILTER_UPDATE_SOURCE.maxBytes) {
      throw new Error("кандидат больше лимита размера");
    }
    const parsed: unknown = JSON.parse(text);
    const validated = validateDynamicRuleset(
      parsed && typeof parsed === "object" && "rules" in (parsed as object)
        ? (parsed as Record<string, unknown>)["rules"]
        : parsed,
    );
    if (!validated.ok || validated.rules === undefined) {
      throw new Error(validated.reason);
    }
    candidate = validated.rules;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const { failures } = await readFilterFlags();
    await chrome.storage.local.set({ filterFailures: failures + 1 });
    finish(manual, `не удалось обновить: ${reason}`);
    return;
  }
  try {
    const prior = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.storage.local.set({
      filterPending: true,
      lastFilterSnapshots: {
        previous: prior,
        current: candidate,
        savedAt: Date.now(),
      },
    });
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: prior.map((rule) => rule.id),
      addRules: candidate,
    });
    await chrome.storage.local.set({ filterPending: false });
    finish(manual, `обновлено: ${candidate.length} правил`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const { failures } = await readFilterFlags();
    const snapshots = await readFilterSnapshots();
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: existing.map((rule) => rule.id),
      addRules: snapshots?.previous ?? [],
    });
    await chrome.storage.local.set({
      filterPending: false,
      filterFailures: failures + 1,
    });
    finish(manual, `не удалось применить (откат к снимку): ${reason}`);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FILTER_ALARM_NAME) {
    void runFilterUpdate(false);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message === null || typeof message !== "object") return;
  const type = (message as { type?: unknown }).type;
  if (type !== "updateFiltersNow") return;
  void runFilterUpdate(true, (result) => sendResponse(result));
  return true; // ответ асинхронный
});

