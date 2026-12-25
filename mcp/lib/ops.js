// High-level operations behind the MCP tools. Every operation works on .idef0.json files
// in one workspace folder, reads the file before changing it and saves it right away.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as M from './model.js';
import { Workspace, slugBase } from './workspace.js';

const require = createRequire(import.meta.url);
const { erwinXmlToStudio } = require('../../src/erwin-import.js');

const clone = o => JSON.parse(JSON.stringify(o));
const SIDES = ['L', 'T', 'R', 'B'];
const sameEnd = (a, b) => !!a && !!b && a.k === b.k && a.side === b.side
  && (a.k === 'box' ? a.box === b.box : (a.link || null) === (b.link || null))
  && (a.at ?? null) === (b.at ?? null) && !!a.local === !!b.local;

/* ---------- layout helpers ---------- */

// Free spot for a new box: the centre of an empty diagram, otherwise the first free cell of a 20px grid.
function autoPlace(model, d, w, h) {
  const existing = M.boxesOf(model, d);
  const { x0, y0, x1, y1 } = M.DA;
  if (!existing.length) {
    return { x: M.clamp(M.snap5((x0 + x1 - w) / 2), x0, x1 - w), y: M.clamp(M.snap5((y0 + y1 - h) / 2), y0, y1 - h) };
  }
  const gap = 24;
  const collides = (x, y) => existing.some(b => x < b.x + b.w + gap && x + w + gap > b.x && y < b.y + b.h + gap && y + h + gap > b.y);
  for (let y = y0 + 20; y + h <= y1 - 20; y += 20) {
    for (let x = x0 + 20; x + w <= x1 - 20; x += 20) {
      if (!collides(x, y)) return { x, y };
    }
  }
  // no free cell: step aside from the centre as little as possible
  let best = { x: x0 + 20, y: y0 + 20 }, bestScore = Infinity;
  for (let y = y0 + 20; y + h <= y1 - 20; y += 20) {
    for (let x = x0 + 20; x + w <= x1 - 20; x += 20) {
      let overlap = 0;
      for (const b of existing) {
        const ox = Math.min(x + w, b.x + b.w) - Math.max(x, b.x);
        const oy = Math.min(y + h, b.y + b.h) - Math.max(y, b.y);
        if (ox > 0 && oy > 0) overlap += ox * oy;
      }
      const score = overlap + Math.abs(x - (x0 + x1 - w) / 2) * 0.01 + Math.abs(y - (y0 + y1 - h) / 2) * 0.01;
      if (score < bestScore) { bestScore = score; best = { x, y }; }
    }
  }
  return best;
}

// Positions for blocks of a new decomposition: diagonal for IDEF0/DFD, one row for IDEF3, a 3-column grid for many.
export function layoutBlocks(n, method, w, h) {
  if (n <= 0) return [];
  const { x0, y0, x1, y1 } = M.DA;
  const snap = M.snap5;
  const cx = snap((x0 + x1 - w) / 2), cy = snap((y0 + y1 - h) / 2);
  if (n === 1) return [{ x: cx, y: cy }];
  const pos = [];
  if (method === 'idef3' && n <= 4) {
    const left = 60, right = 940, step = (right - left - w) / (n - 1);
    for (let i = 0; i < n; i++) pos.push({ x: snap(left + step * i), y: cy });
    return pos;
  }
  if (method !== 'idef3' && n <= 5) {
    const left = 80, right = 920, top = 100, bottom = 560;
    const stepX = (right - left - w) / (n - 1), stepY = (bottom - top - h) / (n - 1);
    for (let i = 0; i < n; i++) pos.push({ x: snap(left + stepX * i), y: snap(top + stepY * i) });
    return pos;
  }
  const cols = 3, rows = Math.ceil(n / cols);
  const gx0 = 80, gx1 = 920, gy0 = 90, gy1 = 570;
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    const inRow = Math.min(cols, n - r * cols);
    const offset = (cols - inRow) / 2;
    const x = gx0 + (c + offset) * ((gx1 - gx0 - w) / (cols - 1));
    const y = rows === 1 ? (gy0 + gy1 - h) / 2 : gy0 + r * ((gy1 - gy0 - h) / (rows - 1));
    pos.push({ x: snap(x), y: snap(y) });
  }
  return pos;
}

/* ---------- arrow endpoints ---------- */

