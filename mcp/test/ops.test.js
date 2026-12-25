import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Studio, layoutBlocks } from '../lib/ops.js';

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idef0-mcp-'));
  try { return fn(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const overlaps = (a, b) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
function assertNoOverlaps(boxes) {
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    assert.equal(overlaps(boxes[i], boxes[j]), false, `блоки ${boxes[i].id} и ${boxes[j].id} перекрываются`);
  }
}

test('files: create, list, open, update metadata, workspace isolation', () => withTmp(dir => {
  const s = new Studio({ dir });
  assert.deepEqual(s.listModels().models, []);
  assert.throws(() => s.getModel({}), /нет файлов \.idef0\.json/);

  const cr = s.createModel({ name: 'Выполнение заказа', author: 'Иван', context_name: 'Выполнить заказ клиента' });
  assert.equal(cr.file, 'Выполнение заказа.idef0.json');
  assert.equal(cr.contextBox.number, 'A0');
  assert.equal(cr.contextBox.w, 200);
  assert.equal(cr.contextBox.h, 110);
  assert.equal(cr.contextBox.x, 400);
  assert.equal(cr.model.diagrams[0].node, 'A-0');

  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'Выполнение заказа.idef0.json'), 'utf8'));
  assert.equal(raw.format, 'idef0-studio');
  assert.equal(raw.version, 1);
  assert.equal(raw.name, 'Выполнение заказа');
  assert.equal(raw.author, 'Иван');
  assert.equal(raw.seq > 2, true);

  assert.throws(() => s.createModel({ name: 'Выполнение заказа' }), /уже существует/);
  assert.throws(() => s.createModel({ name: '' }), /Укажите название/);

  const cr2 = s.createModel({ name: 'Вторая', file: 'models/second' });
  assert.equal(cr2.file, 'models/second.idef0.json');
  let lm = s.listModels();
  assert.equal(lm.active, 'models/second.idef0.json');
  assert.equal(lm.models.length, 2);
  const second = lm.models.find(m => m.file === 'models/second.idef0.json');
  assert.equal(second.diagrams, 1);
  assert.equal(second.boxes, 1);
  assert.equal(second.arrows, 0);
  assert.equal(second.issues, 2);

  assert.throws(() => s.getModel({ file: 'nope' }), /не найден/);
  assert.equal(s.getModel({ file: 'Выполнение заказа' }).name, 'Выполнение заказа');
  assert.equal(s.listModels().active, 'Выполнение заказа.idef0.json');
  assert.equal(s.openModel({ file: 'models/second' }).model.name, 'Вторая');
  assert.throws(() => s.createModel({ name: 'X', file: '../escape' }), /вне рабочей папки/);
  assert.throws(() => s.createModel({ name: 'X', file: 'C:/Windows/evil' }), /вне рабочей папки/);

  const up = s.updateModel({ file: 'Выполнение заказа', name: 'Заказы', status: 'draft', numbering: { prefix: 'B', diaDots: true, actConv: 'diagram' } });
  assert.equal(up.status, 'draft');
  assert.equal(up.name, 'Заказы');
  const gm = s.getModel({});
  assert.equal(gm.root.node, 'B-0');
  assert.equal(gm.numbering.actConv, 'diagram');
  assert.equal(gm.status, 'draft');
  assert.throws(() => s.updateModel({ status: 'bad' }), /status должен быть/);
  assert.throws(() => s.updateModel({ numbering: { nope: true } }), /Неизвестная настройка/);
  assert.throws(() => s.updateModel({ numbering: { prefix: '' } }), /непустой строкой/);
  assert.throws(() => s.updateModel({ numbering: { persistent: 'yes' } }), /true или false/);
  assert.throws(() => s.updateModel({}), /Нечего менять/);
}));

