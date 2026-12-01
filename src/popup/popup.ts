/**
 * Popup «Чистого интернета»: глобальный выключатель и выключатель «на этом сайте».
 * Без счётчиков и истории. Origin верхней вкладки читаем по кнопке — activeTab.
 * Решение по поддоменам (этап 8 уточнит): ключ — точное совпадение origin.
 */

interface ExtensionState {
  enabledGlobal: boolean;
  disabledOrigins: string[];
}

const popupDefaults = {
  enabledGlobal: true,
  disabledOrigins: [] as string[],
};

const globalToggle = document.getElementById(
  "global-toggle",
) as HTMLButtonElement;
const siteToggle = document.getElementById(
  "site-toggle",
) as HTMLButtonElement;
const siteHost = document.getElementById("site-host") as HTMLElement;
const hoverPickerCheckbox = document.getElementById(
  "hover-picker",
) as HTMLInputElement;

/** Текущее состояние из storage (с дефолтами). */
async function readPopupState(): Promise<ExtensionState> {
  const stored = await chrome.storage.local.get({
    enabledGlobal: popupDefaults.enabledGlobal,
    disabledOrigins: popupDefaults.disabledOrigins,
  });
  const enabledGlobal = typeof stored.enabledGlobal === "boolean" ? stored.enabledGlobal : popupDefaults.enabledGlobal;
  let disabledOrigins = popupDefaults.disabledOrigins;
  if (Array.isArray(stored.disabledOrigins)) {
    disabledOrigins = stored.disabledOrigins.filter(
      (o): o is string => typeof o === "string",
    );
  }
  return { enabledGlobal, disabledOrigins };
}

/** Origin верхней вкладки (только http/https); null, если недоступен. */
async function getTopFrameOrigin(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return null;
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null; // browser:// и прочие служебные страницы — выключатель не работает
  }
}

function renderState(state: ExtensionState): void {
  // Кнопка показывает состояние (Вкл = очистка активна), клик переключает.
  globalToggle.textContent = state.enabledGlobal ? "Вкл" : "Выкл";
  globalToggle.classList.toggle("on", state.enabledGlobal);
  globalToggle.classList.toggle("off", !state.enabledGlobal);
}

function renderSite(origin: string | null, state: ExtensionState): void {
  if (origin === null) {
    siteToggle.disabled = true;
    siteToggle.textContent = "—";
    siteToggle.classList.remove("on", "off");
    siteHost.textContent = "недоступно";
    return;
  }
  siteToggle.disabled = false;
  const enabled = !state.disabledOrigins.includes(origin);
  const hostname = origin.replace(/^https?:\/\//, "");
  siteHost.textContent = hostname;
  siteToggle.textContent = enabled ? "Вкл" : "Выкл";
  siteToggle.classList.toggle("on", enabled);
  siteToggle.classList.toggle("off", !enabled);
}

async function init(): Promise<void> {
  const [state, origin] = await Promise.all([readPopupState(), getTopFrameOrigin()]);
  renderState(state);
  renderSite(origin, state);

  globalToggle.addEventListener("click", async () => {
    const current = await readPopupState();
    await chrome.storage.local.set({ enabledGlobal: !current.enabledGlobal });
    renderState({ ...current, enabledGlobal: !current.enabledGlobal });
  });

  siteToggle.addEventListener("click", async () => {
    const current = await readPopupState();
    const top = await getTopFrameOrigin();
    if (top === null) return;
    const disabled = current.disabledOrigins.includes(top);
    const disabledOrigins = disabled
      ? current.disabledOrigins.filter((o) => o !== top)
      : [...current.disabledOrigins, top];
    await chrome.storage.local.set({ disabledOrigins });
    renderSite(top, { ...current, disabledOrigins });
  });

  hideElementButton.disabled = origin === null;
  exportRulesButton.disabled = origin === null;
  hideElementButton.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "startPicker" });
    } catch {
      // Контент-скрипта на этой вкладке нет (служебная страница) — ничего не делаем.
    }
    window.close(); // popup закрывается, режим живёт в content-скрипте вкладки
  });

  await renderRuleList(origin);
}

// ---------- Пикер и правила текущего сайта (этап 5) ----------

const hideElementButton = document.getElementById(
  "hide-element",
) as HTMLButtonElement;
const rulesListBox = document.getElementById("rules-list") as HTMLDivElement;
const rulesCountLabel = document.getElementById("rules-count") as HTMLElement;
const undoRuleButton = document.getElementById(
  "undo-last-rule",
) as HTMLButtonElement;
const resetRuleButton = document.getElementById(
  "reset-rules",
) as HTMLButtonElement;
const rulesEmptyBox = document.getElementById("rules-empty") as HTMLElement;

/** Форма правила пользователя (не совпадает с content-скриптом: общая область). */
interface PopupRule {
  id: string;
  origin: string;
  selectors: string[];
  mode: "hide";
  createdAt: number;
  note: string;
}