function resolveParentLink(model, d, ref) {
  const dg = model.diagrams[d];
  if (!dg.parentBox || !model.boxes[dg.parentBox]) {
    throw new Error('У контекстной диаграммы нет родительской: link у края листа указывать нельзя.');
  }
  const pd = model.boxes[dg.parentBox].diagram;
  const arrows = M.arrowsOf(model, pd);
  const s = String(ref).trim();
  if (model.arrows[s] && model.arrows[s].diagram === pd) return s;
  const norm = s.toLowerCase();
  const byLabel = arrows.filter(a => (a.label || '').trim().toLowerCase() === norm);
  if (byLabel.length === 1) return byLabel[0].id;
  if (byLabel.length > 1) {
    throw new Error(`Ссылка «${ref}» совпадает с несколькими стрелками родительской диаграммы ${M.diagramNode(model, pd)}: ${byLabel.map(a => `${a.id} «${a.label}»`).join('; ')}. Укажите id стрелки.`);
  }
  const list = arrows.map(a => `${a.id} «${a.label || 'без подписи'}»`).join('; ') || 'стрелок нет';
  throw new Error(`Стрелка «${ref}» не найдена на родительской диаграмме ${M.diagramNode(model, pd)}. Доступные: ${list}.`);
}

function borderEnd(model, d, side, linkRef, local, at, role) {
  if (!SIDES.includes(side)) throw new Error(`Неизвестная сторона края листа «${side}». Стороны: L, T, R, B.`);
  const method = M.methodIn(model, d);
  if (method === 'idef0') {
    if (role === 'from' && side === 'R') throw new Error('В IDEF0 стрелка не может начинаться с правого края листа: туда стрелки только приходят от блоков (to: border R).');
    if (role === 'to' && side !== 'R') throw new Error('В IDEF0 стрелка может уходить за границу диаграммы только на правом краю листа (border: "R").');
  }
  let link = null;
  if (linkRef !== undefined && linkRef !== null && String(linkRef).trim() !== '') {
    link = resolveParentLink(model, d, String(linkRef));
    if (method === 'idef0') {
      // on an IDEF0 child diagram a linked arrow must sit on the same edge as its parent arrow
      const dg = model.diagrams[d];
      const pb = model.boxes[dg.parentBox];
      const pg = M.sideGroups(model, pb.diagram).get(pb.id);
      let found = null;
      for (const s of 'LTRB') pg[s].forEach((g, i) => { if (g.items.some(it => it.a.id === link)) found = { side: s, code: M.ICOM[s] + (i + 1) }; });
      if (!found) throw new Error(`Стрелка ${link} не выходит и не входит в блок ${M.boxNumber(model, pb.id)} на родительской диаграмме — связать её с этой диаграммой нельзя.`);
      if (found.side !== side) throw new Error(`Стрелка ${link} на родительской диаграмме находится у стороны ${found.side} (${found.code}); на дочерней диаграмме она должна быть у края ${found.side}.`);
    }
  }
  if (local && link) throw new Error('local: true (туннель) имеет смысл только без link.');
  const e = { k: 'border', side, link };
  if (local) e.local = true;
  if (at !== undefined && at !== null) {
    if (!Number.isFinite(at) || at < 0 || at > 1) throw new Error('at должен быть числом от 0 до 1.');
    e.at = at;
  }
  return e;
}

function boxEnd(model, d, ref, side, role, at) {
  const method = M.methodIn(model, d);
  const id = M.resolveBox(model, ref, d);
  let sd = side ? String(side).trim().toUpperCase() : (role === 'from' ? 'R' : 'L');
  if (!SIDES.includes(sd)) throw new Error(`Неизвестная сторона «${side}». Стороны: L (вход), T (управление), R (выход), B (механизм).`);
  if (method === 'idef0') {
    if (role === 'from' && sd !== 'R') {
      throw new Error(`В IDEF0 стрелка выходит только из правой стороны блока (R — выход). У блока ${M.boxNumber(model, id)} указана сторона ${sd}.`);
    }
    if (role === 'to' && sd === 'R') {
      throw new Error(`В IDEF0 стрелка не может входить в правую сторону блока (R — выход). Для блока ${M.boxNumber(model, id)} укажите L (вход), T (управление) или B (механизм).`);
    }
  }
  const e = { k: 'box', box: id, side: sd };
  if (at !== undefined && at !== null) {
    if (!Number.isFinite(at) || at < 0 || at > 1) throw new Error('at должен быть числом от 0 до 1.');
    e.at = at;
  }
  return e;
}