test('IDEF0: full scenario from context diagram to a clean decomposition', () => withTmp(dir => {
  const s = new Studio({ dir });
  const cr = s.createModel({ name: 'Заказы', context_name: 'Выполнить заказ клиента' });
  const A0 = cr.contextBox.id;

  // diagram is inferred from box ids; "A0" is also accepted as a box reference
  const aIn = s.addArrow({ diagram: 'A-0', label: 'Заказ клиента', from: 'border:L', to: 'A0:L' }).arrow.id;
  const aCtl = s.addArrow({ label: 'Правила и стандарты', from: { border: 'T' }, to: { box: 'A0', side: 'T' } }).arrow.id;
  const aOut = s.addArrow({ label: 'Выполненный заказ', from: 'A0:R', to: 'border:R' }).arrow.id;
  const aMech = s.addArrow({ label: 'Персонал и оборудование', from: 'border:B', to: 'A0:B' }).arrow.id;
  assert.equal(s.validate({}).ok, true);

  assert.throws(() => s.addArrow({ label: 'X', from: 'A0:L', to: 'border:R' }), /только из правой стороны/);
  assert.throws(() => s.addArrow({ label: 'X', from: 'A0:R', to: 'A0:L' }), /одном и том же блоке/);
  assert.throws(() => s.addArrow({ label: 'X', from: 'border:L', to: 'border:R' }), /два края листа/);
  assert.throws(() => s.addArrow({ label: 'X', from: { border: 'L', link: aIn }, to: 'A0:L' }), /нет родительской/);
  assert.throws(() => s.addArrow({ label: 'X', from: { box: 'A0', border: 'L' }, to: 'A0:L' }), /что-то одно/);
  assert.throws(() => s.addArrow({ label: 'X', from: 'A0:R', to: 'border:R', style: 'bidir' }), /недопустим/);
  assert.throws(() => s.addArrow({ label: 'X', from: 'A0:R', to: 'nope:L' }), /не найден/);

  const dec = s.decompose({ box: 'A0', names: ['Принять заказ', 'Изготовить продукцию', 'Отгрузить продукцию'] });
  assert.equal(dec.created, true);
  assert.equal(dec.diagram.node, 'A0');
  assert.equal(dec.diagram.method, 'idef0');
  assert.equal(dec.diagram.parentDiagramNode, 'A-0');
  assert.deepEqual(dec.boxes.map(b => b.number), ['A1', 'A2', 'A3']);
  assert.deepEqual(dec.boxes.map(b => b.label), ['1', '2', '3']);
  assertNoOverlaps(dec.boxes);
  const [b1, b2, b3] = dec.boxes.map(b => b.id);
  const D = dec.diagram.id;

  const byCode = Object.fromEntries(dec.parentArrows.map(p => [p.code, p]));
  assert.deepEqual(Object.keys(byCode).sort(), ['C1', 'I1', 'M1', 'O1']);
  assert.equal(byCode.I1.arrow, aIn);
  assert.equal(byCode.C1.arrow, aCtl);
  assert.equal(byCode.O1.arrow, aOut);
  assert.equal(byCode.M1.arrow, aMech);
  assert.equal(byCode.I1.side, 'L');
  assert.equal(byCode.M1.side, 'B');

  // the second call returns the existing diagram instead of making another one
  const again = s.decompose({ box: 'A0' });
  assert.equal(again.created, false);
  assert.equal(again.diagram.id, D);
  assert.equal(again.saved, false);

  let v = s.validate({ diagram: 'A0' });
  assert.equal(v.ok, false);
  assert.ok(v.issues.some(i => i.message === 'Стрелка I1 «Заказ клиента» с родительской диаграммы не подключена.'));
  assert.ok(v.issues.some(i => i.message === 'У блока A1 нет выхода.'));

  // IDEF0 endpoint rules
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `${b1}:L`, to: `${b2}:L` }), /только из правой стороны/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `${b1}:R`, to: `${b2}:R` }), /не может входить в правую сторону/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: 'border:R', to: `${b1}:L` }), /не может начинаться с правого края/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `${b1}:R`, to: 'border:L' }), /только на правом краю/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `border:T@${aIn}`, to: `${b1}:L` }), /должна быть у края L/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `border:L@${aCtl}`, to: `${b1}:L` }), /должна быть у края T/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: 'border:L@nope', to: `${b1}:L` }), /не найдена на родительской диаграмме/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `${b1}:R`, to: 'border:R@nope' }), /не найдена на родительской диаграмме/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: `${b1}:R`, to: 'border:L' }), /только на правом краю/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: 'border:L', to: `${b1}:Q` }), /Неизвестная сторона/);
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: { border: 'L', local: true, link: aIn }, to: `${b1}:L` }), /только без link/);

  // link by id and by parent label
  s.addArrow({ diagram: 'A0', label: 'Заказ клиента', from: `border:L@${aIn}`, to: `${b1}:L` });
  s.addArrow({ diagram: 'A0', label: 'Правила и стандарты', from: { border: 'T', link: 'Правила и стандарты' }, to: `${b1}:T` });
  const a12 = s.addArrow({ diagram: 'A0', label: 'Заказ в работу', from: `${b1}:R`, to: `${b2}:L` }).arrow.id;
  s.addArrow({ diagram: 'A0', label: 'Правила и стандарты', from: `${b1}:R`, to: `${b2}:T` });
  s.addArrow({ diagram: 'A0', label: 'Готовая продукция', from: `${b2}:R`, to: `${b3}:L` });
  s.addArrow({ diagram: 'A0', label: 'Правила и стандарты', from: `border:T@${aCtl}`, to: `${b3}:T` });
  s.addArrow({ diagram: 'A0', label: 'Выполненный заказ', from: `${b3}:R`, to: `border:R@${aOut}` });
  s.addArrow({ diagram: 'A0', label: 'Персонал и оборудование', from: `border:B@${aMech}`, to: `${b2}:B` });
  s.addArrow({ diagram: 'A0', label: 'Персонал и оборудование', from: `border:B@${aMech}`, to: `${b3}:B` });
  v = s.validate({});
  assert.equal(v.ok, true, JSON.stringify(v.issues, null, 1));

  // a branch inherits from and label; the same target is rejected
  const br = s.addArrow({ diagram: 'A0', branch: a12, to: `${b3}:T` });
  assert.equal(br.arrow.label, 'Заказ в работу');
  assert.equal(br.arrow.from.box, b1);
  assert.equal(br.arrow.from.side, 'R');
  assert.throws(() => s.addArrow({ diagram: 'A0', branch: a12, to: `${b2}:L` }), /Ветка ведёт туда же/);
  assert.throws(() => s.addArrow({ diagram: 'A0', branch: a12, from: `${b2}:R`, to: `${b3}:L` }), /оттуда же/);
  v = s.validate({ diagram: 'A0' });
  assert.equal(v.ok, true, JSON.stringify(v.issues, null, 1));

  // unlinked edge arrow is a tunnel remark; local: true removes it
  const ex = s.addArrow({ diagram: 'A0', label: 'Локальные данные', from: 'border:L', to: `${b1}:B` }).arrow.id;
  v = s.validate({ diagram: 'A0' });
  assert.equal(v.issueCount, 1);
  assert.match(v.issues[0].message, /^Стрелка «Локальные данные» не связана с родительской диаграммой/);
  assert.deepEqual(v.issues[0].target, { type: 'arrow', id: ex });
  assert.equal(s.deleteArrow({ arrow: ex }).deleted.id, ex);
  s.addArrow({ diagram: 'A0', label: 'Локальные данные', from: { border: 'L', local: true }, to: `${b1}:B` });
  v = s.validate({ diagram: 'A0' });
  assert.equal(v.ok, true, JSON.stringify(v.issues, null, 1));

  const gd = s.getDiagram({ diagram: 'A0' });
  assert.equal(gd.id, D);
  assert.equal(gd.method, 'idef0');
  assert.equal(gd.boxes.length, 3);
  assert.equal(gd.issues.length, 0);
  assert.equal(gd.arrows.filter(a => a.label === 'Заказ в работу').length, 2);
  const first = gd.arrows.find(a => a.label === 'Заказ в работу' && a.from.box === b1 && a.to.box === b2);
  assert.equal(first.from.type, 'box');
  assert.equal(first.from.side, 'R');
  assert.equal(first.to.side, 'L');
  const localArrow = gd.arrows.find(a => a.label === 'Локальные данные');
  assert.deepEqual(localArrow.from, { type: 'border', side: 'L', link: null, local: true });
  assert.equal(s.getDiagram({ diagram: D }).id, D);
  assert.equal(s.getDiagram({}).id, cr.model.root.id);

  const gm = s.getModel({});
  assert.equal(gm.diagrams.length, 2);
  assert.equal(gm.diagrams[1].node, 'A0');
  assert.equal(gm.diagrams[1].functions.length, 3);
  assert.equal(gm.diagrams[1].functions[0].child, null);
  assert.equal(gm.diagrams[0].functions[0].child, D);
  assert.equal(gm.diagrams[0].functions[0].childNode, 'A0');
}));

