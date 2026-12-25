#!/usr/bin/env node
// MCP server for IDEF0 Studio. Works over stdio with model files (*.idef0.json) in one workspace folder.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Studio } from './lib/ops.js';

export const VERSION = '1.0.0';

const USAGE = `IDEF0 Studio MCP server ${VERSION}

Использование:
  node mcp/server.js [--dir <рабочая папка>]

Параметры:
  --dir, -d <папка>   Папка с моделями .idef0.json (по умолчанию: переменная IDEF0_STUDIO_DIR или текущая папка).
  --help, -h          Показать эту справку.
  --version, -v       Показать версию.

Сервер общается с MCP-клиентом через stdin/stdout (JSON-RPC), поэтому запускается клиентом, а не вручную.
`;

const INSTRUCTIONS = `MCP-сервер для IDEF0 Studio (нотации IDEF0, DFD, IDEF3). Модели — обычные файлы .idef0.json в рабочей папке; пользователь открывает их в IDEF0-Studio.html кнопкой «Открыть».
Типичный цикл: create_model или open_model → get_model / get_diagram → decompose (если нужна дочерняя диаграмма) → add_box / add_arrow / update_box → validate_model.
Обозначения: диаграмма — id (d2) или номер узла (A-0, A0, A1); блок — id (b3) или номер/название блока на диаграмме (A1). После decompose блоки получают номера A1, A2, … на дочерней диаграмме.
Концы стрелок: объект { box: "b3", side: "R" } или { border: "L", link: "a4" } (link — стрелка родительской диаграммы), либо строкой "b3:R" / "border:L@a4".
IDEF0: стрелка выходит только из правой стороны блока (R) и входит в L (вход), T (управление) или B (механизм); из-за границы листа — с L/T/B, за границу — только через R. Стрелки с одинаковой подписью на одной стороне блока сливаются в одну точку (ветвление/слияние). Ветка: branch — id стрелки-источника, to — другой блок или сторона.
Цикл листа: { border: "L", link: "<id стрелки родителя>" } связывает стрелку с родительской диаграммой; без link стрелка на дочерней диаграмме считается несвязанной (замечание), local: true делает её локальной (тоннель).
После изменений вызывайте validate_model: замечания не блокируют сохранение, но показывают нарушения правил нотации (3–6 блоков, наличие выхода и управления и т. п.). Файл сохраняется автоматически после каждого изменения; модель активна до выбора другой.`;

const json = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = e => ({ isError: true, content: [{ type: 'text', text: (e && e.message) || String(e) }] });

/* ---------- shared argument schemas ---------- */
const fileArg = z.string().optional().describe('Файл модели .idef0.json относительно рабочей папки (расширение .json можно опустить). По умолчанию — активная модель или единственная модель в папке.');
const diagramArg = z.string().optional().describe('Диаграмма: id (d2) или номер узла (A-0, A0, A1, A1.2).');
const boxArg = z.string().describe('Блок: id (b3) или номер/название блока на диаграмме (A1, «Принять заказ»).');
const arrowArg = z.string().describe('Стрелка: id (a5) или её подпись, если она однозначна.');
const sideEnum = z.enum(['L', 'T', 'R', 'B']);
const endSchema = z.union([
  z.string().describe('Компактная запись: "b3:R" (блок b3, сторона R), "b3" (сторона по умолчанию: R для from, L для to), "border:L" (край листа), "border:L@a4" (край листа со ссылкой на стрелку a4 родительской диаграммы).'),
  z.object({
    box: z.string().optional().describe('id или номер блока.'),
    side: sideEnum.optional().describe('Сторона блока: L — вход, T — управление, R — выход, B — механизм.'),
    border: sideEnum.optional().describe('Сторона края листа (вместо box): L, T, R или B.'),
    link: z.string().optional().describe('Только для border: id или подпись стрелки родительской диаграммы, с которой связана эта стрелка.'),
    local: z.boolean().optional().describe('Только для border без link: true — локальная стрелка (туннель в скобках), иначе [ ].'),
    at: z.number().min(0).max(1).optional().describe('Доля вдоль стороны 0..1, чтобы закрепить точку.'),
  }),
]);