// Accepts { box, side } / { border, link, local, at } or compact strings: "b3:R", "b3", "border:L@a4".
export function parseEnd(model, d, value, role) {
  if (typeof value === 'string') {
    let s = value.trim();
    if (!s) throw new Error(`Пустой конец стрелки (${role}).`);
    let link = null;
    const at = s.indexOf('@');
    if (at >= 0) { link = s.slice(at + 1).trim(); s = s.slice(0, at).trim(); }
    const bm = /^border\s*[:.]?\s*([LTRB])$/i.exec(s);
    if (bm) return borderEnd(model, d, bm[1].toUpperCase(), link, false, undefined, role);
    if (link) throw new Error(`Ссылка @${link} бывает только у края листа: «border:L@a4».`);
    let boxRef = s, side = null;
    const c = s.lastIndexOf(':');
    if (c >= 0) {
      const tail = s.slice(c + 1).trim().toUpperCase();
      if (!SIDES.includes(tail)) throw new Error(`Неизвестная сторона «${s.slice(c + 1)}» в «${value}». Стороны: L (вход), T (управление), R (выход), B (механизм).`);
      boxRef = s.slice(0, c).trim(); side = tail;
    }
    return boxEnd(model, d, boxRef, side, role, undefined);
  }
  if (value && typeof value === 'object') {
    const hasBox = value.box !== undefined && value.box !== null && String(value.box).trim() !== '';
    const hasBorder = value.border !== undefined && value.border !== null && String(value.border).trim() !== '';
    if (hasBox && hasBorder) throw new Error('У конца стрелки укажите что-то одно: box или border.');
    if (hasBox) {
      if ((value.link !== undefined && value.link !== null && value.link !== '') || value.local) {
        throw new Error('link и local задаются только у края листа (border).');
      }
      return boxEnd(model, d, String(value.box), value.side || null, role, value.at);
    }
    if (hasBorder) {
      const side = String(value.border).trim().toUpperCase();
      return borderEnd(model, d, side, value.link, !!value.local, value.at, role);
    }
    throw new Error('Конец стрелки должен содержать box или border.');
  }
  throw new Error(`Конец стрелки (${role}) должен быть строкой или объектом.`);
}

// If diagram is omitted, take it from the box endpoints (they carry globally unique ids like b7).
function inferDiagram(model, from, to) {
  const ids = new Set();
  const add = v => {
    let box = null;
    if (v && typeof v === 'object') box = v.box;
    else if (typeof v === 'string') {
      let s = v.trim();
      const at = s.indexOf('@'); if (at >= 0) s = s.slice(0, at);
      if (/^border\b/i.test(s)) return;
      const c = s.indexOf(':'); if (c >= 0) s = s.slice(0, c);
      box = s.trim();
    }
    if (box && model.boxes[box]) ids.add(model.boxes[box].diagram);
  };
  add(from); add(to);
  if (ids.size > 1) throw new Error('Блоки from и to находятся на разных диаграммах — укажите diagram явно.');
  return ids.size === 1 ? [...ids][0] : model.root;
}

function deleteBoxRec(model, id) {
  const b = model.boxes[id];
  if (!b) return;
  if (b.child) {
    const cd = b.child;
    for (const cb of M.boxesOf(model, cd)) deleteBoxRec(model, cb.id);
    for (const a of M.arrowsOf(model, cd)) delete model.arrows[a.id];
    delete model.diagrams[cd];
  }
  for (const a of Object.values(model.arrows)) {
    if ((a.from.k === 'box' && a.from.box === id) || (a.to.k === 'box' && a.to.box === id)) delete model.arrows[a.id];
  }
  delete model.boxes[id];
}

function renumber(model, d) {
  if (!model.numbering.persistent) M.funcsOf(model, d).forEach((b, i) => { b.num = i + 1; });
}

function diagramRef(model, d) {
  return { id: d, node: M.diagramNode(model, d), title: M.diagramTitle(model, d), method: M.methodIn(model, d) };
}

/* ---------- the operations ---------- */
export class Studio {
  constructor({ dir } = {}) {
    this.ws = new Workspace(dir);
  }

  _load(file) {
    const ws = this.ws;
    const abs = ws.resolveActive(file);
    const model = ws.read(abs);
    ws.activeFile = abs;
    return { model, abs, file: ws.rel(abs) };
  }

  _save(abs, model) {
    model.modified = M.today();
    this.ws.write(abs, model);
  }

