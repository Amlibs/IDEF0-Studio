# IDEF0 Studio

Офлайн-редактор диаграмм IDEF0, DFD и IDEF3 в одном HTML-файле. Модели хранятся в файлах `.idef0.json`:
их можно открыть в Студии кнопкой «Открыть» и сохранить обратно.

## Что в репозитории

| Файл | Назначение |
|---|---|
| `IDEF0-Studio.html` | Собранное приложение Студии (открывается в браузере без сервера) |
| `src/studio.html` | Исходник страницы Студии |
| `src/erwin-import.js` | Импортёр XML из ERwin Process Modeler / BPwin в формат `.idef0.json` |
| `build.js` | Сборка `IDEF0-Studio.html`: встраивает импортёр и конвертер `.bp1` из соседнего репозитория `../bp1-to-xml` |
| `mcp/` | MCP-сервер для работы с моделями `.idef0.json` из ИИ-агентов (Claude Desktop, Cursor, VS Code, OpenCode и др.) |

## MCP-сервер

Подробности, список инструментов, правила и примеры подключения — в [`mcp/README.md`](mcp/README.md).

Коротко:

```sh
npm install
node mcp/server.js --dir "D:\Models"    # рабочая папка с моделями .idef0.json
npm test                                 # 22 теста
```

Пример конфигурации для OpenCode (`opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "idef0-studio": {
        "type": "local",
        "command": ["node", "D:\\mcpidef\\mcp\\server.js", "--dir", "D:\\Models"]
      }
    }
  }
}
```

Сервер поддерживает 15 инструментов: `list_models`, `create_model`, `open_model`, `import_erwin_xml`,
`get_model`, `update_model`, `get_diagram`, `validate_model`, `add_box`, `update_box`, `delete_box`,
`decompose`, `add_arrow`, `update_arrow`, `delete_arrow`. Он повторяет правила и нумерацию Студии (ICOM,
декомпозиция, стили и ветки стрелок, проверка IDEF0/DFD/IDEF3), а изменения сразу сохраняет в файлы
`.idef0.json`.

Требуется Node.js 18+ (проверено на Node 22).

## Сборка Студии

`node build.js` пересобирает `IDEF0-Studio.html` из `src/studio.html`. Для сборки нужен соседний репозиторий
`../bp1-to-xml` (конвертер файлов `.bp1`); без него `build.js` не запустится. MCP-серверу сборка не нужна:
он работает с `src/erwin-import.js` напрямую и не требует `../bp1-to-xml` (файлы `.bp1` через него не
импортируются — их по-прежнему открывает сама Студия).
