import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../lib/model.js';

const EB = (box, side) => ({ k: 'box', box, side });
const EX = (side, link = null) => ({ k: 'border', side, link });

// Context diagram A-0 with a full set of ICOM arrows and a decomposition of A0.
function buildChild() {
  const m = M.newModel('Заказ', 'Выполнить заказ клиента');
  const A0 = M.funcsOf(m, m.root)[0].id;
  const aIn = M.addArrow(m, m.root, 'Заказ клиента', EX('L'), EB(A0, 'L'));
  const aCtl = M.addArrow(m, m.root, 'Правила', EX('T'), EB(A0, 'T'));
  const aOut = M.addArrow(m, m.root, 'Продукция', EB(A0, 'R'), EX('R'));
  const aMech = M.addArrow(m, m.root, 'Персонал', EX('B'), EB(A0, 'B'));
  const d = M.addDiagram(m, A0, 'idef0');
  return { m, A0, aIn, aCtl, aOut, aMech, d };
}

test('newModel: structure, numbering and issues of an empty model', () => {
  const m = M.newModel('Заказ', 'Выполнить заказ');
  assert.equal(M.isModel(m), true);
  assert.equal(M.diagramNode(m, m.root), 'A-0');
  assert.equal(M.diagramTitle(m, m.root), 'Выполнить заказ');
  const [b] = M.funcsOf(m, m.root);
  assert.equal(M.boxNumber(m, b.id), 'A0');
  assert.equal(M.boxLabel(m, b), '0');
  assert.deepEqual(M.validateModel(m).map(i => i.message), ['У блока A0 нет выхода.', 'У блока A0 нет управления.']);
});

test('context diagram with ICOM arrows is clean', () => {
  const { m, aIn, aCtl, aOut, aMech } = buildChild();
  assert.ok(aIn && aCtl && aOut && aMech);
  assert.deepEqual(M.validateDiagram(m, m.root), []);
});

test('normalize fills defaults, keeps unknown fields and bumps seq', () => {
  const m = M.newModel('Заказ');
  const A0 = M.funcsOf(m, m.root)[0].id;
  m.boxes[A0].note = 'Заметка';
  m.extra = { keep: true };
  delete m.numbering; delete m.abc; delete m.seq;
  m.boxes[A0].costs = undefined; m.boxes[A0].freq = undefined;
  const n = M.normalize(m);
  assert.equal(n.numbering.actConv, 'diagram');       // legacy numbering for old files
  assert.equal(n.abc.show, false);                    // old files keep their look
  assert.equal(n.boxes[A0].freq, 1);
  assert.deepEqual(n.extra, { keep: true });
  assert.ok(n.seq > 2);
  assert.equal(M.isModel({ hello: 1 }), false);
});

test('decomposition numbering: A0 diagram with blocks A1..A3 and labels 1..3', () => {
  const { m, d } = buildChild();
  assert.equal(M.diagramNode(m, d), 'A0');
  assert.equal(M.diagramPath(m, d).length, 0);
  const b1 = M.addBox(m, d, 'Принять заказ', 80, 100);
  const b2 = M.addBox(m, d, 'Изготовить', 400, 280);
  const b3 = M.addBox(m, d, 'Отгрузить', 740, 460);
  assert.deepEqual([b1, b2, b3].map(id => M.boxNumber(m, id)), ['A1', 'A2', 'A3']);
  assert.deepEqual([b1, b2, b3].map(id => M.boxLabel(m, m.boxes[id])), ['1', '2', '3']);
  assert.deepEqual([b1, b2, b3].map(id => M.boxPath(m, id)), [[1], [2], [3]]);
  // nodes with dots, prefix off
  m.numbering.diaDots = true;
  assert.equal(M.boxNumber(m, b2), 'A2');
  m.numbering.prefix = 'B';
  assert.equal(M.boxNumber(m, b2), 'B2');
  m.numbering.diaPrefix = false;
  assert.equal(M.boxNumber(m, b2), '2');
  assert.equal(M.diagramNode(m, d), '0');
  assert.equal(M.boxNumber(m, M.funcsOf(m, m.root)[0].id), '0');
});