test('DFD: processes, stores, externals, styles and link tracking', () => withTmp(dir => {
  const s = new Studio({ dir });
  const cr = s.createModel({ name: 'DFD', context_name: 'Обработать заказ', file: 'dfd' });
  const A0 = cr.contextBox.id;
  const dec = s.decompose({ box: A0, method: 'dfd', names: ['Принять заказ', 'Собрать заказ'] });
  assert.equal(dec.diagram.method, 'dfd');
  assert.deepEqual(dec.boxes.map(b => b.number), ['A1', 'A2']);
  const [p1, p2] = dec.boxes.map(b => b.id);
  assert.throws(() => s.addBox({ diagram: 'A0', kind: 'junction', name: 'J' }), /нельзя создать/);

  const st = s.addBox({ diagram: 'A0', kind: 'store', name: 'Заказы' });
  assert.equal(st.box.number, '1');
  assert.equal(st.box.ref, 1);
  const ext = s.addBox({ diagram: 'A0', kind: 'external', name: 'Клиент' });
  assert.equal(ext.box.number, '1');   // other numbering class, also starts at 1
  assert.equal(ext.box.ref, 1);
  assert.equal(ext.box.kind, 'external');
  assertNoOverlaps(s.getDiagram({ diagram: 'A0' }).boxes);

  assert.throws(() => s.addBox({ diagram: 'A0', name: 'X', ref: 5 }), /ref задаётся только/);
  assert.throws(() => s.updateBox({ box: st.box.id, jtype: 'or' }), /только для перекрёстка/);
  assert.throws(() => s.updateBox({ box: p1, ref: 3 }), /ref задаётся только/);

  // store prefix setting changes displayed numbers
  const up = s.updateModel({ numbering: { storePrefix: true, extPrefix: true } });
  assert.equal(up.numbering.storePrefix, true);
  const gd1 = s.getDiagram({ diagram: 'A0' });
  assert.equal(gd1.boxes.find(b => b.id === st.box.id).number, 'D1');
  assert.equal(gd1.boxes.find(b => b.id === ext.box.id).number, 'E1');

  let v = s.validate({ diagram: 'A0' });
  assert.ok(v.issues.some(i => i.message === 'У процесса A1 нет входящих потоков.'));
  assert.ok(v.issues.some(i => i.message === 'У процесса A1 нет исходящих потоков.'));
  assert.ok(v.issues.some(i => i.message === 'Хранилище D1 «Заказы»: нет ни одного потока.'));

  s.addArrow({ diagram: 'A0', label: 'Заказ', from: ext.box.id, to: `${p1}:L` });
  s.addArrow({ diagram: 'A0', label: 'Заказ', from: `${p1}:R`, to: `${p2}:L` });
  s.addArrow({ diagram: 'A0', label: 'Данные заказа', from: `${p2}:R`, to: st.box.id });
  s.addArrow({ diagram: 'A0', label: 'Готовый заказ', from: `${p2}:R`, to: ext.box.id, style: 'bidir' });
  v = s.validate({ diagram: 'A0' });
  assert.equal(v.ok, true, JSON.stringify(v.issues, null, 1));

  // style rules and update_arrow
  assert.throws(() => s.addArrow({ diagram: 'A0', label: 'X', from: p1, to: ext.box.id, style: 'objflow' }), /недопустим/);
  const aId = s.addArrow({ diagram: 'A0', label: 'Отчёт', from: p1, to: ext.box.id }).arrow.id;
  assert.throws(() => s.updateArrow({ arrow: aId, style: 'objflow' }), /недопустим/);
  assert.throws(() => s.updateArrow({ arrow: 'нет такой', label: 'Y' }), /не найдена/);
  const ua = s.updateArrow({ arrow: aId, label: 'Отчёт о заказе', style: 'bidir', hide_label: true });
  assert.equal(ua.arrow.label, 'Отчёт о заказе');
  assert.equal(ua.arrow.style, 'bidir');
  assert.equal(ua.arrow.hideLabel, true);
  assert.throws(() => s.updateArrow({ arrow: aId }), /Нечего менять/);

  // a linked arrow on the child diagram is reported when its parent arrow is deleted
  const d2 = s.decompose({ box: p1, blocks: 0 });
  assert.equal(d2.diagram.node, 'A1');
  assert.equal(d2.diagram.method, 'dfd');
  const parIn = d2.parentArrows.find(p => p.label === 'Заказ' && p.side === 'L');
  assert.ok(parIn);
  const cp = s.addBox({ diagram: 'A1', name: 'Оформить заказ' });
  const childArrow = s.addArrow({ diagram: 'A1', label: 'Заказ', from: { border: 'L', link: parIn.arrow }, to: cp.box.id }).arrow.id;
  assert.throws(() => s.decompose({ box: p2, method: 'idef3' }), /только в ту же нотацию/);
  assert.throws(() => s.decompose({ box: st.box.id }), /Декомпозировать можно только/);
  const del = s.deleteArrow({ arrow: parIn.arrow });
  assert.equal(del.deleted.id, parIn.arrow);
  assert.deepEqual(del.unlinked, [{ arrow: childArrow, diagram: d2.diagram.id, node: 'A1' }]);
}));