/** Нормализация: новое поле selectors (массив) или старый строковый selector. */
function popupNormalizeRule(value: unknown): PopupRule | null {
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
    raw["id"].length === 0 ||
    typeof raw["origin"] !== "string" ||
    raw["origin"].length === 0 ||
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

async function popupRulesFor(origin: string | null): Promise<PopupRule[]> {
  if (origin === null) return [];
  const stored = await chrome.storage.local.get({ userRules: [] as unknown[] });
  if (!Array.isArray(stored.userRules)) return [];
  const rules: PopupRule[] = [];
  for (const entry of stored.userRules) {
    const rule = popupNormalizeRule(entry);
    if (rule !== null && rule.origin === origin) rules.push(rule);
  }
  return rules.sort((a, b) => a.createdAt - b.createdAt);
}

async function renderRuleList(origin: string | null): Promise<void> {
  const rules = await popupRulesFor(origin);
  rulesCountLabel.textContent = `${rules.length} на этом сайте`;
  rulesEmptyBox.hidden = rules.length !== 0;
  undoRuleButton.disabled = rules.length === 0;
  resetRuleButton.disabled = rules.length === 0;
  rulesListBox.replaceChildren();
  for (const rule of rules) {
    const row = document.createElement("div");
    row.className = "rule-row";
    const label = document.createElement("span");
    label.style.cssText = "font-size:11px;color:#333;overflow:hidden;";
    const primary = rule.selectors[0] ?? "";
    label.textContent =
      primary.length > 30 ? `${primary.slice(0, 27)}…` : primary;
    // Tooltip: полные оба кандидата — владелица может переслать их для отладки.
    label.title =
      rule.selectors.join("\n") +
      (rule.note.length > 0 ? `\n(${rule.note})` : "");
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "×";
    del.style.cssText = "width:22px;height:22px;padding:0;line-height:1;";
    del.addEventListener("click", async () => {
      await deleteRuleById(rule.id);
      const currentOrigin = await awaitOrigin();
      await renderRuleList(currentOrigin);
    });
    row.append(label, del);
    rulesListBox.append(row);
  }
}

let lastVisibleOrigin: string | null = null;

/** Origin верхней вкладки с кэшем для перерисовки по storage.onChanged. */
async function awaitOrigin(): Promise<string | null> {
  const top = await getTopFrameOrigin();
  lastVisibleOrigin = top;
  return top;
}

async function deleteRuleById(id: string): Promise<void> {
  const stored = await chrome.storage.local.get({ userRules: [] as unknown[] });
  const rules = Array.isArray(stored.userRules) ? stored.userRules : [];
  await chrome.storage.local.set({
    userRules: rules.filter((r) => (r as PopupRule).id !== id),
  });
}

/** Отмена последнего сохранения = удаление нового правила (без истории). */
undoRuleButton.addEventListener("click", async () => {
  const origin = lastVisibleOrigin ?? (await awaitOrigin());
  const rules = await popupRulesFor(origin);
  const last = rules[rules.length - 1];
  if (last === undefined) return;
  await deleteRuleById(last.id);
  await renderRuleList(origin);
});

resetRuleButton.addEventListener("click", async () => {
  const origin = lastVisibleOrigin ?? (await awaitOrigin());
  if (origin === null) return;
  const stored = await chrome.storage.local.get({ userRules: [] as unknown[] });
  const rules = Array.isArray(stored.userRules) ? stored.userRules : [];
  await chrome.storage.local.set({
    userRules: rules.filter((r) => (r as PopupRule).origin !== origin),
  });
  await renderRuleList(origin);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !("userRules" in changes)) return;
  void awaitOrigin().then((o) => renderRuleList(o));
});

// ---------- Пикер по наведению: галочка (этап 5+) ----------

/** Строгое чтение галочки (boolean валидируется, default = выключено). */
async function readHoverOption(): Promise<boolean> {
  const stored = await chrome.storage.local.get({ hoverPicker: false });
  return stored.hoverPicker === true;
}

void Promise.resolve().then(async () => {
  hoverPickerCheckbox.checked = await readHoverOption();
});
hoverPickerCheckbox.addEventListener("change", () => {
  void chrome.storage.local.set({ hoverPicker: hoverPickerCheckbox.checked });
});

// ---------- Обновление фильтров (этап 8, часть А) ----------

const filtersAutoButton = document.getElementById(
  "filters-auto",
) as HTMLButtonElement;
const filtersNowButton = document.getElementById(
  "filters-update-now",
) as HTMLButtonElement;
const filtersStatus = document.getElementById("filters-status") as HTMLElement;

function renderFiltersAuto(enabled: boolean): void {
  filtersAutoButton.textContent = enabled ? "Вкл" : "Выкл";
  filtersAutoButton.classList.toggle("on", enabled);
  filtersAutoButton.classList.toggle("off", !enabled);
}

void Promise.resolve().then(async () => {
  const stored = await chrome.storage.local.get({ filtersAutoUpdate: false });
  renderFiltersAuto(stored.filtersAutoUpdate === true);
});

filtersAutoButton.addEventListener("click", async () => {
  const stored = await chrome.storage.local.get({ filtersAutoUpdate: false });
  const enabled = stored.filtersAutoUpdate !== true;
  await chrome.storage.local.set({ filtersAutoUpdate: enabled });
  renderFiltersAuto(enabled);
  filtersStatus.textContent = enabled
    ? "Автопроверка включена; первая проверка запустится в worker"
    : "Автопроверка выключена";
});