export function createStudioServer({ dir } = {}) {
  const studio = new Studio({ dir });
  const server = new McpServer(
    { name: 'idef0-studio', version: VERSION },
    { instructions: INSTRUCTIONS },
  );
  const tool = (name, config, fn) => server.registerTool(name, config, async args => {
    try { return json(await fn(args || {})); }
    catch (e) { return fail(e); }
  });

  /* ---------- files and model metadata ---------- */

  tool('list_models', {
    title: 'Список моделей',
    description: 'Показывает файлы моделей .idef0.json в рабочей папке (имя, автор, число диаграмм/блоков/стрелок/замечаний) и какая модель активна.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => studio.listModels());

  tool('create_model', {
    title: 'Создать модель',
    description: 'Создаёт новую пустую IDEF0-модель: контекстная диаграмма A-0 с одним блоком A0. Файл сохраняется в рабочую папку и становится активным. Дальше обычно вызывают decompose для блока A0.',
    inputSchema: {
      name: z.string().describe('Название модели.'),
      file: z.string().optional().describe('Имя файла модели (по умолчанию — из названия модели, например «Выполнить заказ.idef0.json»).'),
      author: z.string().optional().describe('Автор модели.'),
      context_name: z.string().optional().describe('Название контекстного блока A0 (по умолчанию «Новая функция»).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, args => studio.createModel(args));

  tool('open_model', {
    title: 'Открыть модель',
    description: 'Делает модель из файла активной и возвращает её сводку: диаграммы, функции, счётчики. Используйте перед работой с существующей моделью.',
    inputSchema: { file: z.string().describe('Файл модели .idef0.json относительно рабочей папки.') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, args => studio.openModel(args));

  tool('import_erwin_xml', {
    title: 'Импортировать XML из ERwin',
    description: 'Импортирует модель ERwin Process Modeler / BPwin, сохранённую как XML, в модель IDEF0 Studio и сохраняет её новым файлом .idef0.json. Файлы .bp1 этот сервер не читает (их открывает сама Студия).',
    inputSchema: {
      source: z.string().optional().describe('Файл ERwin XML в рабочей папке (относительный путь).'),
      xml: z.string().optional().describe('Текст ERwin XML строкой (вместо source).'),
      file: z.string().optional().describe('Имя сохраняемой модели .idef0.json (по умолчанию — из названия модели).'),
      name: z.string().optional().describe('Новое название модели.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, args => studio.importErwinXml(args));

  tool('get_model', {
    title: 'Сводка модели',
    description: 'Возвращает метаданные модели, настройки нумерации и список всех диаграмм по порядку: id, номер узла, название, нотацию, родителя, функции с их id/номерами и дочерними диаграммами, число замечаний.',
    inputSchema: { file: fileArg },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, args => studio.getModel(args));

  tool('update_model', {
    title: 'Изменить модель',
    description: 'Меняет название модели, автора, статус (working, draft, recommended, publication) или настройки нумерации (prefix, actPrefix, persistent, actConv: single|diagram|none, diaPrefix, diaDots, storePrefix, extPrefix).',
    inputSchema: {
      file: fileArg,
      name: z.string().optional().describe('Новое название модели.'),
      author: z.string().optional().describe('Автор.'),
      status: z.enum(['working', 'draft', 'recommended', 'publication']).optional().describe('Статус модели.'),
      numbering: z.object({
        prefix: z.string().optional().describe('Префикс номеров, по умолчанию «A».'),
        actPrefix: z.boolean().optional().describe('Показывать префикс в номерах блоков.'),
        persistent: z.boolean().optional().describe('Постоянные номера блоков (не переиспользовать освободившиеся).'),
        actConv: z.enum(['single', 'diagram', 'none']).optional().describe('Нумерация в блоках: 1,2,3 / в формате номера диаграммы / без номеров.'),
        diaPrefix: z.boolean().optional().describe('Префикс в номерах диаграмм (A-0, A0, A1).'),
        diaDots: z.boolean().optional().describe('Точки в номерах узлов (A2.1 вместо A21).'),
        storePrefix: z.boolean().optional().describe('Префикс D у хранилищ.'),
        extPrefix: z.boolean().optional().describe('Префикс E у внешних сущностей.'),
      }).optional().describe('Частичное обновление настроек нумерации.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, args => studio.updateModel(args));

  /* ---------- diagrams ---------- */

  tool('get_diagram', {
    title: 'Диаграмма целиком',
    description: 'Возвращает диаграмму: нотацию, родителя, все блоки (id, номер, название, координаты, kind, ref, jtype и т. п.), все стрелки с концами (from/to) и замечания по этой диаграмме. diagram не указан — контекстная диаграмма A-0.',
    inputSchema: { file: fileArg, diagram: diagramArg },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, args => studio.getDiagram(args));

  tool('validate_model', {
    title: 'Проверить модель',
    description: 'Проверяет модель по правилам IDEF0 / DFD / IDEF3, как сама Студия: 3–6 блоков на диаграмме, выход и управление у блока, неподписанные стрелки, несвязанные стрелки родителя и тоннели, правила перекрёстков и потоков DFD, конфликты номеров. Возвращает список замечаний с целями (target).',
    inputSchema: { file: fileArg, diagram: diagramArg },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, args => studio.validate(args));

  /* ---------- boxes ---------- */

  tool('add_box', {
    title: 'Добавить блок',
    description: 'Добавляет объект на диаграмму. kind: func (блок IDEF0 / процесс DFD / работа IDEF3, по умолчанию), store (хранилище DFD), external (внешняя сущность DFD), junction (перекрёсток IDEF3, jtype: and|or|xor, sync), referent (ссылка IDEF3). Допустимые kind зависят от нотации диаграммы. Если x и y не заданы, блок ставится в свободное место само. Для IDEF0 в позиционных аргументах name обязателен.',
    inputSchema: {
      file: fileArg,
      diagram: diagramArg,
      kind: z.enum(['func', 'store', 'external', 'junction', 'referent']).optional().describe('Вид объекта, по умолчанию func.'),
      name: z.string().optional().describe('Название блока (для перекрёстка можно не указывать).'),
      x: z.number().optional().describe('Координата X левого верхнего угла на листе 1000×680 (вместе с y; иначе авто).'),
      y: z.number().optional().describe('Координата Y левого верхнего угла (вместе с x; иначе авто).'),
      w: z.number().optional().describe('Ширина (по умолчанию по виду объекта).'),
      h: z.number().optional().describe('Высота (по умолчанию по виду объекта).'),
      note: z.string().optional().describe('Примечание к блоку.'),
      ref: z.number().int().optional().describe('Номер объекта для хранилища/внешней сущности/перекрёстка/ссылки/работы IDEF3 (по умолчанию следующий свободный).'),
      jtype: z.enum(['and', 'or', 'xor']).optional().describe('Тип перекрёстка IDEF3 (только для junction).'),
      sync: z.boolean().optional().describe('Синхронный перекрёсток IDEF3 (только для junction, не для xor).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, args => studio.addBox(args));

  tool('update_box', {
    title: 'Изменить блок',
    description: 'Меняет название, примечание, положение/размер (x, y, w, h; блок остаётся в пределах листа 1000×680), номер ref (для хранилищ, внешних сущностей, перекрёстков, ссылок, работ IDEF3) или параметры перекрёстка (jtype, sync).',
    inputSchema: {
      file: fileArg,
      box: boxArg,
      diagram: z.string().optional().describe('Диаграмма, на которой искать блок по номеру/названию (необязательно).'),
      name: z.string().optional().describe('Новое название.'),
      note: z.string().optional().describe('Новое примечание.'),
      x: z.number().optional().describe('Новая координата X (выравнивается по шагу 5).'),
      y: z.number().optional().describe('Новая координата Y (выравнивается по шагу 5).'),
      w: z.number().optional().describe('Новая ширина.'),
      h: z.number().optional().describe('Новая высота.'),
      ref: z.number().int().optional().describe('Новый номер объекта (ref).'),
      jtype: z.enum(['and', 'or', 'xor']).optional().describe('Тип перекрёстка (только для junction).'),
      sync: z.boolean().optional().describe('Синхронность перекрёстка (только для junction).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, args => studio.updateBox(args));

  tool('delete_box', {
    title: 'Удалить блок',
    description: 'Удаляет блок и все стрелки, которые его касаются. Если у блока есть декомпозиция, без cascade: true вызов вернёт ошибку; с cascade: true удаляется и всё поддерево диаграмм. Контекстный блок A0 удалить нельзя. Номера функций на диаграмме пересчитываются (если нумерация не постоянная).',
    inputSchema: {
      file: fileArg,
      box: boxArg,
      cascade: z.boolean().optional().describe('true — удалить блок вместе с его диаграммами и всем, что ниже.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, args => studio.deleteBox(args));

  tool('decompose', {
    title: 'Декомпозировать блок',
    description: 'Создаёт дочернюю диаграмму для функции/процесса/работы и (по умолчанию) 3 блока на ней. names — свои названия блоков (тогда blocks не нужен); blocks: 0 — пустая диаграмма. Правила нотаций: блок IDEF0 раскладывается в idef0 (по умолчанию), dfd или idef3; блок DFD/IDEF3 — только в свою нотацию. Возвращает id и номер новой диаграммы, блоки и parentArrows — стрелки родителя, которые ждут подключения у краёв (code, arrow).',
    inputSchema: {
      file: fileArg,
      box: boxArg,
      method: z.enum(['idef0', 'dfd', 'idef3']).optional().describe('Нотация дочерней диаграммы (по умолчанию — нотация родительской диаграммы).'),
      names: z.array(z.string()).optional().describe('Названия блоков новой диаграммы по порядку.'),
      blocks: z.number().int().min(0).max(12).optional().describe('Сколько блоков создать (по умолчанию 3), если names не заданы.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, args => studio.decompose(args));

  /* ---------- arrows ---------- */

  tool('add_arrow', {
    title: 'Добавить стрелку',
    description: 'Добавляет стрелку (IDEF0 — дуга, DFD — поток, IDEF3 — связь). from и to — концы: { box, side } или { border, link?, local? } (можно строкой "b3:R", "border:L@a4"). side: L — вход, T — управление, R — выход, B — механизм. В IDEF0 from-блок только со стороны R, to-блок — в L/T/B; край листа: from с L/T/B (без R), to только R. link связывает конец со стрелкой родительской диаграммы (id или подпись). branch — id стрелки-источника для ветвления: from можно не указывать (наследуется), label наследуется, если не задан. diagram можно не указывать, если она определяется по блокам. style: IDEF0 — normal; DFD — normal, bidir; IDEF3 — normal (предшествование), relational, objflow, referent, bidir.',
    inputSchema: {
      file: fileArg,
      diagram: diagramArg,
      label: z.string().optional().describe('Подпись стрелки (для IDEF0 и DFD обязательна по правилам нотации; для IDEF3 может быть пустой).'),
      from: endSchema.optional().describe('Начало стрелки. Можно не указывать для ветки (branch).'),
      to: endSchema.describe('Конец стрелки.'),
      style: z.enum(['normal', 'bidir', 'relational', 'objflow', 'referent']).optional().describe('Стиль стрелки, допустимый для нотации диаграммы.'),
      branch: z.string().optional().describe('id (или подпись) стрелки на этой же диаграмме, веткой которой является новая стрелка.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, args => studio.addArrow(args));

  tool('update_arrow', {
    title: 'Изменить стрелку',
    description: 'Меняет подпись стрелки (label), стиль (style, допустимый для нотации), признак скрытой подписи (hide_label) или ветку (branch: id стрелки-источника либо null, чтобы убрать).',
    inputSchema: {
      file: fileArg,
      arrow: arrowArg,
      diagram: z.string().optional().describe('Диаграмма, на которой искать стрелку по подписи (необязательно).'),
      label: z.string().optional().describe('Новая подпись (можно пустую строку).'),
      style: z.enum(['normal', 'bidir', 'relational', 'objflow', 'referent']).optional().describe('Новый стиль.'),
      branch: z.string().nullable().optional().describe('id стрелки-источника ветки или null, чтобы убрать привязку.'),
      hide_label: z.boolean().optional().describe('Скрыть подпись на диаграмме.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, args => studio.updateArrow(args));

  tool('delete_arrow', {
    title: 'Удалить стрелку',
    description: 'Удаляет стрелку по id (или однозначной подписи). В ответе перечисляет стрелки на дочерних диаграммах, которые были связаны с ней через link и теперь остались без связи.',
    inputSchema: {
      file: fileArg,
      arrow: arrowArg,
      diagram: z.string().optional().describe('Диаграмма, на которой искать стрелку по подписи (необязательно).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, args => studio.deleteArrow(args));

  return server;
}

/* ---------- CLI entry point ---------- */
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const argv = process.argv.slice(2);
  let dir = process.env.IDEF0_STUDIO_DIR || process.cwd();
  let exit = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' || a === '-d') {
      if (!argv[i + 1]) { console.error('Не указана папка после --dir.'); process.exitCode = 2; exit = true; break; }
      dir = argv[++i];
    } else if (a.startsWith('--dir=')) dir = a.slice('--dir='.length);
    else if (a === '--help' || a === '-h') { console.log(USAGE); exit = true; break; }
    else if (a === '--version' || a === '-v') { console.log(VERSION); exit = true; break; }
    else { console.error(`Неизвестный аргумент: ${a}\n\n${USAGE}`); process.exitCode = 2; exit = true; break; }
  }
  if (!exit) {
    try {
      const server = createStudioServer({ dir: path.resolve(dir) });
      const transport = new StdioServerTransport();
      await server.connect(transport);
    } catch (e) {
      console.error('Не удалось запустить MCP-сервер IDEF0 Studio: ' + ((e && e.stack) || e));
      process.exitCode = 1;
    }
  }
}