  /* ----- files and model metadata ----- */

  listModels() {
    const ws = this.ws;
    return { workspace: ws.root, active: ws.activeRel(), models: ws.list() };
  }

  createModel({ file, name, author, context_name } = {}) {
    const ws = this.ws;
    name = String(name ?? '').trim();
    if (!name) throw new Error('Укажите название модели (name).');
    const abs = file ? ws.resolveFile(file) : ws.resolveFile(slugBase(name) + '.idef0.json');
    if (ws.exists(abs)) throw new Error(`Файл «${ws.rel(abs)}» уже существует. Укажите другое имя в file или откройте его через open_model.`);
    const model = M.newModel(name, String(context_name ?? '').trim() || 'Новая функция');
    if (author !== undefined && author !== null) model.author = String(author).trim();
    ws.write(abs, model);
    ws.activeFile = abs;
    const ctx = M.funcsOf(model, model.root)[0];
    return { file: ws.rel(abs), saved: true, model: M.modelSummary(model), contextBox: M.boxDetails(model, ctx.id) };
  }

  openModel({ file } = {}) {
    const { model, file: rel } = this._load(file);
    return { file: rel, active: true, model: M.modelSummary(model) };
  }

  getModel({ file } = {}) {
    const { model, file: rel } = this._load(file);
    return { file: rel, ...M.modelSummary(model) };
  }

  updateModel({ file, name, author, status, numbering } = {}) {
    const { model, abs, file: rel } = this._load(file);
    let changed = false;
    if (name !== undefined) {
      const v = String(name ?? '').trim();
      if (!v) throw new Error('Название модели (name) не может быть пустым.');
      model.name = v; changed = true;
    }
    if (author !== undefined) { model.author = String(author ?? '').trim(); changed = true; }
    if (status !== undefined) {
      if (!M.STATUS.includes(status)) throw new Error(`status должен быть одним из: ${M.STATUS.join(', ')}.`);
      model.status = status; changed = true;
    }
    if (numbering !== undefined) {
      if (!numbering || typeof numbering !== 'object' || Array.isArray(numbering)) throw new Error('numbering должен быть объектом с настройками нумерации.');
      for (const [k, v] of Object.entries(numbering)) {
        if (!(k in M.NUM_DEFAULTS)) throw new Error(`Неизвестная настройка нумерации «${k}». Допустимо: ${Object.keys(M.NUM_DEFAULTS).join(', ')}.`);
        if (k === 'prefix') {
          if (typeof v !== 'string' || !v.trim()) throw new Error('numbering.prefix должен быть непустой строкой.');
          model.numbering.prefix = v.trim();
        } else if (k === 'actConv') {
          if (!['single', 'diagram', 'none'].includes(v)) throw new Error('numbering.actConv должен быть "single", "diagram" или "none".');
          model.numbering.actConv = v;
        } else {
          if (typeof v !== 'boolean') throw new Error(`numbering.${k} должен быть true или false.`);
          model.numbering[k] = v;
        }
        changed = true;
      }
    }
    if (!changed) throw new Error('Нечего менять: укажите name, author, status или numbering.');
    this._save(abs, model);
    return { file: rel, saved: true, name: model.name, author: model.author, status: model.status, numbering: { ...model.numbering } };
  }

  importErwinXml({ source, xml, file, name } = {}) {
    const ws = this.ws;
    let text, srcLabel;
    if (source) {
      const abs = ws.resolvePath(source);
      if (/\.bp1$/i.test(abs)) {
        throw new Error('Файлы .bp1 конвертируются только в самой IDEF0 Студии (кнопка «Открыть»): конвертер bp1-to-xml не входит в этот репозиторий. Сохраните модель из ERwin в XML и передайте её в source.');
      }
      if (!ws.exists(abs)) throw new Error(`Файл «${ws.rel(abs)}» не найден.`);
      text = fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
      srcLabel = ws.rel(abs);
    } else if (typeof xml === 'string' && xml.trim()) {
      text = xml.replace(/^\uFEFF/, '');
      srcLabel = 'xml';
    } else {
      throw new Error('Укажите source (файл ERwin XML в рабочей папке) или xml (текст XML).');
    }
    let res;
    try { res = erwinXmlToStudio(text); }
    catch (e) { throw new Error('Не удалось разобрать XML ERwin: ' + ((e && e.message) || e)); }
    if (!res || !res.model) throw new Error('Импортёр ERwin не вернул модель.');
    const model = M.normalize(res.model);
    if (name !== undefined && String(name).trim()) model.name = String(name).trim();
    const abs = file ? ws.resolveFile(file) : ws.resolveFile(slugBase(model.name || 'erwin') + '.idef0.json');
    if (ws.exists(abs)) throw new Error(`Файл «${ws.rel(abs)}» уже существует. Укажите другое имя в file.`);
    ws.write(abs, model);
    ws.activeFile = abs;
    return { file: ws.rel(abs), saved: true, source: srcLabel, warnings: res.warnings || [], model: M.modelSummary(model) };
  }