test('unlinked parent arrows become stubs; linking them removes the remarks', () => {
  const { m, aIn, aCtl, aOut, aMech, d } = buildChild();
  const b1 = M.addBox(m, d, 'Принять заказ', 80, 100);
  const b2 = M.addBox(m, d, 'Изготовить', 400, 280);
  const b3 = M.addBox(m, d, 'Отгрузить', 740, 460);

  let msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.includes('Стрелка I1 «Заказ клиента» с родительской диаграммы не подключена.'));
  assert.ok(msgs.includes('Стрелка C1 «Правила» с родительской диаграммы не подключена.'));
  assert.ok(msgs.includes('Стрелка O1 «Продукция» с родительской диаграммы не подключена.'));
  assert.ok(msgs.includes('Стрелка M1 «Персонал» с родительской диаграммы не подключена.'));
  assert.equal(msgs.filter(x => /нет выхода/.test(x)).length, 3);
  assert.equal(msgs.filter(x => /нет управления/.test(x)).length, 3);

  // links from the parent diagram
  M.addArrow(m, d, 'Заказ клиента', EX('L', aIn), EB(b1, 'L'));
  M.addArrow(m, d, 'Правила', EX('T', aCtl), EB(b1, 'T'));
  M.addArrow(m, d, 'Заказ клиента', EB(b1, 'R'), EB(b2, 'L'));
  M.addArrow(m, d, 'Правила', EB(b1, 'R'), EB(b2, 'T'));
  M.addArrow(m, d, 'Готовая продукция', EB(b2, 'R'), EB(b3, 'L'));
  M.addArrow(m, d, 'Правила', EX('T', aCtl), EB(b3, 'T'));
  M.addArrow(m, d, 'Продукция', EB(b3, 'R'), EX('R', aOut));
  M.addArrow(m, d, 'Персонал', EX('B', aMech), EB(b2, 'B'));
  M.addArrow(m, d, 'Персонал', EX('B', aMech), EB(b3, 'B'));

  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.deepEqual(msgs, []);
  // the parent diagram itself is still clean too
  assert.deepEqual(M.validateModel(m), []);
});

