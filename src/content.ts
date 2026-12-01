/**
 * Content-скрипт «Чистого интернета» (изолированный world, верхний кадр, http(s)).
 * Этап 4 — косметика из dist/cosmetic.json; этап 5 — пикер и правила пользователя.
 * Всё из страницы недоверено; исполняются только наши собственные строки CSS
 * с display:none!important (селекторы из валидированного разбора или пикера).
 */

/** Валидированные типы сообщений (строго: только от собственного расширения). */
const KNOWN_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "ping",
  "startPicker",
]);

function isKnownMessage(message: unknown): message is { type: string } {
  if (message === null || typeof message !== "object") return false;
  const type = (message as { type?: unknown }).type;
  return typeof type === "string" && KNOWN_MESSAGE_TYPES.has(type);
}

chrome.runtime.onMessage.addListener((message, sender) => {
  // Только посылки собственного расширения — не от других расширений и не от страницы.
  if (sender.id !== chrome.runtime.id) return;
  if (!isKnownMessage(message)) return;
  if (message.type === "startPicker") {
    startPicker();
  }
  return undefined; // ответ не ожидается
});

// ---------- Состояние ----------

async function readCurrentState(): Promise<{
  enabledGlobal: boolean;
  siteOff: boolean;
}> {
  const stored = await chrome.storage.local.get({
    enabledGlobal: true,
    disabledOrigins: [] as string[],
  });
  const enabledGlobal =
    typeof stored.enabledGlobal === "boolean" ? stored.enabledGlobal : true;
  const disabledOrigins = Array.isArray(stored.disabledOrigins)
    ? stored.disabledOrigins
    : [];
  return {
    enabledGlobal,
    siteOff: disabledOrigins.includes(window.location.origin),
  };
}

// ---------- Косметическая фильтрация (этап 4) ----------

const STYLE_ID = "ciad-cosmetic";
interface CosmeticIndex {
  generic: number[];
  domains: Record<string, number[]>;
  selectors: string[];
}

let cosmeticIndex: CosmeticIndex | null = null;

/** Наивный eTLD+1: последние две метки (те же правила, что в сборке). */
function naiveETLD1(hostname: string): string {
  const labels = hostname.split(".").filter(Boolean);
  return labels.length > 2 ? labels.slice(-2).join(".") : hostname;
}

function buildCosmeticCss(index: CosmeticIndex): string {
  const local = index.domains[naiveETLD1(window.location.hostname)] ?? [];
  const ids = [...local, ...index.generic];
  return ids
    .map((id) => index.selectors[id])
    .map((selector) => `${selector}{display:none!important}`)
    .join("");
}

function upsertStyle(id: string, css: string | null): void {
  document.getElementById(id)?.remove();
  if (css === null) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.documentElement.appendChild(style);
}

// ---------- Правила пользователя (этап 5) ----------

const USER_STYLE_ID = "ciad-user-rules";
interface UserRule {
  id: string;
  origin: string;
  selectors: string[];
  mode: "hide";
  createdAt: number;
  note: string;
}

/**
 * Строгая валидация с нормализацией: новое поле selectors (массив кандидатов)
 * или старое строковое selector (обратная совместимость чтения).
 */
function normalizeUserRule(value: unknown): UserRule | null {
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

async function readUserRules(): Promise<UserRule[]> {
  const stored = await chrome.storage.local.get({ userRules: [] as unknown[] });
  if (!Array.isArray(stored.userRules)) return [];
  const normalized: UserRule[] = [];
  for (const entry of stored.userRules) {
    const rule = normalizeUserRule(entry);
    if (rule !== null) normalized.push(rule);
  }
  return normalized;
}

async function saveUserRule(selectors: string[], note: string): Promise<void> {
  const rule: UserRule = {
    id: crypto.randomUUID(),
    origin: window.location.origin,
    selectors,
    mode: "hide",
    createdAt: Date.now(),
    note,
  };
  const rules = await readUserRules();
  await chrome.storage.local.set({ userRules: [...rules, rule] });
}

function buildUserCss(rules: UserRule[]): string {
  const origin = window.location.origin;
  return rules
    .filter((rule) => rule.origin === origin)
    .map((rule) => cssForSelectors(rule.selectors))
    .filter((css): css is string => css !== null)
    .map((css) => `${css}{display:none!important}`)
    .join("");
}

// ---------- Общая синхронизация применения ----------

async function syncApplication(): Promise<void> {
  const state = await readCurrentState();
  const on = state.enabledGlobal && !state.siteOff;
  if (!on) {
    upsertStyle(STYLE_ID, null);
    upsertStyle(USER_STYLE_ID, null);
    return;
  }
  upsertStyle(
    STYLE_ID,
    cosmeticIndex === null ? null : buildCosmeticCss(cosmeticIndex),
  );
  upsertStyle(USER_STYLE_ID, buildUserCss(await readUserRules()));
}

fetch(chrome.runtime.getURL("cosmetic.json"))
  .then((res) => (res.ok ? res.json() : null))
  .then((index: CosmeticIndex | null) => {
    if (index === null || typeof index !== "object") return;
    if (!Array.isArray(index.generic) || !Array.isArray(index.selectors)) return;
    if (typeof index.domains !== "object" || index.domains === null) return;
    cosmeticIndex = index;
    void syncApplication();
  })
  .catch(() => {
    // Файл недоступен — косметика не применяется, других действий нет.
  });

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area !== "local") return;
  void syncApplication();
  void refreshPickerPanel();
  void syncHoverPicker();
});

