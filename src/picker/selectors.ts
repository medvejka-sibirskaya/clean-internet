/**
 * Устойчивые селекторы пикера (этап 5) — генерация кандидатов и подсчёт.
 * Классический скрипт БЕЗ обращений к chrome.*: тот же код работает в
 * content-скрипте и в smoke-тесте на Node (vm + jsdom).
 * Загружается перед content.js (см. manifest content_scripts).
 */

/** Отсекает хрупкие автогенерённые токены (хэши, миграционные стили). */
function stableToken(token: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(token)) return false;
  if (/\d{4,}/.test(token)) return false;
  if (/^(js-|css-|svelte|emotion|chakra)/i.test(token)) return false;
  return true;
}

/**
 * Хэш-подобный класс (CSS-in-JS, например L4DNxWv, s1xKz, Rk9mVp): без
 * разделителей, цифра в середине/конце, смешанный регистр. Семантичные
 * (rb-slot, rb-slot_plug, item2, promo-card) остаются не-хэшами.
 */
function isHashLike(token: string): boolean {
  if (/[-_.]/.test(token)) return false; // разделители — семантично
  if (/^[a-z]{5,}$/.test(token)) return false; // слово строчными без цифр
  if (!/^[A-Za-z]/.test(token)) return false; // начинается с цифры — не класс-хэш
  const hasDigit = /\d/.test(token);
  const mixedCase = /[a-z]/.test(token) && /[A-Z]/.test(token);
  return hasDigit && mixedCase;
}

function isValidSelector(candidate: string): boolean {
  try {
    document.createDocumentFragment().querySelector(candidate);
    return true;
  } catch {
    return false;
  }
}

/** Селектор по data-атрибуту (приоритет 2). */
function dataAttrSelector(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  for (const attr of el.getAttributeNames()) {
    if (!attr.startsWith("data-")) continue;
    const value = el.getAttribute(attr) ?? "";
    if (
      value.length > 0 &&
      value.length <= 32 &&
      /^[A-Za-z0-9_\-:\/.]+$/.test(value) &&
      stableToken(attr.slice(5))
    ) {
      const candidate = `${tag}[${attr}="${value}"]`;
      if (isValidSelector(candidate)) return candidate;
    }
  }
  return null;
}

/** Селектор по семантичному классу (приоритет 3; хэш-классы не годятся). */
function semanticClassSelector(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  const goodClass = Array.from(el.classList).find(
    (className) => stableToken(className) && !isHashLike(className),
  );
  if (goodClass) {
    const candidate = `${tag}.${goodClass}`;
    if (isValidSelector(candidate)) return candidate;
  }
  return null;
}

/** Хэш-класс — только последний кандидат, чтобы текущая загрузка скрывалась. */
function hashClassSelector(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  const hashClass = Array.from(el.classList).find(
    (className) => stableToken(className) && isHashLike(className),
  );
  if (hashClass) {
    const candidate = `${tag}.${hashClass}`;
    if (isValidSelector(candidate)) return candidate;
  }
  return null;
}

/** Селектор по классу-компоненту или data-атрибуту (без id). */
function componentSelector(el: Element): string | null {
  return dataAttrSelector(el) ?? semanticClassSelector(el);
}

/** Якорь для структурного кандидата: устойчивый id/класс/атрибут предка.
 * html/head/body якорями быть не могут; хэш-классы вверх не тащатся. */
function anchorSelector(node: Element): string | null {
  const rootTag = node.tagName;
  if (rootTag === "HTML" || rootTag === "BODY" || rootTag === "HEAD") {
    return null;
  }
  const id = node.getAttribute("id");
  if (id && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id) && !/\d{3,}/.test(id)) {
    return `#${id}`;
  }
  return dataAttrSelector(node) ?? semanticClassSelector(node);
}

/** Частично совпадающий класс → [class*="стабильная_подстрока"].
 * Хэш-подобные классы не тащатся наверх (не якорь, не признак). */
function partialClassRefinement(el: Element): string | null {
  for (const className of el.classList) {
    if (!stableToken(className) || isHashLike(className)) continue;
    if (/\d{4,}/.test(className)) continue;
    const match = className.match(/[A-Za-z]{4,}/);
    if (match === null) continue;
    const refined = `${el.tagName.toLowerCase()}[class*="${match[0]}"]`;
    if (isValidSelector(refined)) return refined;
  }
  return null;
}

