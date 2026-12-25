import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(here, '..', 'server.js');

const TOOLS = [
  'list_models', 'create_model', 'open_model', 'import_erwin_xml',
  'get_model', 'update_model', 'get_diagram', 'validate_model',
  'add_box', 'update_box', 'delete_box', 'decompose',
  'add_arrow', 'update_arrow', 'delete_arrow',
];

async function withClient(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idef0-mcp-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath, '--dir', dir],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'idef0-mcp-test', version: '1.0.0' });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  await client.connect(transport);
  try {
    return await fn({ client, dir, stderr: () => stderr });
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function call(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  if (res.isError) return { error: text, raw: res };
  return { data: JSON.parse(text), raw: res };
}

test('server lists all tools with descriptions and valid annotations', () => withClient(async ({ client }) => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), [...TOOLS].sort());
  for (const t of tools) {
    assert.ok(t.description && t.description.length > 20, `нет описания у ${t.name}`);
    assert.ok(t.inputSchema && t.inputSchema.type === 'object', `нет схемы у ${t.name}`);
  }
  const addArrow = tools.find(t => t.name === 'add_arrow');
  assert.ok(addArrow.inputSchema.required.includes('to'));
  assert.ok(addArrow.inputSchema.properties.from);
  assert.ok(addArrow.inputSchema.properties.branch);
}));

test('server: full model cycle through MCP calls', () => withClient(async ({ client, dir }) => {
  let r = await call(client, 'list_models');
  assert.equal(r.data.models.length, 0);
  assert.equal(r.data.active, null);

  // no model yet: friendly error in Russian, flagged as isError
  r = await call(client, 'get_model');
  assert.ok(r.error.includes('нет файлов .idef0.json'));

  r = await call(client, 'create_model', { name: 'Заказы', author: 'Тест', context_name: 'Выполнить заказ' });
  assert.equal(r.data.file, 'Заказы.idef0.json');
  assert.equal(r.data.contextBox.number, 'A0');
  assert.ok(fs.existsSync(path.join(dir, 'Заказы.idef0.json')));

  // invalid arguments are rejected by the SDK before reaching the handler
  const bad = await client.callTool({ name: 'create_model', arguments: {} });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /name|Invalid|invalid/i);

  r = await call(client, 'add_arrow', { label: 'Заказ клиента', from: 'border:L', to: 'A0:L' });
  assert.equal(r.data.arrow.from.type, 'border');
  assert.equal(r.data.arrow.to.boxNumber, 'A0');
  const aIn = r.data.arrow.id;
  r = await call(client, 'add_arrow', { label: 'Правила', from: { border: 'T' }, to: { box: 'A0', side: 'T' } });
  const aCtl = r.data.arrow.id;
  r = await call(client, 'add_arrow', { label: 'Результат', from: 'A0:R', to: 'border:R' });
  r = await call(client, 'add_arrow', { label: 'Персонал', from: 'border:B', to: 'A0:B' });
  r = await call(client, 'validate_model');
  assert.equal(r.data.ok, true, JSON.stringify(r.data.issues));

  // IDEF0 rule violation comes back as a readable error
  r = await call(client, 'add_arrow', { label: 'Плохая', from: 'A0:L', to: 'border:R' });
  assert.ok(r.error.includes('только из правой стороны'));

  r = await call(client, 'decompose', { box: 'A0', names: ['Принять', 'Изготовить', 'Отгрузить'] });
  assert.equal(r.data.diagram.node, 'A0');
  assert.deepEqual(r.data.boxes.map(b => b.number), ['A1', 'A2', 'A3']);
  const [b1, b2, b3] = r.data.boxes.map(b => b.id);

  r = await call(client, 'add_box', { diagram: 'A0', name: 'Доп. функция' });
  assert.equal(r.data.box.number, 'A4');
  const extra = r.data.box.id;
  r = await call(client, 'delete_box', { box: extra });
  assert.equal(r.data.removedCounts.boxes, 1);
  r = await call(client, 'get_diagram', { diagram: 'A0' });
  assert.deepEqual(r.data.boxes.map(b => b.number), ['A1', 'A2', 'A3']);

  // connected child diagram
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Заказ клиента', from: `border:L@${aIn}`, to: `${b1}:L` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Правила', from: `border:T@${aCtl}`, to: `${b1}:T` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'В работу', from: `${b1}:R`, to: `${b2}:L` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Правила', from: `${b1}:R`, to: `${b2}:T` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Готово', from: `${b2}:R`, to: `${b3}:L` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Правила', from: { border: 'T', link: 'Правила' }, to: `${b3}:T` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Результат', from: `${b3}:R`, to: 'border:R@Результат' });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Персонал', from: 'border:B@Персонал', to: `${b2}:B` });
  await call(client, 'add_arrow', { diagram: 'A0', label: 'Персонал', from: 'border:B@Персонал', to: `${b3}:B` });
  r = await call(client, 'validate_model');
  assert.equal(r.data.ok, true, JSON.stringify(r.data.issues));

  r = await call(client, 'update_box', { box: b1, name: 'Принять заказ' });
  assert.equal(r.data.box.name, 'Принять заказ');
  r = await call(client, 'get_diagram', { diagram: 'A0' });
  assert.equal(r.data.boxes[0].name, 'Принять заказ');

  // update_arrow / branch
  r = await call(client, 'get_diagram', { diagram: 'A0' });
  const flow = r.data.arrows.find(a => a.label === 'В работу');
  r = await call(client, 'add_arrow', { diagram: 'A0', branch: flow.id, to: `${b3}:T` });
  assert.equal(r.data.arrow.label, 'В работу');
  const branchId = r.data.arrow.id;
  r = await call(client, 'update_arrow', { arrow: branchId, label: 'Уведомление' });
  assert.equal(r.data.arrow.label, 'Уведомление');
  r = await call(client, 'delete_arrow', { arrow: branchId });
  assert.equal(r.data.deleted.id, branchId);

  r = await call(client, 'update_model', { status: 'draft', name: 'Заказы v2' });
  assert.equal(r.data.status, 'draft');

  r = await call(client, 'get_model');
  assert.equal(r.data.name, 'Заказы v2');
  assert.equal(r.data.diagrams.length, 2);

  r = await call(client, 'list_models');
  assert.equal(r.data.active, 'Заказы.idef0.json');
  assert.equal(r.data.models[0].diagrams, 2);
  assert.equal(r.data.models[0].issues, 0);

  // deleting a decomposed box requires cascade
  r = await call(client, 'decompose', { box: b1, blocks: 0 });
  assert.equal(r.data.created, true);
  r = await call(client, 'delete_box', { box: b1 });
  assert.ok(r.error.includes('cascade'));
  r = await call(client, 'delete_box', { box: b1, cascade: true });
  assert.equal(r.data.removedCounts.diagrams, 1);
  assert.equal(r.data.removedCounts.boxes, 1);
}));