test('IDEF3: works, junctions, referents, styles and branch validation', () => withTmp(dir => {
  const s = new Studio({ dir });
  const cr = s.createModel({ name: 'IDEF3', context_name: 'Обработать заказ', file: 'idef3' });
  const A0 = cr.contextBox.id;
  const d3 = s.decompose({ box: A0, method: 'idef3', blocks: 0 });
  assert.equal(d3.boxes.length, 0);
  assert.equal(d3.diagram.method, 'idef3');
  assert.throws(() => s.addBox({ diagram: 'A0', kind: 'store', name: 'X' }), /нельзя создать/);

  const w1 = s.addBox({ diagram: 'A0', name: 'Работа 1' });
  const w2 = s.addBox({ diagram: 'A0', name: 'Работа 2' });
  const w3 = s.addBox({ diagram: 'A0', name: 'Работа 3' });
  const j = s.addBox({ diagram: 'A0', kind: 'junction', jtype: 'xor' });
  assert.equal(j.box.number, 'J1');
  assert.equal(j.box.jtype, 'xor');
  assert.equal(j.box.sync, false);
  assert.deepEqual([w1.box.ref, w2.box.ref, w3.box.ref], [1, 2, 3]); // UOW numbers
  assert.throws(() => s.addBox({ diagram: 'A0', name: 'X', jtype: 'and' }), /jtype задаётся только/);
  assert.throws(() => s.addBox({ diagram: 'A0', name: 'X', sync: true }), /sync задаётся только/);
  assert.throws(() => s.addBox({ diagram: 'A0', kind: 'junction', jtype: 'nope' }), /jtype должен быть/);
  // xor is never synchronous; switching to and allows sync
  assert.equal(s.updateBox({ box: j.box.id, sync: true }).box.sync, false);
  assert.equal(s.updateBox({ box: j.box.id, jtype: 'and', sync: true }).box.sync, true);
  assert.throws(() => s.updateBox({ box: w1.box.id, jtype: 'or' }), /только для перекрёстка/);
  assert.throws(() => s.decompose({ box: w1.box.id, method: 'dfd' }), /только в ту же нотацию/);

  const a1 = s.addArrow({ from: w1.box.id, to: j.box.id }); // diagram inferred from the boxes
  assert.equal(a1.arrow.label, '');
  assert.equal(a1.diagram.method, 'idef3');
  assert.equal(a1.arrow.style, 'normal');
  let v = s.validate({ diagram: 'A0' });
  assert.ok(v.issues.some(i => /^Перекрёсток J1 должен/.test(i.message)));
  assert.ok(v.issues.some(i => /^Работа 2 не связана с другими\.$/.test(i.message)));

  const a2 = s.addArrow({ from: j.box.id, to: w2.box.id });
  const a3 = s.addArrow({ from: j.box.id, to: w3.box.id });
  assert.equal(a3.diagram.id, a1.diagram.id);
  v = s.validate({ diagram: 'A0' });
  assert.equal(v.ok, true, JSON.stringify(v.issues, null, 1));

  // referent link gets the 'referent' style by convention
  const rf = s.addBox({ diagram: 'A0', kind: 'referent', name: 'Регламент' });
  const ar = s.addArrow({ from: w3.box.id, to: rf.box.id });
  assert.equal(ar.arrow.style, 'referent');
  v = s.validate({ diagram: 'A0' });
  assert.equal(v.ok, true, JSON.stringify(v.issues, null, 1));

  // a junction that only collects one link and gives nothing is flagged
  const j2 = s.addBox({ diagram: 'A0', kind: 'junction' });
  s.addArrow({ from: w2.box.id, to: j2.box.id });
  v = s.validate({ diagram: 'A0' });
  assert.ok(v.issues.some(i => i.message.includes('Сейчас входов 1, выходов 0')));

  // styles and branches
  assert.equal(s.updateArrow({ arrow: a1.arrow.id, style: 'objflow' }).arrow.style, 'objflow');
  assert.throws(() => s.updateArrow({ arrow: a1.arrow.id, style: 'nope' }), /недопустим/);
  assert.throws(() => s.updateArrow({ arrow: a1.arrow.id, branch: 'нет такой' }), /не найдена/);
  assert.throws(() => s.updateArrow({ arrow: a1.arrow.id, branch: a1.arrow.id }), /самой себя/);
  assert.equal(s.updateArrow({ arrow: a1.arrow.id, branch: a2.arrow.id }).arrow.branch, a2.arrow.id);
  assert.throws(() => s.updateArrow({ arrow: a2.arrow.id, branch: a1.arrow.id }), /цикл/);
  assert.equal(s.updateArrow({ arrow: a1.arrow.id, branch: null }).arrow.branch, null);
  assert.throws(() => s.updateArrow({ arrow: a1.arrow.id }), /Нечего менять/);
}));

