# ECC — карта репозитория

Инженерный набор агентов и навыков с интеграцией Ventry. Карта охватывает основные точки входа ветки `main`.

## Где искать по задаче

| Задача | С чего начать |
|---|---|
| Команды, агенты и навыки | [COMMAND-AGENT-MAP.md](docs/COMMAND-AGENT-MAP.md) → [commands/](commands) → [agents/](agents) → [skills/](skills) |
| Память Ventry | [README.md](integrations/ventry/README.md) → [memory-http.mjs](integrations/ventry/memory-http.mjs) → [memory-http.test.mjs](integrations/ventry/memory-http.test.mjs) |
| MCP-шлюз и операторская проверка | [README.md](integrations/ventry/gateway/README.md) → [server.mjs](integrations/ventry/gateway/server.mjs) → [gateway.test.mjs](integrations/ventry/gateway/gateway.test.mjs) |

## Дерево ключевых файлов

- [.github/workflows/](.github/workflows)
- [agents/](agents)
- [CLAUDE.md](CLAUDE.md)
- [commands/](commands)
- [docs/COMMAND-AGENT-MAP.md](docs/COMMAND-AGENT-MAP.md)
- [integrations/ventry/](integrations/ventry)
  - [gateway/](integrations/ventry/gateway)
    - [gateway.test.mjs](integrations/ventry/gateway/gateway.test.mjs)
    - [README.md](integrations/ventry/gateway/README.md)
    - [server.mjs](integrations/ventry/gateway/server.mjs)
  - [memory-http.mjs](integrations/ventry/memory-http.mjs)
  - [memory-http.test.mjs](integrations/ventry/memory-http.test.mjs)
  - [README.md](integrations/ventry/README.md)
- [README.md](README.md)
- [skills/](skills)

## Как продолжить работу

Чтобы посмотреть остальные отслеживаемые файлы выбранной части проекта, выполните из корня:

```sh
git ls-files -- docs
```

Структура сверена с коммитом `56affcfb287f`. Чтобы найти добавленные, перенесённые и удалённые файлы после этой ревизии:

```sh
git diff --name-status --diff-filter=ADR -M 56affcfb287f HEAD
```

При переносе указанного файла или появлении нового основного модуля обновите его маршрут в карте вместе с изменением.