test('IDEF0 remarks: block count, unlabeled arrows, tunnels, local arrows', () => {
  const { m, aIn, d } = buildChild();
  assert.ok(M.validateDiagram(m, d).some(i => i.message === 'Диаграмма пуста. Поставьте блоки инструментом «Блок».'));

  const b1 = M.addBox(m, d, 'Принять заказ', 80, 100);
  const b2 = M.addBox(m, d, 'Изготовить', 400, 280);
  let msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.some(x => /На диаграмме 2 блока\. IDEF0 рекомендует от 3 до 6\./.test(x)));
  assert.equal(msgs.filter(x => x === 'Стрелка без подписи.').length, 0);

  // unlabeled arrow
  const un = M.addArrow(m, d, '', EB(b1, 'R'), EB(b2, 'L'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.includes('Стрелка без подписи.'));
  assert.ok(un);

  // an unlinked arrow from the left edge is a bracketed tunnel until marked local
  const tun = M.addArrow(m, d, 'Локальный вход', EX('L'), EB(b1, 'L'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.includes('Стрелка «Локальный вход» не связана с родительской диаграммой (отмечена скобками [ ]).'));
  m.arrows[tun].from.local = true;
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(!msgs.some(x => x.includes('Локальный вход')));
  // the linked arrow from the parent is not a tunnel
  const linked = M.addArrow(m, d, 'Заказ клиента', EX('L', aIn), EB(b1, 'L'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(!msgs.some(x => x.includes('Заказ клиента')));
  assert.ok(linked);
});

test('arrows with the same label on one side form one port (fork / join)', () => {
  const { m, d } = buildChild();
  const b1 = M.addBox(m, d, 'Принять заказ', 80, 100);
  const b2 = M.addBox(m, d, 'Изготовить', 420, 300);
  const b3 = M.addBox(m, d, 'Отгрузить', 740, 460);
  M.addArrow(m, d, 'Заказ', EB(b1, 'R'), EB(b2, 'L'));
  M.addArrow(m, d, 'Заказ', EB(b1, 'R'), EB(b3, 'T'));
  const g = M.sideGroups(m, d).get(b1);
  assert.equal(g.R.length, 1);
  assert.equal(g.R[0].items.length, 2);
  assert.equal(M.groupKey(m, m.arrows[Object.keys(m.arrows).at(-1)]), 'l:заказ');
  // side counts: b1 has an output, b2 has an input, b3 has a control
  const msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(!msgs.includes('У блока A1 нет выхода.'));
  assert.ok(!msgs.includes('У блока A3 нет управления.'));
});

test('DFD: flows of processes, stores and external entities', () => {
  const m = M.newModel('DFD', 'Обработать заказ');
  const A0 = M.funcsOf(m, m.root)[0].id;
  const d = M.addDiagram(m, A0, 'dfd');
  const p = M.addBox(m, d, 'Обработать', 200, 150);
  const st = M.addBox(m, d, 'Заказы', 400, 400, 150, 40, 'store');
  assert.equal(M.boxNumber(m, st), '1');            // storePrefix off by default
  assert.equal(M.nextRef(m, 'store'), 2);
  m.numbering.storePrefix = true;
  assert.equal(M.boxNumber(m, st), 'D1');
  m.numbering.storePrefix = false;

  let msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.includes('У процесса A1 нет входящих потоков.'));
  assert.ok(msgs.includes('У процесса A1 нет исходящих потоков.'));
  assert.ok(msgs.some(x => /^Хранилище 1 «Заказы»: нет ни одного потока\.$/.test(x)));

  const ext = M.addBox(m, d, 'Клиент', 600, 150, 130, 60, 'external');
  M.addArrow(m, d, 'Заказ', EB(ext, 'L'), EB(p, 'L'));
  M.addArrow(m, d, 'Заказ', EB(p, 'R'), EB(st, 'L'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.deepEqual(msgs, []);
  // unlabeled flow
  M.addArrow(m, d, '', EB(st, 'R'), EB(p, 'B'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.includes('Поток без подписи.'));
  // direct store -> external flow
  M.addArrow(m, d, 'Выгрузка', EB(st, 'R'), EB(ext, 'R'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.some(x => /соединяет хранилище 1 «Заказы» и внешнюю сущность 1 «Клиент» напрямую/.test(x)));
});

test('IDEF3: junction rules, referents and unconnected works', () => {
  const m = M.newModel('IDEF3', 'Процесс');
  const A0 = M.funcsOf(m, m.root)[0].id;
  const d = M.addDiagram(m, A0, 'idef3');
  const w1 = M.addBox(m, d, 'Работа 1', 100, 100, 150, 70);
  const w2 = M.addBox(m, d, 'Работа 2', 600, 100, 150, 70);
  const w3 = M.addBox(m, d, 'Работа 3', 600, 300, 150, 70);
  const j = M.addBox(m, d, 'J', 380, 100, 30, 56, 'junction');
  assert.equal(m.boxes[w1].ref, 1);
  assert.equal(m.boxes[w2].ref, 2);
  assert.equal(M.boxNumber(m, j), 'J1');
  assert.equal(m.boxes[j].jtype, 'and');

  let msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.ok(msgs.some(x => /^Работа 1 не связана с другими\.$/.test(x)));
  assert.ok(msgs.some(x => /^Перекрёсток J1 должен либо разветвлять/.test(x)));

  M.addArrow(m, d, '', EB(w1, 'R'), EB(j, 'L'));
  M.addArrow(m, d, '', EB(j, 'R'), EB(w2, 'L'));
  M.addArrow(m, d, '', EB(j, 'R'), EB(w3, 'L'));
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.deepEqual(msgs, []);

  // referent link gets the 'referent' style by convention (set explicitly here) and does not count as order
  const r = M.addBox(m, d, 'Регламент', 100, 400, 130, 50, 'referent');
  M.addArrow(m, d, 'По регламенту', EB(w1, 'B'), EB(r, 'L'), 'referent');
  msgs = M.validateDiagram(m, d).map(i => i.message);
  assert.deepEqual(msgs, []);
});

test('number conflicts: same number of different objects is flagged, copies are not', () => {
  const m = M.newModel('DFD', 'Обработать заказ');
  const A0 = M.funcsOf(m, m.root)[0].id;
  const d = M.addDiagram(m, A0, 'dfd');
  const s1 = M.addBox(m, d, 'Заказы', 100, 400, 150, 40, 'store');
  const s3 = M.addBox(m, d, 'Заказы', 700, 400, 150, 40, 'store'); // copy of s1: same kind and name
  m.boxes[s3].ref = 1;
  assert.deepEqual(M.refConflicts(m, m.boxes[s1]), []);
  assert.deepEqual(M.refConflicts(m, m.boxes[s3]), []);
  assert.equal(M.validateDiagram(m, d).filter(x => x.message.includes('повторяется')).length, 0);

  const s2 = M.addBox(m, d, 'Клиенты', 400, 400, 150, 40, 'store');
  const e1 = M.addBox(m, d, 'Клиент', 100, 100, 130, 60, 'external');
  m.boxes[s2].ref = 1;          // conflicts with the "Заказы" stores
  m.boxes[e1].ref = 1;          // another numbering class (external): no conflict with stores
  assert.deepEqual(M.refConflicts(m, m.boxes[s1]).map(o => o.id), [s2]);
  assert.deepEqual(M.refConflicts(m, m.boxes[s3]).map(o => o.id), [s2]);
  assert.deepEqual(M.refConflicts(m, m.boxes[s2]).map(o => o.id).sort(), [s1, s3].sort());
  assert.deepEqual(M.refConflicts(m, m.boxes[e1]), []);
  const conf = M.validateDiagram(m, d).map(i => i.message).filter(x => x.includes('повторяется'));
  assert.equal(conf.length, 3);
  assert.ok(conf.includes('Номер 1 повторяется: он же у хранилища 1 «Заказы» на этой диаграмме.'));
  assert.ok(conf.includes('Номер 1 повторяется: он же у хранилища 1 «Клиенты» на этой диаграмме.'));
});

test('resolveDiagram, resolveBox, resolveArrow accept ids, node numbers and names', () => {
  const { m, A0, aIn, d } = buildChild();
  const b1 = M.addBox(m, d, 'Принять заказ', 80, 100);
  assert.equal(M.resolveDiagram(m, undefined), m.root);
  assert.equal(M.resolveDiagram(m, 'A-0'), m.root);
  assert.equal(M.resolveDiagram(m, 'A0'), d);
  assert.equal(M.resolveDiagram(m, 'a0'), d);
  assert.equal(M.resolveDiagram(m, d), d);
  assert.throws(() => M.resolveDiagram(m, 'A9'), /не найдена/);
  assert.equal(M.resolveBox(m, 'A0', m.root), A0);
  assert.equal(M.resolveBox(m, A0), A0);
  assert.equal(M.resolveBox(m, 'A1', d), b1);
  assert.equal(M.resolveBox(m, 'Принять заказ', d), b1);
  assert.equal(M.resolveBox(m, '1', d), b1);
  assert.throws(() => M.resolveBox(m, 'A3', d), /не найден/);
  assert.throws(() => M.resolveBox(m, b1, m.root), /находится на диаграмме A0/);
  assert.equal(M.resolveArrow(m, aIn), aIn);
  assert.equal(M.resolveArrow(m, 'Заказ клиента'), aIn);
  assert.throws(() => M.resolveArrow(m, 'нет такой'), /не найдена/);
});

test('summary and details views are serializable and complete', () => {
  const { m, aIn, d } = buildChild();
  const b1 = M.addBox(m, d, 'Принять заказ', 80, 100);
  M.addArrow(m, d, 'Заказ клиента', EX('L', aIn), EB(b1, 'L'));
  const sum = M.modelSummary(m);
  assert.equal(sum.root.node, 'A-0');
  assert.deepEqual(sum.diagrams.map(x => x.node), ['A-0', 'A0']);
  assert.equal(sum.diagrams[1].parentNode, 'A-0');
  assert.equal(sum.diagrams[1].functions[0].number, 'A1');
  assert.equal(sum.diagrams[1].functions[0].child, null);
  const det = M.diagramDetails(m, d);
  assert.equal(det.node, 'A0');
  assert.equal(det.parentDiagramNode, 'A-0');
  assert.equal(det.boxes[0].id, b1);
  assert.equal(det.arrows.length, 1);
  assert.deepEqual(det.arrows[0].from, { type: 'border', side: 'L', link: aIn });
  assert.equal(det.arrows[0].to.type, 'box');
  assert.equal(det.arrows[0].to.boxNumber, 'A1');
  assert.ok(Array.isArray(det.issues));
  assert.doesNotThrow(() => JSON.stringify(sum));
  assert.doesNotThrow(() => JSON.stringify(det));
});