const ERWIN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ProcessModeler>
  <PMModel id="m1">
    <PMModelProps>
      <Name>Модель ERwin</Name>
      <PMAuthor>ERwin</PMAuthor>
    </PMModelProps>
    <PMActivity_Groups>
      <PMActivity id="act1">
        <PMActivityProps><Name>Выполнить заказ</Name></PMActivityProps>
      </PMActivity>
    </PMActivity_Groups>
    <PMDiagram_Groups>
      <PMDiagram id="dg1">
        <PMDiagramProps>
          <Name>Контекстная</Name>
          <PMMethodologyCode>0</PMMethodologyCode>
          <PMParentDiagramRef>dg1</PMParentDiagramRef>
          <PMActiveAreaDimension member_name="x">1109</PMActiveAreaDimension>
          <PMActiveAreaDimension member_name="y">615</PMActiveAreaDimension>
        </PMDiagramProps>
        <PMBox_Groups>
          <PMBox id="bx1">
            <PMBoxProps>
              <PMActivityRef>act1</PMActivityRef>
              <PMBoxCoordinates member_name="left">450</PMBoxCoordinates>
              <PMBoxCoordinates member_name="top">250</PMBoxCoordinates>
              <PMBoxCoordinates member_name="right">650</PMBoxCoordinates>
              <PMBoxCoordinates member_name="bottom">360</PMBoxCoordinates>
              <PMPersistentBoxNumber>1</PMPersistentBoxNumber>
            </PMBoxProps>
          </PMBox>
        </PMBox_Groups>
      </PMDiagram>
    </PMDiagram_Groups>
  </PMModel>