  /* ----- reading diagrams ----- */

  getDiagram({ file, diagram } = {}) {
    const { model, file: rel } = this._load(file);
    const d = M.resolveDiagram(model, diagram);
    return { file: rel, ...M.diagramDetails(model, d) };
  }

  validate({ file, diagram } = {}) {
    const { model, file: rel } = this._load(file);
    if (diagram !== undefined && diagram !== null && String(diagram).trim() !== '') {
      const d = M.resolveDiagram(model, diagram);
      const issues = M.validateDiagram(model, d).map(it => ({ diagram: d, node: M.diagramNode(model, d), ...it }));
      return { file: rel, ok: issues.length === 0, issueCount: issues.length, issues };
    }
    const issues = M.validateModel(model);
    return { file: rel, ok: issues.length === 0, issueCount: issues.length, issues };
  }

  /* ----- boxes ----- */

  addBox({ file, diagram, kind = 'func', name, x, y, w, h, note, ref, jtype, sync } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const d = M.resolveDiagram(model, diagram);
    const method = M.methodIn(model, d);
    const dg = model.diagrams[d];
    kind = kind || 'func';
    if (!M.KINDS_OF[method].includes(kind)) {
      throw new Error(`В нотации ${method.toUpperCase()} нельзя создать объект вида «${kind}». Допустимо: ${M.KINDS_OF[method].join(', ')}.`);
    }
    const isJ = kind === 'junction';
    if (!dg.parentBox && kind !== 'func') throw new Error('На контекстной диаграмме A-0 может быть только блок функции (kind: "func").');
    name = String(name ?? '').trim();
    if (!name && !isJ) throw new Error('Укажите название блока (name).');

    const rootEmpty = !dg.parentBox && kind === 'func' && M.boxesOf(model, d).length === 0;
    const [dw, dh] = rootEmpty ? [200, 110] : M.KIND_SIZE[kind];
    const mn = M.KIND_MIN[kind];
    let bw = w !== undefined && w !== null ? Number(w) : dw;
    let bh = h !== undefined && h !== null ? Number(h) : dh;
    if (!(bw > 0) || !(bh > 0)) throw new Error('w и h должны быть положительными числами.');
    bw = Math.round(Math.min(Math.max(bw, mn[0]), M.DA.x1 - M.DA.x0));
    bh = Math.round(Math.min(Math.max(bh, mn[1]), M.DA.y1 - M.DA.y0));
    let pos;
    if (Number.isFinite(x) && Number.isFinite(y)) pos = { x: M.snap5(Number(x)), y: M.snap5(Number(y)) };
    else if (rootEmpty) pos = { x: 400, y: 270 };
    else pos = autoPlace(model, d, bw, bh);
    const bx = M.clamp(pos.x, M.DA.x0, M.DA.x1 - bw), by = M.clamp(pos.y, M.DA.y0, M.DA.y1 - bh);

    if (jtype !== undefined && !isJ) throw new Error('jtype задаётся только для перекрёстка (kind: "junction").');
    if (sync !== undefined && !isJ) throw new Error('sync задаётся только для перекрёстка (kind: "junction").');
    if (jtype !== undefined && !M.JTYPES.includes(jtype)) throw new Error(`jtype должен быть одним из: ${M.JTYPES.join(', ')}.`);
    if (ref !== undefined && ref !== null && (!Number.isInteger(ref) || ref < 1)) throw new Error('ref должен быть целым положительным числом.');

    const id = M.addBox(model, d, name, bx, by, bw, bh, kind);
    const b = model.boxes[id];
    if (note !== undefined && note !== null) b.note = String(note);
    if (isJ) {
      if (jtype !== undefined) b.jtype = jtype;
      b.sync = !!sync && b.jtype !== 'xor';
    }
    if (ref !== undefined && ref !== null) {
      const cls = M.refClass(model, b);
      if (!cls) throw new Error('ref задаётся только для хранилищ, внешних сущностей, перекрёстков, ссылок и работ IDEF3.');
      b.ref = ref;
    }
    this._save(abs, model);
    return { file: rel, saved: true, box: M.boxDetails(model, id), diagram: diagramRef(model, d) };
  }