// Первичная синхронизация наведения (storage.onChanged при загрузке не срабатывает).
void syncHoverPicker();

// SPA: только восстановление наших стилей, если страница их удалила.
new MutationObserver(() => {
  if (document.getElementById(STYLE_ID) !== null) return;
  void syncApplication();
}).observe(document.documentElement, { childList: true, subtree: true });

// ---------- Пикер (этап 5) ----------

const HIGHLIGHT_CLASS = "ciad-picker-highlight";
const HIGHLIGHT_CSS = `.${HIGHLIGHT_CLASS}{outline:2px solid #1565c0!important;outline-offset:-2px}`;
const PICKER_ATTR = "data-ciad-picker";

type SaveMode = "one" | "analog" | "section";
interface PickerSession {
  target: Element;
  selectors: string[];
  count: number;
  locked: boolean;
  pending: "analog" | "section" | null;
  /** Стадия подтверждения «Аналогичных»: 1 — после первого нажатия, 2 — после широкого (>20). */
  analogStage: 0 | 1 | 2;
  hoverOverlay: HTMLDivElement;
  selectionOverlay: HTMLDivElement;
  panel: HTMLDivElement;
  info: HTMLDivElement;
}

let session: PickerSession | null = null;
const sessionListeners: (() => void)[] = [];

// Генерация селекторов/подсчёт — в picker/selectors.js (общий классический скрипт).
function isOwnElement(el: Element | null): boolean {
  if (el === null) return true;
  return el.closest(`[${PICKER_ATTR}]`) !== null;
}

function startPicker(): void {
  openPicker(null, true);
}

/** Полный режим (кнопка popup) перехватывает клики; режим по наведению (✕)
 * открывает панель сразу на зафиксированном элементе, клики проходят сквозь. */
function openPicker(initial: Element | null, interactive: boolean): void {
  if (session !== null) return;
  const hoverOverlay = document.createElement("div");
  const selectionOverlay = document.createElement("div");
  const panel = document.createElement("div");
  const info = document.createElement("div");
  info.setAttribute(PICKER_ATTR, "info");
  info.style.cssText = "margin-bottom:6px;";
  panel.setAttribute(PICKER_ATTR, "panel");
  Object.assign(hoverOverlay.style, {
    position: "fixed",
    display: "none",
    pointerEvents: "none",
    border: "2px solid #2e7d32",
    background: "rgba(46,125,50,0.25)",
    zIndex: "2147483645",
  });
  Object.assign(selectionOverlay.style, {
    position: "fixed",
    display: "none",
    pointerEvents: "none",
    border: "3px solid #1565c0",
    background: "rgba(21,101,192,0.18)",
    zIndex: "2147483646",
  });
  Object.assign(panel.style, {
    position: "fixed",
    top: "8px",
    right: "8px",
    zIndex: "2147483647",
    background: "#fff",
    border: "2px solid #2e7d32",
    borderRadius: "8px",
    padding: "10px",
    font: "12px system-ui, sans-serif",
    color: "#222",
    maxWidth: "360px",
    boxShadow: "0 2px 10px rgba(0,0,0,0.35)",
  });
  document.documentElement.append(hoverOverlay, selectionOverlay, panel);

  session = {
    target: initial ?? document.documentElement,
    selectors: [],
    count: 0,
    locked: !interactive,
    pending: null,
    analogStage: 0,
    hoverOverlay,
    selectionOverlay,
    panel,
    info,
  };
  upsertStyle("ciad-picker-style", HIGHLIGHT_CSS);
  if (hoverFrame !== null) hoverFrame.style.display = "none";
  if (hoverHide !== null) hoverHide.style.display = "none";
  panel.append(info);
  buildPanel();

  const onMouseMove = (event: MouseEvent) => {
    if (session === null || session.locked) return;
    if (!(event.target instanceof Element)) return;
    if (isOwnElement(event.target)) return;
    placeOverlay(session.hoverOverlay, event.target);
    refreshTransient(event.target);
  };
  const onClick = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    if (isOwnElement(event.target)) return;
    if (session === null) return;
    event.preventDefault();
    event.stopPropagation();
    session.locked = true;
    session.pending = null;
    session.analogStage = 0;
    session.target = event.target;
    updateSelection();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      endPicker();
    }
  };
  if (interactive) {
    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("click", onClick, true);
    sessionListeners.push(
      () => document.removeEventListener("mousemove", onMouseMove, true),
      () => document.removeEventListener("click", onClick, true),
    );
  }
  // Esc работает в обеих точках входа, включая панель по наведению.
  document.addEventListener("keydown", onKeyDown, true);
  sessionListeners.push(() =>
    document.removeEventListener("keydown", onKeyDown, true),
  );

  updateSelection();
  updatePanel();
}