/** Признак «не первый среди одноимённых» вместо длинных позиционных цепочек. */
function positionalKey(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (parent === null) return tag;
  const sameKind = Array.from(parent.children).filter(
    (child) => child.tagName === el.tagName,
  );
  if (sameKind.length <= 1) return tag;
  const index = sameKind.indexOf(el);
  if (index === -1) return tag;
  const key =
    index === 0
      ? `${tag}:first-of-type`
      : `${tag}:nth-of-type(${index + 1})`;
  return isValidSelector(key) ? key : tag;
}

/**
 * Признак цели для структурного кандидата — БЕЗ точного автогенерённого класса:
 * data-атрибут → частичный класс ([class*="..."]) → позиция среди одноимённых.
 */
function fallbackSelfKey(el: Element): string | null {
  const attr = dataAttrSelector(el);
  if (attr !== null) return attr;
  const partial = partialClassRefinement(el);
  if (partial !== null) return partial;
  return positionalKey(el);
}

/**
 * Структурный кандидат: ближайший предок (до трёх прыжков) с устойчивым
 * id/классом/атрибутом + признаки цели внутри; без длинных nth-of-type цепочек.
 */
function anchoredSelector(el: Element): string | null {
  const parts: string[] = [];
  let node: Element | null = el;
  for (let hop = 0; hop <= 3; hop += 1) {
    if (node === null || node.parentElement === null) return null;
    const key = fallbackSelfKey(node);
    if (key === null) return null;
    parts.unshift(key);
    const anchor = anchorSelector(node.parentElement);
    if (anchor !== null) {
      const candidate = `${anchor} > ${parts.join(" > ")}`;
      return isValidSelector(candidate) ? candidate : null;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Лестница приоритетов: (1) устойчивый id; (2) data-атрибут; (3) семантичный
 * класс (+ якорный запасной от семантичного предка); если семантики нет —
 * (4) якорный структурный кандидат и (5) хэш-класс последним, чтобы текущая
 * загрузка всё равно скрывалась.
 */
function generateCandidates(el: Element): {
  selectors: string[];
  count: number;
} {
  const selectors: string[] = [];
  const id = el.getAttribute("id");
  if (id && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id) && !/\d{3,}/.test(id)) {
    const primary = `#${id}`;
    if (isValidSelector(primary)) selectors.push(primary);
  }
  if (selectors.length === 0) {
    const data = dataAttrSelector(el);
    if (data !== null) selectors.push(data);
  }
  if (selectors.length === 0) {
    const semantic = semanticClassSelector(el);
    if (semantic !== null) selectors.push(semantic);
  }
  if (selectors.length === 0) {
    // Ничего семантичного: якорный структурный кандидат + хэш-класс последним.
    const fallback = anchoredSelector(el);
    if (fallback !== null) selectors.push(fallback);
    const hash = hashClassSelector(el);
    if (hash !== null && !selectors.includes(hash)) selectors.push(hash);
  } else if (!selectors[0].startsWith("#")) {
    // Семантичный primary — якорный запасной страхует перерисовку слотов.
    const fallback = anchoredSelector(el);
    if (fallback !== null && !selectors.includes(fallback)) {
      selectors.push(fallback);
    }
  }
  return { selectors, count: countForSelectors(selectors) };
}

/** Число уникальных элементов, подходящих под объединение кандидатов. */
function countForSelectors(selectors: string[]): number {
  const matched = new Set<Element>();
  for (const candidate of selectors) {
    if (!isValidSelector(candidate)) continue;
    try {
      document.querySelectorAll(candidate).forEach((el) => matched.add(el));
    } catch {
      // невалидный кандидат пропускается, это уже проверено выше
    }
  }
  return matched.size;
}

/** CSS-строка для применения: кандидаты через запятую. */
function cssForSelectors(selectors: string[]): string | null {
  const valid = selectors.filter((candidate) => isValidSelector(candidate));
  if (valid.length === 0) return null;
  return valid.join(", ");
}