filtersNowButton.addEventListener("click", () => {
  filtersNowButton.disabled = true;
  filtersStatus.textContent = "Загружаю…";
  chrome.runtime.sendMessage({ type: "updateFiltersNow" }, (result) => {
    filtersNowButton.disabled = false;
    const response = result as { ok?: boolean; reason?: string } | undefined;
    if (response === undefined) {
      filtersStatus.textContent = "worker не ответил";
      return;
    }
    filtersStatus.textContent =
      (response.ok === true ? "Готово: " : "Не вышло: ") + (response.reason ?? "");
  });
});

// ---------- Перенос настроек и правил (этап 8, часть Б) ----------

const exportSettingsButton = document.getElementById(
  "export-settings",
) as HTMLButtonElement;
const importSettingsButton = document.getElementById(
  "import-settings",
) as HTMLButtonElement;
const exportRulesButton = document.getElementById(
  "export-rules",
) as HTMLButtonElement;
const importRulesButton = document.getElementById(
  "import-rules",
) as HTMLButtonElement;
const transferStatus = document.getElementById("transfer-status") as HTMLElement;
const transferFileInput = document.getElementById(
  "transfer-file",
) as HTMLInputElement;

/** Скачивание без расширения downloads: Blob + ссылка в popup. */
function downloadJson(name: string, payload: object): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  transferStatus.textContent = `Файл ${name} подготовлен к скачиванию`;
}

exportSettingsButton.addEventListener("click", async () => {
  const stored = await chrome.storage.local.get({
    enabledGlobal: true,
    disabledOrigins: [] as string[],
    filtersAutoUpdate: false,
    hoverPicker: false,
  });
  downloadJson("clean-internet-settings.json", {
    format: "clean-internet-settings",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: {
      enabledGlobal: stored.enabledGlobal === true,
      disabledOrigins: Array.isArray(stored.disabledOrigins)
        ? stored.disabledOrigins.filter((o): o is string => typeof o === "string")
        : [],
      filtersAutoUpdate: stored.filtersAutoUpdate === true,
      hoverPicker: stored.hoverPicker === true,
    },
  });
});

importSettingsButton.addEventListener("click", () => {
  pendingImport = "settings";
  transferFileInput.click();
});

exportRulesButton.addEventListener("click", async () => {
  const origin = await awaitOrigin();
  if (origin === null) {
    transferStatus.textContent = "Нет доступного сайта для правил";
    return;
  }
  const rules = await popupRulesFor(origin);
  if (rules.length === 0) {
    transferStatus.textContent = "На этом сайте нет правил для экспорта";
    return;
  }
  downloadJson(`clean-internet-rules-${hostnameOf(origin)}.json`, {
    format: "clean-internet-site-rules",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: { origin, rules },
  });
});

importRulesButton.addEventListener("click", () => {
  pendingImport = "site-rules";
  transferFileInput.click();
});

let pendingImport: "settings" | "site-rules" | null = null;

function hostnameOf(origin: string): string {
  return origin.replace(/^https?:\/\//, "").replace(/[^\w.-]+/g, "_");
}

transferFileInput.addEventListener("change", async () => {
  const mode = pendingImport;
  const file = transferFileInput.files?.[0];
  transferFileInput.value = "";
  pendingImport = null;
  if (mode === null || file === undefined || file === null) return;
  const text = await file.text();
  const result = validateTransferText(text);
  if (!result.ok || result.data === undefined) {
    transferStatus.textContent = `Импорт отклонён: ${result.reason}. Хранилище не менялось`;
    return;
  }
  if (mode === "settings" && result.format === "clean-internet-settings") {
    const data = result.data as {
      enabledGlobal: boolean;
      disabledOrigins: string[];
      filtersAutoUpdate: boolean;
      hoverPicker: boolean;
    };
    await chrome.storage.local.set({
      enabledGlobal: data.enabledGlobal,
      disabledOrigins: data.disabledOrigins,
      filtersAutoUpdate: data.filtersAutoUpdate,
      hoverPicker: data.hoverPicker,
    });
    transferStatus.textContent = "Настройки импортированы";
    const refreshed = await Promise.all([readPopupState(), getTopFrameOrigin()]);
    renderState(refreshed[0]);
    renderSite(refreshed[1], refreshed[0]);
    return;
  }
  if (mode === "site-rules" && result.format === "clean-internet-site-rules") {
    const data = result.data as { origin: string; rules: TransferRule[] };
    const stored = await chrome.storage.local.get({ userRules: [] as unknown[] });
    const merged = mergeTransferRules(stored.userRules as unknown[], data.rules);
    await chrome.storage.local.set({ userRules: merged });
    transferStatus.textContent = `Импортировано правил: ${merged.length}`;
    await renderRuleList(lastVisibleOrigin ?? (await awaitOrigin()));
    return;
  }
  transferStatus.textContent = "Файл не подходит выбранному пункту импорта";
});

void init();