function placeOverlay(overlay: HTMLDivElement, el: Element): void {
  const rect = el.getBoundingClientRect();
  overlay.style.display = "block";
  overlay.style.left = `${rect.left}px`;
  overlay.style.top = `${rect.top}px`;
  overlay.style.width = `${rect.width}px`;
  overlay.style.height = `${rect.height}px`;
}

function refreshTransient(el: Element): void {
  if (session === null) return;
  const candidates = generateCandidates(el);
  session.selectors = candidates.selectors;
  session.count = candidates.count;
  session.target = el;
  updatePanel();
}

function measure(el: Element): { selectors: string[]; count: number } {
  return generateCandidates(el);
}

function updateSelection(): void {
  if (session === null) return;
  const candidates = measure(session.target);
  session.selectors = candidates.selectors;
  session.count = candidates.count;
  placeOverlay(session.selectionOverlay, session.target);
  session.selectionOverlay.style.display = "block";
  session.hoverOverlay.style.display = "none";
}

/** Спуск на шаг вглубь: первый ребёнок, содержащий центр текущей рамки. */
function deepestAtPoint(container: Element, cx: number, cy: number): Element | null {
  for (const child of container.children) {
    const rect = child.getBoundingClientRect();
    if (cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom) {
      return deepestAtPoint(child, cx, cy) ?? child;
    }
  }
  return null;
}

function innerFrom(target: Element): Element | null {
  const rect = target.getBoundingClientRect();
  return deepestAtPoint(
    target,
    rect.left + rect.width / 2,
    rect.top + rect.height / 2,
  );
}

