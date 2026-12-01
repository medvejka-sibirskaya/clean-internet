# LICENSES — заимствованные списки фильтров (этап 3)

Источник каждого списка зафиксирован точным URL; копии скачаны в `filters/network/` один раз командой `npm run fetch-filters` (сборка конвертирует только копии, сеть при сборке не нужна).

## easylist.txt

- **Name:** EasyList
- **Source URL:** https://easylist.to/easylist/easylist.txt
- **Ревизия:** Version 202611301041 (Last modified 30 Nov 2026 10:41 UTC; commit c361543fff6ff7a355ec3a26b78f6830c8e9cf5c)
- **Дата загрузки:** 30.11.2026 (команда `npm run fetch-filters`)
- **Лицензия:** EasyList Repository Licences — двойная: GNU GPL версии 3 или новее, ИЛИ Creative Commons Attribution-ShareAlike 3.0 (на выбор); подтверждено официальной страницей https://easylist.to/pages/licence.html
- **Атрибуция:** EasyList (https://easylist.to/) — источник части сетевых правил блокировки в статическом наборе `rules/easylist.json`.

## adguard-russian.txt

- **Name:** AdGuard Russian filter (filterId 1 каталога Chromium-расширений AdGuard)
- **Source URL:** https://filters.adtidy.org/extension/chromium/filters/1.txt
- **Ревизия:** Version 2.1.9.88 (TimeUpdated 2026-11-30T02:10:53+00:00; checksum wD1CsO0CXn+Gsa2uFD6hTw)
- **Дата загрузки:** 30.11.2026 (команда `npm run fetch-filters`)
- **Лицензия:** GNU GPL v3, LICENSE репозитория https://github.com/AdguardTeam/AdguardFilters/blob/master/LICENSE
- **Атрибуция:** AdGuard Russian filter (© AdGuard, https://github.com/AdguardTeam/AdGuardFilters) — источник части сетевых правил блокировки в статическом наборе `rules/adguard-russian.json`.

Конвертация в DNR: `@adguard/dnr-converter` 2.1.1 + `@adguard/agtree` 4.4.0 (только сборочная ступень Node 24, в продукт не входит; лицензия конвертера — MIT, см. репозиторий пакета).