  updateBox({ file, box, diagram, name, note, x, y, w, h, ref, jtype, sync } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const d = diagram !== undefined && diagram !== null && String(diagram).trim() !== '' ? M.resolveDiagram(model, diagram) : undefined;
    const id = M.resolveBox(model, box, d);
    const b = model.boxes[id];
    const isJ = b.kind === 'junction', fn = M.isFunc(b);
    let changed = false;
    if (name !== undefined) { b.name = String(name ?? '').trim(); changed = true; }
    if (note !== undefined) { b.note = String(note ?? ''); changed = true; }
    if (jtype !== undefined || sync !== undefined) {
      if (!isJ) throw new Error('jtype и sync задаются только для перекрёстка (kind: "junction").');
      if (jtype !== undefined) {
        if (!M.JTYPES.includes(jtype)) throw new Error(`jtype должен быть одним из: ${M.JTYPES.join(', ')}.`);
        b.jtype = jtype; changed = true;
      }
      if (sync !== undefined) { b.sync = !!sync; changed = true; }
      b.sync = b.sync && b.jtype !== 'xor';
    }
    if (ref !== undefined) {
      if (ref === null) throw new Error('ref нельзя сбросить: укажите целое положительное число.');
      if (!Number.isInteger(ref) || ref < 1) throw new Error('ref должен быть целым положительным числом.');
      if (!M.refClass(model, b)) throw new Error('ref задаётся только для хранилищ, внешних сущностей, перекрёстков, ссылок и работ IDEF3.');
      b.ref = ref; changed = true;
    }
    if (w !== undefined || h !== undefined) {
      const mn = M.KIND_MIN[b.kind] || M.KIND_MIN.func;
      const nw = w !== undefined ? Number(w) : b.w, nh = h !== undefined ? Number(h) : b.h;
      if (!(nw > 0) || !(nh > 0)) throw new Error('w и h должны быть положительными числами.');
      b.w = Math.round(Math.min(Math.max(nw, mn[0]), M.DA.x1 - M.DA.x0));
      b.h = Math.round(Math.min(Math.max(nh, mn[1]), M.DA.y1 - M.DA.y0));
      changed = true;
    }
    if (x !== undefined || y !== undefined) {
      const nx = x !== undefined ? Number(x) : b.x, ny = y !== undefined ? Number(y) : b.y;
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new Error('x и y должны быть числами.');
      b.x = M.snap5(nx); b.y = M.snap5(ny); changed = true;
    }
    if (!changed) throw new Error('Нечего менять: укажите name, note, x, y, w, h, ref, jtype или sync.');
    // keep the box on the sheet
    b.x = M.clamp(b.x, M.DA.x0, M.DA.x1 - b.w);
    b.y = M.clamp(b.y, M.DA.y0, M.DA.y1 - b.h);
    this._save(abs, model);
    const out = { file: rel, saved: true, box: M.boxDetails(model, id) };
    if (ref !== undefined) out.conflicts = M.refConflicts(model, b).map(o => o.id);
    return out;
  }

  deleteBox({ file, box, cascade = false } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const id = M.resolveBox(model, box);
    const b = model.boxes[id];
    const num = M.boxNumber(model, id);
    if (M.isFunc(b) && !model.diagrams[b.diagram].parentBox) {
      throw new Error('Контекстный блок A0 удалить нельзя: он описывает всю модель.');
    }
    if (b.child && !cascade) {
      const k = M.countDiagrams(model, b.child);
      throw new Error(`У блока ${num} есть декомпозиция: вместе с ним удалятся ${k} ${M.plural(k, 'диаграмма', 'диаграммы', 'диаграмм')}. Чтобы подтвердить, повторите вызов с cascade: true.`);
    }
    const d = b.diagram;
    const before = { boxes: Object.keys(model.boxes).length, arrows: Object.keys(model.arrows).length, diagrams: Object.keys(model.diagrams).length };
    const removed = M.boxDetails(model, id);
    deleteBoxRec(model, id);
    renumber(model, d);
    this._save(abs, model);
    return {
      file: rel, saved: true, removed,
      removedCounts: {
        boxes: before.boxes - Object.keys(model.boxes).length,
        arrows: before.arrows - Object.keys(model.arrows).length,
        diagrams: before.diagrams - Object.keys(model.diagrams).length,
      },
      diagram: diagramRef(model, d),
    };
  }