function buildPanel(): void {
  if (session === null) return;
  const buttons = document.createElement("div");
  buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
  session.panel.append(buttons);
  const mk = (label: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.setAttribute(PICKER_ATTR, "button");
    b.style.cssText =
      "font:12px system-ui,sans-serif;padding:5px 8px;border:1px solid #999;border-radius:6px;cursor:pointer;background:#fff;";
    return b;
  };

  const cancel = mk("Отмена (Esc)");
  cancel.addEventListener("click", () => endPicker());
  const wider = mk("Шире");
  wider.addEventListener("click", () => {
    if (session === null) return;
    const parent = session.target.parentElement;
    if (parent !== null && parent !== document.documentElement) {
      session.target = parent;
      session.pending = null;
      session.analogStage = 0;
      clearHighlights();
      updateSelection();
    }
    updatePanel();
  });
  const deeper = mk("Уже");
  deeper.addEventListener("click", () => {
    if (session === null) return;
    const inner = innerFrom(session.target);
    if (inner !== null && inner !== session.target) {
      session.target = inner;
      session.pending = null;
      session.analogStage = 0;
      clearHighlights();
      updateSelection();
    }
    updatePanel();
  });
  const saveOne = mk("Скрыть");
  saveOne.addEventListener("click", () => {
    if (session === null || session.count !== 1) return;
    const selectors = session.selectors;
    void saveUserRule(selectors, "скрытие: один элемент").then(() => endPicker());
  });
  const analog = mk("Скрыть аналогичные");
  analog.addEventListener("click", () => {
    if (session === null) return;
    if (session.pending === null) {
      const s = componentSelector(session.target);
      if (s === null) {
        updatePanel("нет устойчивого класса — попробуйте «Шире»");
        return;
      }
      session.selectors = [s];
      session.count = countForSelectors([s]);
      session.pending = "analog";
      session.analogStage = 1;
      clearHighlights();
      document.querySelectorAll(s).forEach((el) => {
        if (!isOwnElement(el)) el.classList.add(HIGHLIGHT_CLASS);
      });
      updatePanel("подтверждение: кнопка ещё раз скроет все N");
      return;
    }
    // Широкое правило (>20 элементов) требует третьего нажатия.
    if (session.analogStage === 1 && session.count > 20) {
      session.analogStage = 2;
      updatePanel(
        `широкая аналогия: ${session.count} элементов — подтвердите ещё раз`,
      );
      return;
    }
    clearHighlights();
    const selectors = session.selectors;
    void saveUserRule(selectors, "скрытие: аналогичные").then(() => endPicker());
  });
  const section = mk("Раздел");
  section.addEventListener("click", () => {
    if (session === null) return;
    if (session.pending === null) {
      const parent = session.target.parentElement;
      if (parent === null || parent === document.documentElement) return;
      clearHighlights();
      session.target = parent;
      session.pending = "section";
      updateSelection();
      session.target.classList.add(HIGHLIGHT_CLASS);
      updatePanel("подтверждение: кнопка ещё раз скроет весь блок");
      return;
    }
    clearHighlights();
    const selectors = session.selectors;
    void saveUserRule(selectors, "скрытие: раздел").then(() => endPicker());
  });

  buttons.append(wider, deeper, saveOne, analog, section, cancel);
}

function clearHighlights(): void {
  document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach((el) => {
    el.classList.remove(HIGHLIGHT_CLASS);
  });
}

function updatePanel(extra?: string): void {
  if (session === null) return;
  const modeName =
    session.pending === "analog"
      ? "Режим: аналогичные"
      : session.pending === "section"
        ? "Режим: раздел"
        : "Режим: один элемент";
  const firstSelector = session.selectors[0] ?? "—";
  const shortSelector =
    firstSelector.length > 56
      ? `${firstSelector.slice(0, 53)}…`
      : firstSelector;
  const extraCandidates =
    session.selectors.length > 1
      ? ` · запасной кандидат готов (+${session.selectors.length - 1})`
      : "";
  // Предупреждение о слишком широком выборе (без блокировки — решает владелец).
  const targetRect = session.target.getBoundingClientRect();
  const tooWide =
    session.target.tagName === "HTML" ||
    session.target.tagName === "BODY" ||
    (targetRect.width > window.innerWidth * 0.7 &&
      targetRect.height > window.innerHeight * 0.7);
  session.info.style.color = tooWide ? "#a97b00" : "";
  session.info.textContent =
    `${modeName} · ${shortSelector} · совпадений: ${session.count}${extraCandidates}` +
    (extra !== undefined ? ` · ${extra}` : "") +
    (tooWide
      ? " · ВЫБОР СЛИШКОМ ШИРОК — нажми «Уже» или кликни точнее по блоку"
      : "") +
    (session.pending === null && session.count !== 1
      ? " · скрытие требует ровно 1 совпадение (Шире — к родителю)"
      : "");
}

function refreshPickerPanel(): void {
  if (session !== null) updatePanel();
}

function endPicker(): void {
  clearHighlights();
  while (sessionListeners.length > 0) {
    sessionListeners.pop()?.();
  }
  session?.hoverOverlay.remove();
  session?.selectionOverlay.remove();
  session?.panel.remove();
  upsertStyle("ciad-picker-style", null);
  session = null;
}

// ---------- Лёгкий пикер по наведению (этап 5+) ----------

const HOVER_FRAME_ID = "ciad-hover-frame";
const HOVER_HIDE_ID = "ciad-hover-hide";
let hoverAttached = false;
let hoverFrame: HTMLDivElement | null = null;
let hoverHide: HTMLDivElement | null = null;
let hoverTarget: Element | null = null;
let hoverRafPending = false;
const hoverOffListeners: (() => void)[] = [];

async function isHoverPickerOn(): Promise<boolean> {
  const stored = await chrome.storage.local.get({ hoverPicker: false });
  return stored.hoverPicker === true;
}