test('server: second model, active switching, cascade delete and bad files', () => withClient(async ({ client, dir }) => {
  await call(client, 'create_model', { name: 'Первая', file: 'one' });
  await call(client, 'create_model', { name: 'Вторая', file: 'two' });

  // with several models and no explicit file the active one is used
  let r = await call(client, 'get_model');
  assert.equal(r.data.name, 'Вторая');
  r = await call(client, 'get_model', { file: 'one' });
  assert.equal(r.data.name, 'Первая');

  r = await call(client, 'open_model', { file: 'two' });
  assert.equal(r.data.active, true);
  r = await call(client, 'get_model');
  assert.equal(r.data.name, 'Вторая');

  // a fresh server (no active model) with several files must ask for file
  const t2 = new StdioClientTransport({ command: process.execPath, args: [serverPath, '--dir', dir], stderr: 'pipe' });
  const c2 = new Client({ name: 'idef0-mcp-test', version: '1.0.0' });
  await c2.connect(t2);
  try {
    const res = await c2.callTool({ name: 'get_model', arguments: {} });
    assert.equal(res.isError, true);
    assert.ok(res.content[0].text.includes('несколько моделей'));
  } finally {
    await c2.close().catch(() => {});
    await t2.close().catch(() => {});
  }

  // cascade delete removes the child diagram
  await call(client, 'open_model', { file: 'one' });
  r = await call(client, 'decompose', { box: 'A0', blocks: 2 });
  const diagId = r.data.diagram.id;
  r = await call(client, 'delete_box', { box: 'A0', cascade: true });
  assert.ok(r.error.includes('нельзя'));
  r = await call(client, 'decompose', { box: 'A1', blocks: 2 });
  assert.equal(r.data.diagram.node, 'A1');
  r = await call(client, 'delete_box', { box: 'A1' });
  assert.ok(r.error.includes('cascade'));
  r = await call(client, 'delete_box', { box: 'A1', cascade: true });
  assert.equal(r.data.removedCounts.boxes, 3);
  assert.equal(r.data.removedCounts.diagrams, 1);
  r = await call(client, 'get_model');
  assert.equal(r.data.diagrams.length, 2);
  assert.deepEqual(r.data.diagrams.map(d => d.node), ['A-0', 'A0']);
  r = await call(client, 'get_diagram', { diagram: 'A0' });
  assert.deepEqual(r.data.boxes.map(b => b.number), ['A1']);

  // a broken file is reported, not crashed on
  fs.writeFileSync(path.join(dir, 'broken.idef0.json'), '{ not json', 'utf8');
  r = await call(client, 'get_model', { file: 'broken' });
  assert.ok(r.error.length > 0);
  r = await call(client, 'list_models');
  assert.ok(r.data.models.some(m => m.file === 'broken.idef0.json' && m.error));
  assert.ok(r.data.models.some(m => m.file === 'two.idef0.json' && !m.error));

  // path traversal outside the workspace is refused
  r = await call(client, 'get_model', { file: '../outside' });
  assert.ok(r.error.includes('вне рабочей папки'));
  assert.ok(fs.existsSync(path.join(dir, 'one.idef0.json')));
  assert.equal(diagId.length > 0, true);
}));