  /* ----- decomposition ----- */

  decompose({ file, box, method, names, blocks } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const id = M.resolveBox(model, box);
    const b = model.boxes[id];
    if (!M.isFunc(b)) throw new Error(`Декомпозировать можно только функцию, процесс или работу, а не объект «${b.name}» (${b.kind}).`);
    if (b.child) {
      const d = b.child;
      return {
        file: rel, created: false, saved: false,
        note: `У блока ${M.boxNumber(model, id)} уже есть диаграмма — возвращена она.`,
        diagram: { ...diagramRef(model, d), parentDiagramNode: M.diagramNode(model, b.diagram) },
        boxes: M.funcsOf(model, d).map(x => M.boxDetails(model, x.id)),
        parentArrows: M.parentArrowGroups(model, id),
      };
    }
    const pm = M.methodIn(model, b.diagram);
    const mth = method || pm;
    if (!M.METHODS[mth]) throw new Error(`Неизвестная нотация «${method}». Допустимо: ${Object.keys(M.METHODS).join(', ')}.`);
    if (pm !== 'idef0' && mth !== pm) throw new Error(`Блок на диаграмме ${pm.toUpperCase()} можно разложить только в ту же нотацию (${pm.toUpperCase()}), а не в ${mth.toUpperCase()}.`);
    let list;
    if (names !== undefined && names !== null) {
      if (!Array.isArray(names)) throw new Error('names должен быть массивом строк.');
      list = names.map(s => String(s ?? '').trim());
      if (list.some(s => !s)) throw new Error('Названия блоков в names не должны быть пустыми.');
      if (blocks !== undefined && blocks !== null && blocks !== list.length) throw new Error('Укажите либо names, либо blocks, либо согласуйте их количество.');
    } else {
      const n = blocks === undefined || blocks === null ? 3 : blocks;
      if (!Number.isInteger(n) || n < 0 || n > 12) throw new Error('blocks должен быть целым числом от 0 до 12.');
      const base = { idef0: 'Функция', dfd: 'Процесс', idef3: 'Работа' }[mth];
      list = Array.from({ length: n }, (_, i) => base + ' ' + (i + 1));
    }
    const d = M.addDiagram(model, id, mth);
    const [w, h] = mth === 'idef3' ? [150, 70] : [160, 76];
    const pos = layoutBlocks(list.length, mth, w, h);
    const created = list.map((nm, i) => M.addBox(model, d, nm, pos[i].x, pos[i].y, w, h, 'func'));
    this._save(abs, model);
    return {
      file: rel, saved: true, created: true,
      diagram: { ...diagramRef(model, d), parentDiagramNode: M.diagramNode(model, b.diagram) },
      boxes: created.map(x => M.boxDetails(model, x)),
      parentArrows: M.parentArrowGroups(model, id),
      hint: 'Стрелки родительского блока ждут у краёв листа (parentArrows: code — ICOM-код, arrow — id стрелки родителя). Подключите их концами вида { border: "L", link: "<arrow>" } или { border: "R", link: "<arrow>" }; остальные стрелки рисуйте между блоками. Затем проверьте модель через validate_model.',
    };
  }

  /* ----- arrows ----- */