/** Синхронизация слушателей наведения: только пока галочка включена и режим ON. */
async function syncHoverPicker(): Promise<void> {
  const state = await readCurrentState();
  const needed =
    state.enabledGlobal && !state.siteOff && (await isHoverPickerOn());
  if (needed && !hoverAttached) {
    attachHoverPicker();
  } else if (!needed && hoverAttached) {
    detachHoverPicker();
  }
}

function attachHoverPicker(): void {
  if (hoverAttached) return;
  hoverAttached = true;
  hoverFrame = document.createElement("div");
  hoverFrame.id = HOVER_FRAME_ID;
  hoverFrame.setAttribute(PICKER_ATTR, "hover");
  Object.assign(hoverFrame.style, {
    position: "fixed",
    display: "none",
    pointerEvents: "none",
    border: "1.5px solid #1565c0",
    zIndex: "2147483640",
  });
  hoverHide = document.createElement("div");
  hoverHide.id = HOVER_HIDE_ID;
  hoverHide.setAttribute(PICKER_ATTR, "hover-hide");
  hoverHide.textContent = "✕ Скрыть";
  Object.assign(hoverHide.style, {
    position: "fixed",
    display: "none",
    zIndex: "2147483641",
    background: "#1565c0",
    color: "#fff",
    font: "600 11px system-ui, sans-serif",
    padding: "3px 8px",
    borderRadius: "6px 6px 0 0",
    cursor: "pointer",
    boxShadow: "0 1px 6px rgba(0,0,0,0.4)",
  });
  document.documentElement.append(hoverFrame, hoverHide);

  const onMove = (event: MouseEvent) => {
    if (hoverRafPending) return;
    hoverRafPending = true;
    requestAnimationFrame(() => {
      hoverRafPending = false;
      if (!hoverAttached) return;
      if (session !== null || event.target === null) return;
      if (!(event.target instanceof Element) || isOwnElement(event.target)) {
        return;
      }
      hoverTarget = event.target;
      placeHoverIndicators(event.target);
    });
  };
  const onScroll = () => {
    if (session !== null || hoverTarget === null) return;
    placeHoverIndicators(hoverTarget);
  };
  const onHideClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (session !== null || hoverTarget === null) return;
    // Кнопка ✕ — единственная точка активации: клики страницы проходят сквозь.
    openPicker(hoverTarget, false);
  };
  document.addEventListener("mousemove", onMove, { passive: true });
  document.addEventListener("scroll", onScroll, { passive: true });
  hoverHide.addEventListener("click", onHideClick, true);
  hoverOffListeners.push(
    () => document.removeEventListener("mousemove", onMove),
    () => document.removeEventListener("scroll", onScroll),
    () => hoverHide?.removeEventListener("click", onHideClick, true),
  );
}

function detachHoverPicker(): void {
  if (!hoverAttached) return;
  hoverAttached = false;
  while (hoverOffListeners.length > 0) hoverOffListeners.pop()?.();
  hoverFrame?.remove();
  hoverHide?.remove();
  hoverFrame = null;
  hoverHide = null;
  hoverTarget = null;
}

function placeHoverIndicators(el: Element): void {
  if (hoverFrame === null || hoverHide === null) return;
  const rect = el.getBoundingClientRect();
  hoverFrame.style.display = "block";
  hoverFrame.style.left = `${rect.left}px`;
  hoverFrame.style.top = `${rect.top}px`;
  hoverFrame.style.width = `${rect.width}px`;
  hoverFrame.style.height = `${rect.height}px`;
  hoverHide.style.display = "block";
  // Реальные размеры кнопки (после display:block) для честного клампа в окно.
  const buttonWidth = hoverHide.offsetWidth > 0 ? hoverHide.offsetWidth : 72;
  const buttonHeight = hoverHide.offsetHeight > 0 ? hoverHide.offsetHeight : 22;
  // У самого верха окна кнопку кладём ВНУТРИ элемента у его верхнего угла.
  const inside = rect.top < buttonHeight + 2;
  const rawLeft = rect.right - buttonWidth;
  const left = Math.min(
    window.innerWidth - buttonWidth,
    Math.max(0, rawLeft),
  );
  const rawTop = inside ? rect.top + 2 : rect.top - buttonHeight;
  const top = Math.min(
    window.innerHeight - buttonHeight,
    Math.max(0, rawTop),
  );
  hoverHide.style.left = `${left}px`;
  hoverHide.style.top = `${top}px`;
}