</ProcessModeler>`;

test('layoutBlocks: no overlaps and stays on the sheet for 1..12 blocks in every notation', () => {
  for (const method of ['idef0', 'dfd', 'idef3']) {
    for (let n = 1; n <= 12; n++) {
      const [w, h] = method === 'idef3' ? [150, 70] : [160, 76];
      const pos = layoutBlocks(n, method, w, h);
      assert.equal(pos.length, n);
      for (let i = 0; i < n; i++) {
        assert.ok(Number.isInteger(pos[i].x) && Number.isInteger(pos[i].y), `${method} ${n}: координаты не целые`);
        assert.ok(pos[i].x >= 20 && pos[i].x + w <= 980, `${method} ${n} x[${i}]=${pos[i].x}`);
        assert.ok(pos[i].y >= 56 && pos[i].y + h <= 606, `${method} ${n} y[${i}]=${pos[i].y}`);
        for (let j = i + 1; j < n; j++) {
          assert.equal(overlaps({ ...pos[i], w, h }, { ...pos[j], w, h }), false, `${method} ${n}: блоки ${i} и ${j} перекрываются`);
        }
      }
    }
  }
  assert.deepEqual(layoutBlocks(0, 'idef0', 160, 76), []);
});

test('decompose: default 3 blocks with generated names, blocks and names validation', () => withTmp(dir => {
  const s = new Studio({ dir });
  s.createModel({ name: 'Авто' });
  assert.throws(() => s.decompose({ box: 'A0', blocks: 13 }), /от 0 до 12/);
  assert.throws(() => s.decompose({ box: 'A0', blocks: 1.5 }), /целым числом/);
  assert.throws(() => s.decompose({ box: 'A0', names: ['Один', ''] }), /не должны быть пустыми/);
  assert.throws(() => s.decompose({ box: 'A0', names: ['Один'], blocks: 2 }), /согласуйте/);
  assert.throws(() => s.decompose({ box: 'A0', method: 'bpmn' }), /Неизвестная нотация/);
  // nothing was saved or created by the rejected calls
  assert.equal(s.getModel({}).diagrams.length, 1);

  const dec = s.decompose({ box: 'A0' });
  assert.equal(dec.created, true);
  assert.deepEqual(dec.boxes.map(b => b.name), ['Функция 1', 'Функция 2', 'Функция 3']);
  assert.deepEqual(dec.boxes.map(b => b.number), ['A1', 'A2', 'A3']);
  assertNoOverlaps(dec.boxes);
  // already decomposed: returns the existing diagram whatever the arguments say
  const again = s.decompose({ box: 'A0', blocks: 5 });
  assert.equal(again.created, false);
  assert.equal(again.saved, false);
  assert.equal(again.diagram.id, dec.diagram.id);
  assert.equal(again.boxes.length, 3);
}));

test('ERwin XML import: source file, xml text, duplicate and .bp1 errors', () => withTmp(dir => {
  const s = new Studio({ dir });
  fs.writeFileSync(path.join(dir, 'model.xml'), '\uFEFF' + ERWIN_XML, 'utf8');
  const r = s.importErwinXml({ source: 'model.xml', name: 'Из ERwin' });
  assert.equal(r.file, 'Из ERwin.idef0.json');
  assert.equal(r.source, 'model.xml');
  assert.deepEqual(r.warnings, []);
  assert.equal(r.model.name, 'Из ERwin');
  assert.equal(r.model.author, 'ERwin');
  assert.equal(r.model.diagrams[0].node, 'A-0');
  assert.equal(r.model.diagrams[0].functions[0].name, 'Выполнить заказ');
  assert.equal(r.model.diagrams[0].functions[0].number, 'A0');
  assert.equal(s.listModels().active, 'Из ERwin.idef0.json');
  const gd = s.getDiagram({});
  assert.equal(gd.boxes.length, 1);
  assert.equal(gd.boxes[0].name, 'Выполнить заказ');
  assert.ok(gd.issues.some(i => i.message === 'У блока A0 нет выхода.'));

  // same file again -> refuses to overwrite
  assert.throws(() => s.importErwinXml({ source: 'model.xml', name: 'Из ERwin' }), /уже существует/);

  // xml text, name from the model itself
  const r2 = s.importErwinXml({ xml: ERWIN_XML });
  assert.equal(r2.file, 'Модель ERwin.idef0.json');
  assert.equal(r2.source, 'xml');
  assert.equal(s.getModel({}).name, 'Модель ERwin');

  assert.throws(() => s.importErwinXml({}), /Укажите source/);
  assert.throws(() => s.importErwinXml({ source: 'nope.xml' }), /не найден/);
  assert.throws(() => s.importErwinXml({ xml: '<foo/>' }), /XML ERwin/);
  fs.writeFileSync(path.join(dir, 'old.bp1'), 'BP1', 'utf8');
  assert.throws(() => s.importErwinXml({ source: 'old.bp1' }), /\.bp1/);
}));