  addArrow({ file, diagram, label, from, to, style, branch } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const d = diagram !== undefined && diagram !== null && String(diagram).trim() !== ''
      ? M.resolveDiagram(model, diagram)
      : inferDiagram(model, from, to);
    const method = M.methodIn(model, d);
    let br = null;
    if (branch !== undefined && branch !== null && String(branch).trim() !== '') br = M.resolveArrow(model, branch, d);
    let fromArg = from;
    if (fromArg === undefined || fromArg === null) {
      if (!br) throw new Error('Укажите начало стрелки (from) или branch (ветку существующей стрелки).');
      fromArg = clone(model.arrows[br].from);
    }
    if (to === undefined || to === null) throw new Error('Укажите конец стрелки (to).');
    const f = parseEnd(model, d, fromArg, 'from');
    const t = parseEnd(model, d, to, 'to');
    if (f.k === 'border' && t.k === 'border') throw new Error('Стрелка не может соединять два края листа: начните её от блока или завершите на блоке.');
    if (f.k === 'box' && t.k === 'box' && f.box === t.box) throw new Error('Стрелка не может начинаться и заканчиваться на одном и том же блоке.');
    let lab;
    if (label !== undefined && label !== null) lab = String(label).trim();
    else lab = br ? (model.arrows[br].label || '').trim() : '';
    let st = style;
    if (st === undefined || st === null || st === '') {
      const isRef = e => e && e.k === 'box' && model.boxes[e.box] && model.boxes[e.box].kind === 'referent';
      st = method === 'idef3' && (isRef(f) || isRef(t)) ? 'referent' : 'normal';
    }
    if (!M.ARROW_STYLES[method].includes(st)) {
      throw new Error(`Стиль «${style}» недопустим для нотации ${method.toUpperCase()}. Допустимо: ${M.ARROW_STYLES[method].join(', ')}.`);
    }
    if (br) {
      const src = model.arrows[br];
      if (!sameEnd(src.from, f)) {
        throw new Error(`Ветка должна выходить оттуда же, откуда стрелка ${br} (from: ${JSON.stringify(M.endDetails(model, src.from))}). Не указывайте from или повторите его как у ${br}.`);
      }
      if (t.k === 'box') {
        const gk = M.groupKey(model, src);
        const dup = M.arrowsOf(model, d).find(a => M.groupKey(model, a) === gk && a.to.k === 'box' && a.to.box === t.box && a.to.side === t.side);
        if (dup) {
          throw new Error(`Ветка ведёт туда же, куда стрелка ${dup.id} («${dup.label || 'без подписи'}»): блок ${M.boxNumber(model, t.box)}, сторона ${t.side}. Выберите другой блок или сторону.`);
        }
      }
    }
    const id = M.addArrow(model, d, lab, f, t, st);
    if (br && !lab) model.arrows[id].branch = br;
    this._save(abs, model);
    return { file: rel, saved: true, arrow: M.arrowDetails(model, id), diagram: diagramRef(model, d) };
  }

  updateArrow({ file, arrow, diagram, label, style, branch, hide_label } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const d = diagram !== undefined && diagram !== null && String(diagram).trim() !== '' ? M.resolveDiagram(model, diagram) : undefined;
    const id = M.resolveArrow(model, arrow, d);
    const a = model.arrows[id];
    const method = M.methodIn(model, a.diagram);
    let changed = false;
    if (label !== undefined) { a.label = String(label ?? '').trim(); changed = true; }
    if (style !== undefined) {
      if (!M.ARROW_STYLES[method].includes(style)) throw new Error(`Стиль «${style}» недопустим для нотации ${method.toUpperCase()}. Допустимо: ${M.ARROW_STYLES[method].join(', ')}.`);
      a.style = style; changed = true;
    }
    if (hide_label !== undefined) { a.hideLabel = !!hide_label; changed = true; }
    if (branch !== undefined) {
      if (branch === null || String(branch).trim() === '') { delete a.branch; changed = true; }
      else {
        const bid = M.resolveArrow(model, branch, a.diagram);
        if (bid === id) throw new Error('Стрелка не может быть веткой самой себя.');
        let cur = bid, guard = 0;
        while (cur && guard++ < 1000) {
          if (cur === id) throw new Error('Ветка не может образовывать цикл.');
          const x = model.arrows[cur];
          cur = x && x.branch ? x.branch : null;
        }
        a.branch = bid; changed = true;
      }
    }
    if (!changed) throw new Error('Нечего менять: укажите label, style, branch или hide_label.');
    this._save(abs, model);
    return { file: rel, saved: true, arrow: M.arrowDetails(model, id) };
  }

  deleteArrow({ file, arrow, diagram } = {}) {
    const { model, abs, file: rel } = this._load(file);
    const d = diagram !== undefined && diagram !== null && String(diagram).trim() !== '' ? M.resolveDiagram(model, diagram) : undefined;
    const id = M.resolveArrow(model, arrow, d);
    const deleted = M.arrowDetails(model, id);
    const unlinked = Object.values(model.arrows)
      .filter(x => x.id !== id && ((x.from.k === 'border' && x.from.link === id) || (x.to.k === 'border' && x.to.link === id)))
      .map(x => ({ arrow: x.id, diagram: x.diagram, node: M.diagramNode(model, x.diagram) }));
    delete model.arrows[id];
    this._save(abs, model);
    const out = { file: rel, saved: true, deleted };
    if (unlinked.length) out.unlinked = unlinked;
    return out;
  }
}
