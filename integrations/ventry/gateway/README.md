# Ventry Engineering MCP gateway

Один Streamable HTTP endpoint для пяти движков. Шлюз сохраняет имена с префиксом движка, схемы аргументов и формат результата. Список инструментов берётся из действующих мостов и сверяется с серверным allowlist.

| Движок и проверенная ревизия исходников | Подключение |
|---|---|
| [ECC](https://github.com/lolokeksu09/ECC/tree/f6406dd3f001dae8b0f2f1ac7a98c7b9896f33d2/integrations/ventry) | `VENTRY_ECC_URL=http://127.0.0.1:18084/mcp` и `VENTRY_ECC_TOKEN`. Процесс memory-http с `ECC_BRIDGE_PORT=18084`, отдельным хранилищем проекта и своим `ECC_BRIDGE_TOKEN`. |
| [Repomix](https://github.com/lolokeksu09/repomix/tree/870abcaba863421fc6f3f2046d0650f7a3d9567d/deploy/chatgpt-mcp) | `VENTRY_REPOMIX_URL=http://127.0.0.1:18081/mcp` и `VENTRY_REPOMIX_TOKEN`. Существующий мост с allowlist публичных репозиториев, проверкой SHA и Secretlint. |
| [Playwright MCP](https://github.com/lolokeksu09/playwright-mcp/tree/cacc96fef02b3b1c80b7faf1855ba19b0d4da4ca/deploy/chatgpt-qa) | `VENTRY_PLAYWRIGHT_URL=http://127.0.0.1:18082/mcp` и `VENTRY_PLAYWRIGHT_TOKEN`. Изолированный Chromium и разрешённая QA-страница. |
| [Maestro](https://github.com/lolokeksu09/Maestro/tree/f351cdad4037cf38f3fb3130b2ee1322e6f3ef2b/deploy/chatgpt-qa) | `VENTRY_MAESTRO_URL=http://127.0.0.1:18083/mcp` и `VENTRY_MAESTRO_TOKEN`. Оригинальный stdio через существующий мост, выделенный Android-эмулятор и проверенные неизменяемые flows. |
| [Sentry Toolkit](https://github.com/lolokeksu09/toolkit/tree/57ce2e0fd0dfcfb06065f0b85c1d46402b14fb1c) | Официальный SaaS MCP с `Sentry-Bearer` и `skills=inspect,triage`. Задать `VENTRY_SENTRY_ORGANIZATION`, `VENTRY_SENTRY_PROJECT` и выделенный `VENTRY_SENTRY_TOKEN` только для разрешённого проекта. |

Настраивайте только доступные движки. Для локальных мостов укажите пару URL и токен. Используйте разные токены, совпадающие с ключом соответствующего моста. Движки запускаются по инструкциям в их репозиториях. Для расположенных на выделенной QA VM мостов используйте локальный SSH port forward с проверенным ключом хоста или эквивалентный закрытый транспорт. Профиль Playwright с Chromium без sandbox и Maestro с ADB запускаются только на выделенных одноразовых QA VM с ограниченным сетевым доступом и тестовыми данными.

Для поэтапного включения задайте операторский список инструментов через `VENTRY_<ENGINE>_TOOLS`. Например, `VENTRY_ECC_TOOLS=memory_doctor,memory_read,memory_search` ограничивает ECC чтением и диагностикой. Используйте оригинальные имена без префикса движка. Неизвестные, дублированные и пустые значения отклоняются при запуске. Без переменной шлюз использует штатный allowlist движка.

## OAuth и запуск

В IdP настройте Authorization Code с PKCE S256 и ресурс, совпадающий с публичным HTTPS URL шлюза до `/mcp` включительно. Разрешите OAuth-подключение только владельцу и выдавайте JWT access tokens с `aud` этого ресурса, `scope` со значением `ventry:tools` и сроком до 15 минут. Для подключения используйте точный redirect URI, показанный ChatGPT. Управляйте отзывом у IdP. Уже выданный JWT может приниматься до окончания срока или смены настроенного владельца.

В окружении процесса задайте `VENTRY_MCP_RESOURCE`, `VENTRY_OAUTH_ISSUER`, `VENTRY_OAUTH_JWKS` и точный `VENTRY_OAUTH_SUBJECT`. По умолчанию принимается RS256. Для другого алгоритма установите `VENTRY_OAUTH_ALGORITHMS` в ES256 или EdDSA, если IdP использует его для access tokens. Предоставляйте секреты через защищённую конфигурацию сервиса. Реверс-прокси завершает HTTPS, сохраняет Host и MCP-заголовки, разрешает только `/mcp` и `/.well-known/oauth-protected-resource/mcp`, пропускает POST SSE без буферизации и поддерживает время ожидания до 150 секунд. Access logs не должны содержать заголовки авторизации или тела запросов.

Из корня ECC установите зависимости и запустите шлюз.

```sh
npm --prefix integrations/ventry/gateway ci --ignore-scripts
npm --prefix integrations/ventry/gateway start
```

Адрес процесса `127.0.0.1:18080`, порт можно задать через `VENTRY_MCP_PORT`. На входе поддерживаются MCP 2025 Streamable HTTP и MCP 2026-07-28. GET SSE отвечает 405, ответы на legacy POST могут быть SSE. JWT проверяется на каждом запросе. Заголовки авторизации и сессии входного запроса остаются на входе. Шлюз выполняет отдельный MCP handshake с каждым движком, отправляет только его собственный токен и отклоняет перенаправления. Размер запроса ограничен 64 КиБ, ответы движков ограничены 8 МиБ. Неудавшиеся действия не повторяются шлюзом автоматически.

Один процесс обслуживает одного владельца. Его чаты пользуются одной ECC-памятью, одним кэшем Repomix, одной QA-сессией браузера и одним тестовым эмулятором. Для другого владельца нужен отдельный процесс и отдельные данные, ключи и QA-раннеры. Sentry-токен принадлежит оператору и должен быть ограничен в самом Sentry. Скоуп шлюза разрешает весь опубликованный набор текущего процесса. Содержимое заметок, исходников, страниц и телеметрии остаётся входными данными для модели.

## Приёмка

Из корня ECC:

```sh
npm ci --omit=dev --ignore-scripts
npm --prefix integrations/ventry/gateway ci --ignore-scripts
npm --prefix integrations/ventry/gateway test
```

Тест создаёт временное хранилище и проверяет подпись, владельца, audience, issuer, срок, scope, Origin, Host, размер запроса, запрет неизвестных инструментов реальную запись с поиском ECC через оба поколения MCP, восстановление сессии после перезапуска ECC и вызов из тестового MCP-клиента через адаптер Sites.

Для подключения [по прямому HTTPS](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) нужен аккаунт с правом создавать custom MCP server. В Plugins выберите Add custom MCP server и OAuth, установите получившийся приватный плагин. В новой беседе вызовите `ecc_memory_doctor` через @-упоминание и сопоставьте результат с записью `MCP call ecc_memory_doctor ok` на шлюзе. Затем выполните проверки только с тестовыми данными через каждый подключённый движок. Для личного Plus используйте путь через приватный Sites-плагин.

## Приватный плагин на Sites

[ChatGPT Sites](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites) создаёт личный плагин при публикации приватного Site с MCP. Файл `sites-relay.mjs` служит Worker entrypoint и пересылает вызовы в действующий шлюз. Движки и схемы инструментов остаются на шлюзе. В Site-проекте включите capability `mcp` в `.openai/hosting.json` и положите entrypoint без сборки в `dist/server/index.js`. Site должен оставаться доступным только владельцу. Адаптер принимает идентичность только из заголовков, которые выставляет доверенный ingress Sites. Перед добавлением рабочих секретов проверьте на опубликованном Site, что внешние запросы и подставленные заголовки пользователя отклоняются.

В настройках Site задайте `VENTRY_SITE_OWNER_EMAIL` с точным подтверждённым адресом владельца, `VENTRY_SITE_GATEWAY_URL` с HTTPS endpoint шлюза и `VENTRY_SITE_TOKEN_ENDPOINT` с HTTPS endpoint выдачи токена. Сохраните `VENTRY_SITE_CLIENT_ID` и `VENTRY_SITE_CLIENT_SECRET` в настройках окружения Site. Выделенный OAuth-клиент Sites использует `client_credentials`, `client_secret_basic`, resource со значением URL шлюза и scope `ventry:tools`. IdP выдаёт этому клиенту короткий JWT c `sub` выделенной сервисной учётной записи. Для этого подключения настройте `VENTRY_OAUTH_SUBJECT` шлюза на тот же `sub`. Токены ChatGPT и идентификаторы пользователя Site шлюзу и движкам не передаются.

Перед расширением каталога сначала проверьте итоговый allowlist на шлюзе. Если опубликованный Site ограничивает свой каталог отдельно, перечислите там только уже проверенные имена инструментов с префиксом движка. Проверьте `tools/list` из установленного плагина и убедитесь, что исключённые инструменты недоступны.

После публикации и установки плагина из обычного ChatGPT вызовите `ecc_memory_doctor` из новой беседы. Реальный вызов подтверждают результат инструмента в чате и соответствующая запись шлюза. Затем проверьте доступность каждого разрешённого действия, в том числе подтверждение записи и управление тестовыми QA-устройствами. Локальная проверка адаптера использует тестовые заголовки Sites и тестовую выдачу JWT. Приёмка реального ingress Sites, IdP и ChatGPT проводится на опубликованном экземпляре.

## Операторский API (кандидат v1.0, только чтение)

По умолчанию маршрут отключён. После отдельной приёмки шлюза и конфигурации IdP оператор может включить `VENTRY_OPERATOR_ENABLED=1` и явно разрешить точный `GET /operator/status` в HTTPS reverse proxy. Без подтверждённого HTTPS/IdP маршрут не публиковать. Отдельный короткоживущий JWT должен иметь `aud`, совпадающий с настроенным ресурсом `/mcp`, того же владельца и issuer, и только scope `ventry:status`. Не выдавать его публичной панели или ChatGPT Sites; обычный scope `ventry:tools` не разрешает операторский маршрут, а status-only токен не разрешает MCP. Origin заголовки отклоняются, CORS не включается, ответы no-store. Маршрут не принимает параметры, не вызывает tools/call и не раскрывает URL, аргументы, схемы, токены, ошибки backend или содержимое памяти.

`GET /operator/status` возвращает версию контракта, generatedAt (время формирования отчёта), mode=catalog-discovery и пять фиксированных движков с состояниями available / partial / unavailable / not-configured, количеством разрешённых и обнаруженных инструментов. Используется тот же каталог, что у MCP (кэш до 30 секунд); дедлайн операторского ожидания — 12 секунд на движок, незавершённое discovery может окончиться позже под действующими ограничениями backend. Это проверка видимости каталога, **не** доказательство работоспособности всех инструментов, ADB, Sentry или памяти. Никаких автоматических повторов действий и повышения статусов интеграции.

Для приватного CLI настройте `VENTRY_MCP_RESOURCE` и безопасно передайте полученный у IdP короткоживущий токен через переменную окружения `VENTRY_OPERATOR_ACCESS_TOKEN` (не записывайте его в историю команд, Git или журналы). Запускайте из корня ECC:

```sh
npm --prefix integrations/ventry/gateway run operator:status
```

CLI отправляет токен только на настроенный HTTPS origin, запрещает redirects и выводит только проверенный диагностический JSON; при ошибке не выводит тело ответа или исходное исключение. Публичный GitHub Pages остаётся без токенов, сетевого доступа к gateway и реальных приватных данных. Операторские тесты используют синтетические JWT/движки; требуется отдельная приёмка реального IdP и ingress, проверка denied/allowed, рабочего каталога и безопасного отключения маршрута.

## Приватная локальная панель (v1.1 candidate)

Панель — отдельный локальный клиент существующего API, без дополнительных npm-зависимостей, публичного frontend и нового шлюза. Запускайте **на доверенном устройстве оператора** с Node.js 22+ и уже проверенным HTTPS gateway. Она не реализует выдачу OAuth токенов: требуется заранее полученный короткоживущий access JWT с `ventry:status`. Не используйте `ventry:tools` токен. Установите `VENTRY_MCP_RESOURCE`, `VENTRY_OPERATOR_ACCESS_TOKEN`, отдельный случайный URL-safe пароль `VENTRY_OPERATOR_PANEL_PASSWORD` (32–128 символов) и при необходимости `VENTRY_OPERATOR_PANEL_PORT` (18090 по умолчанию) в защищённом окружении процесса. Не сохраняйте токен или пароль в истории команд, Git, URL и логах.

```sh
npm --prefix integrations/ventry/gateway run operator:panel
```

Откройте показанный локальный адрес; браузер запросит логин `operator` и отдельный пароль. Кнопка «Проверить движки» вызывает только `GET /operator/status` на настроенном HTTPS ресурсе. Обновление выполняется вручную; запросы объединяются, успешный отчёт кэшируется до 10 секунд; после ошибки предыдущий отчёт не отображается. При истечении JWT остановите процесс и запустите его с новым токеном. Для выхода остановите процесс; браузер может кэшировать локальную Basic-auth запись, используйте отдельное приватное окно и уникальный пароль для запуска. Эта схема рассчитана на локальную single-user среду, не на multi-user remote admin.

Не открывайте порт панели наружу, не добавляйте её в reverse proxy, не запускайте на публичном хостинге. HTTP используется только через IPv4 loopback; Host, адреса сокета и межсайтовые запросы проверяются, upstream токен не попадает в браузер, нет JavaScript, cookies, localStorage или CORS. Не доверяйте устройству, на котором работают неизвестные приложения или расширения. Для удалённого браузерного доступа требуется отдельная проверенная TLS/session/OAuth архитектура. Публичный GitHub Pages остаётся без доступа к API.

Тесты проверяют реальный локальный HTTP сервер с синтетическим upstream: отказ до вызова шлюза, независимые credentials, фильтрацию ответа, CSP, кэш и ошибку upstream. Они не подтверждают рабочий production IdP или доступ к пяти действующим backend.

## Приёмка v1.2 и диагностика действующего контура

Если вызов из подключённого плагина возвращает обобщённый backend error, не меняйте токены/порты наугад. На доверенном VDS, в отдельном checkout проверенной ревизии, используйте существующую защищённую конфигурацию окружения шлюза (`VENTRY_ECC_URL`, `VENTRY_ECC_TOKEN`), не выводя её содержимое. После проверки авторизации ingress можно передать также настроенный HTTPS `VENTRY_MCP_RESOURCE` и краткоживущий status-only `VENTRY_OPERATOR_ACCESS_TOKEN`. Без них ingress будет NOT RUN.

```sh
npm --prefix integrations/ventry/gateway run operator:accept
```

Проверки разделены: конфигурация loopback, отказ без bridge-токена, разрешение /healthz, полный allowlist ECC, реальный read-only memory_doctor для project, отказ анонимному клиенту HTTPS, операторский отчёт и отказ status-only токену в /mcp. Вывод содержит только идентификаторы проверок, PASS/FAIL/NOT RUN, HTTP-коды и разрешённые счётчики каталогов. Exit 0 — все заявленные проверки выполнены и успешны; 1 — FAIL; 2 — NOT RUN. PASS каталогов касается только настроенных движков, не запуска QA или остальных инструментов. Doctor проверяет реальное хранилище, но не выводит диагностические записи, пути или содержимое. Запуск не устанавливает пакеты, не меняет конфигурацию и не перезапускает сервисы; открывает временную MCP-сессию и закрывает её. Не публикуйте отчёт с данными приватной инфраструктуры.

Разбор: отказ health без токена проверяет закрытость моста; отказ с токеном требует проверки совпадения ключей и слушателя; каталог/doctor локально PASS при ошибке плагина сужает поиск до шлюза, его окружения, ingress и Sites, но не доказывает конкретную причину. До реального PASS не включайте операторский ingress; прежний MCP должен остаться неизменным. Для отката нового маршрута уберите его из reverse proxy и отключите VENTRY_OPERATOR_ENABLED, верните предыдущий проверенный checkout без изменения vault. Не открывайте порт локальной панели наружу.

## Public HTTPS observation (candidate, off by default)

Set VENTRY_PUBLIC_READ_ENABLED=1 only after the parent tool-admission change and this candidate have passed gateway/security CI and host acceptance. The authenticated MCP tool public_read accepts exactly one target: site_health, site_revision, license_public_root, engineering_dashboard or engineering_snapshot. No arbitrary URL, headers, method, body, credentials, redirect, private API or raw content. GET with normal TLS verification, 10s deadline, at most two concurrent requests and 2 MiB response limit; only validated typed observations returned. The fixed public DNS names must resolve to the intended public services in the deployment environment; no additional egress access granted. The operator catalog continues to describe the existing five engines, not this utility. OAuth owner and ventry:tools scope still required. Disable by removing the opt-in flag and restarting. Do not change Sites relay credentials or broaden the admitted engine tools. After deploying exact accepted revision, refresh the private plugin catalog and prove an actual public_read call through ChatGPT. A mocked fetch test is not a network or plugin deployment test. See Ventry PR #106 for the independently verified GitHub-hosted public observations.
