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

Тест создаёт временное хранилище и проверяет подпись, владельца, audience, issuer, срок, scope, Origin, Host, размер запроса, запрет неизвестных инструментов и реальную запись с поиском ECC через оба поколения MCP.

Для подключения [по прямому HTTPS](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) нужен аккаунт с правом создавать custom MCP server. В Plugins выберите Add custom MCP server и OAuth, установите получившийся приватный плагин. В новой беседе вызовите `ecc_memory_doctor` через @-упоминание и сопоставьте результат с записью `MCP call ecc_memory_doctor ok` на шлюзе. Затем выполните проверки только с тестовыми данными через каждый подключённый движок. Для личного Plus [Sites поддерживает размещённые приватные плагины](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt), но интеграция Sites со шлюзом требует отдельной проверенной связи с хостом и проверки доступности действий в обычном ChatGPT.
