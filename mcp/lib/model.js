// Pure model logic for IDEF0 Studio files (.idef0.json).
// It mirrors the rules of src/studio.html (numbering, diagram/box/arrow structure, "issues" checks)
// so models built through the MCP server open and edit cleanly in the Studio.
// No DOM, no I/O here: everything works on plain model objects.

export const FORMAT = 'idef0-studio';
export const VERSION = 1;
export const SW = 1000, SH = 680;
export const DA = { x0: 20, y0: 56, x1: 980, y1: 606 };

export const METHODS = { idef0: 'IDEF0', dfd: 'DFD', idef3: 'IDEF3' };
export const METHOD_RU = { idef0: 'IDEF0 — функциональная модель', dfd: 'DFD — потоки данных', idef3: 'IDEF3 — последовательность работ' };
export const KINDS_OF = { idef0: ['func'], dfd: ['func', 'store', 'external'], idef3: ['func', 'junction', 'referent'] };
export const FUNC_RU = { idef0: 'Блок', dfd: 'Процесс', idef3: 'Работа' };
export const KIND_RU = { store: 'Хранилище данных', external: 'Внешняя сущность', junction: 'Перекрёсток', referent: 'Ссылка' };
export const KIND_PREFIX = { store: 'D', external: 'E', junction: 'J' };
export const KIND_SIZE = { func: [160, 76], store: [150, 40], external: [130, 60], junction: [30, 56], referent: [130, 50] };
export const KIND_MIN = { func: [90, 50], store: [80, 26], external: [70, 36], junction: [16, 28], referent: [60, 30] };
export const JTYPES = ['and', 'or', 'xor'];
export const JSYM = { and: '&', or: 'O', xor: 'X' };
export const ARROW_STYLES = {
  idef0: ['normal'],
  dfd: ['normal', 'bidir'],
  idef3: ['normal', 'relational', 'objflow', 'referent', 'bidir'],
};
export const SIDE_NAME = { L: 'Вход', T: 'Управление', R: 'Выход', B: 'Механизм' };
export const ICOM = { L: 'I', T: 'C', R: 'O', B: 'M' };
export const STATUS = ['working', 'draft', 'recommended', 'publication'];
export const STATUS_RU = { working: 'Рабочая', draft: 'Эскиз', recommended: 'Рекомендовано', publication: 'Публикация' };
export const ABC_DEFAULTS = { show: true, corner: 'cost', symbol: 'р.', placement: 2, decimals: 0, reportDecimals: 2, timeUnit: 'Дни', freqDecimals: 2, durDecimals: 2 };
export const NUM_DEFAULTS = { prefix: 'A', actPrefix: false, persistent: false, actConv: 'single', diaPrefix: true, diaDots: false, storePrefix: false, extPrefix: false };
export const NUM_LEGACY = { actConv: 'diagram', actPrefix: true, storePrefix: true, extPrefix: true };
export const TIME_UNITS = ['Секунды', 'Минуты', 'Часы', 'Дни', 'Недели', 'Месяцы', 'Кварталы', 'Годы'];

/* ---------- small helpers (same as in the Studio) ---------- */
export const idn = id => +String(id).slice(1);
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const snap5 = v => Math.round(v / 5) * 5;
export const r1 = v => Math.round(v * 10) / 10;
export const today = () => new Date().toLocaleDateString('ru-RU');

export function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

// Rough text width in px: only used to shorten names in human-readable messages,
// so an approximation without a canvas is fine.
function approxWidth(t, px, bold) {
  let w = 0;
  for (const ch of String(t)) {
    if (ch === ' ') w += 0.28;
    else if (/[A-ZА-ЯЁ]/.test(ch)) w += 0.66;
    else if (/[a-zа-яё0-9]/.test(ch)) w += 0.55;
    else w += 0.36;
  }
  return w * px * (bold ? 1.04 : 1);
}
export function clipW(s, maxW, px, bold) {
  s = String(s ?? '').replace(/\s+/g, ' ');
  if (approxWidth(s, px, bold) <= maxW) return s;
  while (s.length > 1 && approxWidth(s + '…', px, bold) > maxW) s = s.slice(0, -1);
  return s + '…';
}

/* ---------- model construction ---------- */
export const isFunc = b => !b.kind || b.kind === 'func';

export function emptyModel(name) {
  return {
    format: FORMAT, version: VERSION, name, author: '', status: 'working', created: today(), modified: today(),
    seq: 1, root: null, diagrams: {}, boxes: {}, arrows: {},
    abc: { ...ABC_DEFAULTS }, costCenters: [], numbering: { ...NUM_DEFAULTS },
  };
}
const nid = (m, p) => p + (m.seq++);

// functions first, in their order on the diagram; then the other objects in creation order
export function boxesOf(m, d) {
  return Object.values(m.boxes).filter(b => b.diagram === d)
    .sort((a, b) => (isFunc(a) ? 0 : 1) - (isFunc(b) ? 0 : 1) || a.num - b.num || idn(a.id) - idn(b.id));
}
export const funcsOf = (m, d) => boxesOf(m, d).filter(isFunc);
export function arrowsOf(m, d) {
  return Object.values(m.arrows).filter(a => a.diagram === d).sort((a, b) => idn(a.id) - idn(b.id));
}
export const methodIn = (m, d) => (m.diagrams[d] && m.diagrams[d].method) || 'idef0';

// numbering class: data stores, externals and junctions are numbered across the model, IDEF3 works too (UOW numbers)
export function refClass(m, b) {
  return isFunc(b) ? (methodIn(m, b.diagram) === 'idef3' ? 'uow' : null) : (KIND_PREFIX[b.kind] ? b.kind : null);
}
// next number for a data store, external, junction or IDEF3 work: one more than the largest such number in the model
export function nextRef(m, cls) {
  let mx = 0;
  for (const b of Object.values(m.boxes)) if (b.ref && refClass(m, b) === cls) mx = Math.max(mx, b.ref);
  return mx + 1;
}
// copies of one data store or external entity share their number (ERwin draws the same object several times)
export const isCopyOf = (o, b) => (b.kind === 'store' || b.kind === 'external') && o.kind === b.kind && (o.name || '').trim() === (b.name || '').trim();
// other objects of the same numbering class that hold number v and are not copies of b
export function refConflicts(m, b, v = b.ref) {
  const cls = refClass(m, b);
  if (!cls || !v) return [];
  return Object.values(m.boxes).filter(o => o.id !== b.id && o.ref === v && refClass(m, o) === cls && !isCopyOf(o, b));
}

export function addDiagram(m, parentBox, method = 'idef0') {
  const id = nid(m, 'd');
  m.diagrams[id] = { id, parentBox: parentBox || null, method };
  if (parentBox) m.boxes[parentBox].child = id;
  return id;
}

export function addBox(m, d, name, x, y, w = 160, h = 76, kind = 'func') {
  let n = 0;
  if (kind === 'func') {
    const used = new Set(funcsOf(m, d).map(b => b.num));
    // persistent numbers never reuse a freed number; otherwise take the lowest free one
    if (m.numbering && m.numbering.persistent) n = Math.max(0, ...used) + 1;
    else { n = 1; while (used.has(n)) n++; }
  }
  const id = nid(m, 'b');
  const b = m.boxes[id] = { id, diagram: d, name, x, y, w, h, num: n, child: null, note: '', kind };
  if (kind === 'junction') { b.jtype = 'and'; b.sync = false; }
  if (kind === 'func') Object.assign(b, { costs: {}, freq: 1, dur: 0, override: false });
  const cls = refClass(m, b);
  if (cls) b.ref = nextRef(m, cls);
  return id;
}

export function addArrow(m, d, label, from, to, style = 'normal') {
  const id = nid(m, 'a');
  m.arrows[id] = { id, diagram: d, label: label || '', from, to, lx: null, ly: null, hideLabel: false, style };
  return id;
}

// a new model like Studio's "Новая": context diagram with one block
export function newModel(name, contextName = 'Новая функция') {
  const m = emptyModel(name || 'Новая модель');
  m.root = addDiagram(m, null, 'idef0');
  addBox(m, m.root, contextName, 400, 270, 200, 110, 'func');
  return m;
}

export function isModel(m) {
  return !!(m && m.format === FORMAT && m.diagrams && m.boxes && m.arrows && m.root && m.diagrams[m.root]);
}

export function normalize(m) {
  let max = 0;
  // files saved before costs existed keep their look: no ABC data in the boxes until it is switched on
  m.abc = { ...ABC_DEFAULTS, ...(m.abc ? {} : { show: false }), ...(m.abc || {}) };
  m.numbering = { ...NUM_DEFAULTS, ...(m.numbering ? {} : NUM_LEGACY), ...(m.numbering || {}) };
  m.costCenters = Array.isArray(m.costCenters) ? m.costCenters.filter(c => c && c.id) : [];
  for (const c of m.costCenters) { c.name = c.name || 'Центр затрат'; c.note = c.note || ''; max = Math.max(max, idn(c.id) || 0); }
  for (const k of ['diagrams', 'boxes', 'arrows']) for (const id of Object.keys(m[k])) max = Math.max(max, idn(id) || 0);
  m.seq = Math.max(m.seq || 1, max + 1);
  m.author = m.author || ''; m.status = m.status || 'working'; m.name = m.name || 'Модель';
  for (const dg of Object.values(m.diagrams)) if (!METHODS[dg.method]) dg.method = 'idef0';
  for (const b of Object.values(m.boxes)) {
    b.note = b.note || ''; b.child = b.child && m.diagrams[b.child] ? b.child : null;
    if (!KIND_SIZE[b.kind]) b.kind = 'func';
    if (b.kind === 'func') {
      b.costs = b.costs && typeof b.costs === 'object' ? b.costs : {};
      b.freq = Number.isFinite(b.freq) ? b.freq : 1; b.dur = Number.isFinite(b.dur) ? b.dur : 0; b.override = !!b.override;
    }
    if (b.kind !== 'func') { b.num = 0; b.child = null; }
    if (b.kind === 'junction') { if (!JSYM[b.jtype]) b.jtype = 'and'; b.sync = !!b.sync && b.jtype !== 'xor'; }
  }
  for (const b of Object.values(m.boxes)) { const cls = refClass(m, b); if (cls && !(b.ref > 0)) b.ref = nextRef(m, cls); }
  for (const a of Object.values(m.arrows)) {
    a.label = a.label || ''; if (a.lx === undefined) a.lx = null; if (a.ly === undefined) a.ly = null;
    if (!a.style) a.style = 'normal';
    if (a.branch !== undefined && typeof a.branch !== 'string') delete a.branch;
    for (const e of [a.from, a.to]) if (e && e.at !== undefined && !Number.isFinite(e.at)) delete e.at;
    if (!Number.isFinite(a.lt)) { delete a.lt; delete a.ldx; delete a.ldy; }
    if (a.route && !(Array.isArray(a.route) && a.route.length >= 2 && a.route.every(q => q && Number.isFinite(q.x) && Number.isFinite(q.y)))) delete a.route;
  }
  return m;
}

/* ---------- numbering (same as in the Studio) ---------- */
// position of a diagram in the hierarchy: null for the context diagram, [] for A0, [2] for A2, [2, 1] for A21 …
export function diagramPath(m, d) {
  const dg = m.diagrams[d];
  if (!dg || !dg.parentBox || !m.boxes[dg.parentBox]) return null;
  return boxPath(m, dg.parentBox) || [];
}
export function boxPath(m, id) {
  const b = m.boxes[id];
  if (!b) return null;
  const dp = diagramPath(m, b.diagram);
  return dp === null ? null : [...dp, b.num];
}
const joinPath = (m, p) => p.length ? p.join(m.numbering.diaDots ? '.' : '') : '0';
const diaPre = m => m.numbering.diaPrefix ? m.numbering.prefix : '';
// node numbers (diagram numbering): A-0, A0, A2, A21 or A2.1, with or without the prefix
export function diagramNode(m, d) {
  const dp = diagramPath(m, d);
  return diaPre(m) + (dp === null ? '-0' : joinPath(m, dp));
}
export function boxNumber(m, id) {
  const b = m.boxes[id];
  if (!b) return '';
  const nb = m.numbering;
  if (!isFunc(b)) {
    if (b.kind === 'junction') return 'J' + b.ref;
    if (b.kind === 'store') return (nb.storePrefix ? 'D' : '') + (b.ref || '');
    if (b.kind === 'external') return (nb.extPrefix ? 'E' : '') + (b.ref || '');
    return '';
  }
  const bp = boxPath(m, id);
  return diaPre(m) + (bp === null ? '0' : joinPath(m, bp));
}
// the number drawn in the box corner (activity numbering): 1, 2, 3 · diagram format (21 or 2.1) · none; optional prefix
export function boxLabel(m, b) {
  const nb = m.numbering;
  if (!isFunc(b) || nb.actConv === 'none') return isFunc(b) ? '' : boxNumber(m, b.id);
  const bp = boxPath(m, b.id);
  const n = bp === null ? '0' : nb.actConv === 'diagram' ? joinPath(m, bp) : String(b.num);
  return (nb.actPrefix ? nb.prefix : '') + n;
}
// how a box is called in messages: «блок A1», «хранилище D2 „Заказы“», «ссылка „Прайс“»
export function boxRef(m, id, acc = false) {
  const b = m.boxes[id];
  if (!b) return '';
  if (isFunc(b)) return `${FUNC_RU[methodIn(m, b.diagram)].toLowerCase()} ${boxNumber(m, id)}`;
  const nm = b.kind === 'junction' ? '' : ` «${clipW(b.name || 'без названия', 160, 12)}»`;
  const short = (acc ? { store: 'хранилище', external: 'внешнюю сущность', junction: 'перекрёсток', referent: 'ссылку' }
    : { store: 'хранилище', external: 'внешняя сущность', junction: 'перекрёсток', referent: 'ссылка' })[b.kind];
  return `${short}${boxNumber(m, id) ? ' ' + boxNumber(m, id) : ''}${nm}`;
}
export function diagramTitle(m, d) {
  const dg = m.diagrams[d];
  if (!dg) return '';
  if (!dg.parentBox) { const b = funcsOf(m, d)[0]; return b ? b.name : m.name; }
  return m.boxes[dg.parentBox] ? m.boxes[dg.parentBox].name : '';
}
export function diagramOrder(m) {
  const out = [];
  const walk = d => { out.push(d); for (const b of boxesOf(m, d)) if (b.child) walk(b.child); };
  walk(m.root); return out;
}
export function countDiagrams(m, d) {
  let n = 1;
  for (const b of boxesOf(m, d)) if (b.child) n += countDiagrams(m, b.child);
  return n;
}

/* ---------- lookups by id / node number / name ---------- */
export function resolveDiagram(m, ref) {
  if (ref === undefined || ref === null || String(ref).trim() === '') return m.root;
  const s = String(ref).trim();
  if (m.diagrams[s]) return s;
  const norm = s.toLowerCase().replace(/\s+/g, '');
  for (const d of diagramOrder(m)) {
    const node = diagramNode(m, d).toLowerCase();
    const bare = m.numbering.diaPrefix && node.startsWith(m.numbering.prefix.toLowerCase()) ? node.slice(m.numbering.prefix.length) : node;
    if (norm === node || norm === bare) return d;
  }
  const list = diagramOrder(m).map(d => `${diagramNode(m, d)} (${d}, «${diagramTitle(m, d)}»)`).join('; ');
  throw new Error(`Диаграмма «${ref}» не найдена. Есть: ${list}.`);
}

export function resolveBox(m, ref, diagram) {
  if (ref === undefined || ref === null || String(ref).trim() === '') throw new Error('Не указан блок (box).');
  const s = String(ref).trim();
  if (m.boxes[s]) {
    if (diagram && m.boxes[s].diagram !== diagram) {
      throw new Error(`Блок ${s} находится на диаграмме ${diagramNode(m, m.boxes[s].diagram)}, а не на ${diagramNode(m, diagram)}.`);
    }
    return s;
  }
  const scope = diagram ? boxesOf(m, diagram) : Object.values(m.boxes);
  const norm = s.toLowerCase();
  const ids = new Set();
  for (const b of scope) {
    const num = String(boxNumber(m, b.id)).toLowerCase();
    const lab = String(boxLabel(m, b)).toLowerCase();
    const name = String(b.name || '').trim().toLowerCase();
    let hit = norm === num || (lab && norm === lab) || (name && norm === name);
    if (!hit && diagram && isFunc(b) && /^\d+$/.test(norm) && b.num === Number(norm)) hit = true;
    if (hit) ids.add(b.id);
  }
  if (ids.size === 1) return [...ids][0];
  if (ids.size > 1) throw new Error(`Ссылка «${ref}» неоднозначна: подходят блоки ${[...ids].join(', ')}. Укажите id блока.`);
  const where = diagram ? ` на диаграмме ${diagramNode(m, diagram)}` : '';
  throw new Error(`Блок «${ref}» не найден${where}.`);
}

export function resolveArrow(m, ref, diagram) {
  if (ref === undefined || ref === null || String(ref).trim() === '') throw new Error('Не указана стрелка (arrow).');
  const s = String(ref).trim();
  if (m.arrows[s]) {
    if (diagram && m.arrows[s].diagram !== diagram) {
      throw new Error(`Стрелка ${s} находится на диаграмме ${diagramNode(m, m.arrows[s].diagram)}, а не на ${diagramNode(m, diagram)}.`);
    }
    return s;
  }
  const scope = diagram ? arrowsOf(m, diagram) : Object.values(m.arrows);
  const norm = s.toLowerCase();
  const byLabel = scope.filter(a => (a.label || '').trim() && (a.label || '').trim().toLowerCase() === norm);
  if (byLabel.length === 1) return byLabel[0].id;
  if (byLabel.length > 1) throw new Error(`Стрелка «${ref}» неоднозначна: подходят ${byLabel.map(a => a.id).join(', ')}. Укажите id стрелки.`);
  throw new Error(`Стрелка «${ref}» не найдена${diagram ? ' на диаграмме ' + diagramNode(m, diagram) : ''}.`);
}

/* ---------- arrow grouping (structural part of the Studio's geometry) ---------- */
export function groupKey(m, a, depth = 0) {
  const l = (a.label || '').trim().toLowerCase();
  if (l) return 'l:' + l;
  const src = a.branch && depth < 20 && m.arrows[a.branch];
  return src && src.diagram === a.diagram ? groupKey(m, src, depth + 1) : 'a:' + a.id;
}

// For every box side: the ordered list of port groups. Arrows with the same label on one side share a port (fork / join).
export function sideGroups(m, d) {
  const res = new Map();
  for (const b of boxesOf(m, d)) res.set(b.id, { L: [], T: [], R: [], B: [] });
  for (const a of arrowsOf(m, d)) {
    for (const end of ['from', 'to']) {
      const e = a[end];
      if (!e || e.k !== 'box') continue;
      const sides = res.get(e.box);
      if (!sides || !sides[e.side]) continue;
      const list = sides[e.side], key = groupKey(m, a);
      let g = list.find(x => x.key === key);
      if (!g) { g = { key, items: [], sortv: 0, order: idn(a.id) }; list.push(g); }
      g.items.push({ a, end });
    }
  }
  for (const [bid, sides] of res) {
    const b = m.boxes[bid];
    for (const s of 'LTRB') {
      for (const g of sides[s]) {
        let sum = 0;
        for (const it of g.items) {
          const o = it.a[it.end === 'from' ? 'to' : 'from'];
          const ob = o.k === 'box' && m.boxes[o.box] ? m.boxes[o.box] : b;
          sum += (s === 'L' || s === 'R') ? ob.y + ob.h / 2 : ob.x + ob.w / 2;
        }
        g.sortv = sum / g.items.length;
      }
      sides[s].sort((p, q) => p.sortv - q.sortv || p.order - q.order);
    }
  }
  return res;
}

// Arrow groups on the sides of the parent box: the ICOM codes the child diagram will show as stubs.
// Returns [] for the context diagram (no parent box).
export function parentArrowGroups(m, boxId) {
  const b = m.boxes[boxId];
  if (!b) return [];
  const pg = sideGroups(m, b.diagram).get(boxId);
  const out = [];
  for (const s of 'LTRB') pg[s].forEach((g, i) => {
    out.push({
      code: ICOM[s] + (i + 1), side: s, label: g.items[0].a.label || '',
      arrow: g.items[0].a.id, arrows: g.items.map(it => it.a.id),
    });
  });
  return out;
}

// Structural part of computeGeom: parent arrow links, border items (tunnels, local) and missing stubs.
export function borderInfo(m, d) {
  const arrows = arrowsOf(m, d);
  const dg = m.diagrams[d];
  let parent = null;
  if (dg.parentBox && m.boxes[dg.parentBox]) {
    const pb = m.boxes[dg.parentBox];
    const pg = sideGroups(m, pb.diagram).get(pb.id);
    parent = { box: pb, groups: pg, info: new Map() };
    for (const s of 'LTRB') pg[s].forEach((g, i) => { for (const it of g.items) parent.info.set(it.a.id, { side: s, i, code: ICOM[s] + (i + 1) }); });
  }
  const anySide = methodIn(m, d) !== 'idef0';
  const linkInfo = e => {
    if (!parent || !e.link) return null;
    const li = parent.info.get(e.link);
    return li && (li.side === e.side || anySide) ? li : null;
  };
  const bmap = new Map(), items = [];
  for (const a of arrows) {
    for (const end of ['from', 'to']) {
      const e = a[end];
      if (!e || e.k !== 'border') continue;
      const li = linkInfo(e);
      const key = li ? `p:${li.side}:${li.i}` : `u:${e.side}:${groupKey(m, a)}`;
      let it = bmap.get(key);
      if (!it) {
        it = { key, side: e.side, code: li ? li.code : null, tunnel: !!parent && !li && !anySide, ends: [] };
        bmap.set(key, it); items.push(it);
      }
      it.ends.push({ a, end });
      // a local arrow belongs to this diagram only: square brackets instead of a tunnel, no warning
      if (e.local && parent && !li) { it.local = true; it.tunnel = false; }
    }
  }
  const stubs = [];
  if (parent) {
    for (const s of 'LTRB') {
      parent.groups[s].forEach((g, i) => {
        const key = `p:${s}:${i}`;
        if (bmap.has(key)) return;
        const rep = g.items[0].a;
        stubs.push({ key, side: s, code: ICOM[s] + (i + 1), link: rep.id, label: rep.label, arrows: g.items.map(it => it.a.id) });
      });
    }
  }
  return { parent, items, stubs, anySide };
}

/* ---------- validation: mirrors issues() of the Studio ---------- */
function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : s; }

// «у кого» this number is: работы «…», хранилища D2 «…», внешней сущности E1 «…», перекрёстка J1
function refOwner(m, o) {
  if (isFunc(o)) return `работы «${clipW(o.name || 'без названия', 140, 12)}»`;
  return boxRef(m, o.id).replace(/^\S+/, w => ({ хранилище: 'хранилища', внешняя: 'внешней', перекрёсток: 'перекрёстка', ссылка: 'ссылки' }[w] || w)).replace(/^внешней сущность/, 'внешней сущности');
}

// Returns [{ message, target?: { type: 'box' | 'arrow', id } }] for one diagram.
export function validateDiagram(m, d) {
  const out = [];
  const dg = m.diagrams[d];
  if (!dg) return out;
  const method = methodIn(m, d);
  const boxes = boxesOf(m, d);
  const fs = boxes.filter(isFunc);
  const arrows = arrowsOf(m, d);
  const groups = sideGroups(m, d);
  const struct = borderInfo(m, d);
  const selB = b => ({ type: 'box', id: b.id });

  if (dg.parentBox && !fs.length) {
    out.push({ message: `Диаграмма пуста. Поставьте ${method === 'idef0' ? 'блоки инструментом «Блок»' : method === 'dfd' ? 'процессы инструментом «Процесс»' : 'работы инструментом «Работа»'}.` });
  }
  if (method === 'idef0') {
    if (dg.parentBox && fs.length && (fs.length < 3 || fs.length > 6)) {
      out.push({ message: `На диаграмме ${fs.length} ${plural(fs.length, 'блок', 'блока', 'блоков')}. IDEF0 рекомендует от 3 до 6.` });
    }
    for (const b of fs) {
      const s = groups.get(b.id), num = boxNumber(m, b.id);
      if (!s.R.length) out.push({ message: `У блока ${num} нет выхода.`, target: selB(b) });
      if (!s.T.length) out.push({ message: `У блока ${num} нет управления.`, target: selB(b) });
    }
    for (const a of arrows) if (!(a.label || '').trim()) out.push({ message: 'Стрелка без подписи.', target: { type: 'arrow', id: a.id } });
  } else {
    // incoming and outgoing arrows per box; a bidirectional arrow counts both ways
    const flow = new Map(boxes.map(b => [b.id, { in: 0, out: 0, any: 0 }]));
    const ordered = a => method !== 'idef3' || !['relational', 'referent'].includes(a.style);
    for (const a of arrows) {
      const f = a.from.k === 'box' && flow.get(a.from.box), t = a.to.k === 'box' && flow.get(a.to.box);
      if (f) { f.any++; if (ordered(a)) { f.out++; if (a.style === 'bidir') f.in++; } }
      if (t) { t.any++; if (ordered(a)) { t.in++; if (a.style === 'bidir') t.out++; } }
    }
    for (const b of boxes) {
      const c = flow.get(b.id), nm = boxRef(m, b.id);
      if (method === 'dfd') {
        if (isFunc(b)) {
          if (!c.in) out.push({ message: `У процесса ${boxNumber(m, b.id)} нет входящих потоков.`, target: selB(b) });
          if (!c.out) out.push({ message: `У процесса ${boxNumber(m, b.id)} нет исходящих потоков.`, target: selB(b) });
        } else if (!c.any) out.push({ message: `${cap(nm)}: нет ни одного потока.`, target: selB(b) });
      } else if (isFunc(b)) {
        if (!c.any && dg.parentBox) out.push({ message: `Работа ${b.ref || b.num} не связана с другими.`, target: selB(b) });
      } else if (b.kind === 'junction') {
        if (!((c.in === 1 && c.out >= 2) || (c.in >= 2 && c.out === 1))) {
          out.push({ message: `Перекрёсток ${boxNumber(m, b.id)} должен либо разветвлять (1 вход, 2 и больше выходов), либо сливать связи (2 и больше входов, 1 выход). Сейчас входов ${c.in}, выходов ${c.out}.`, target: selB(b) });
        }
      } else if (!c.any) out.push({ message: `${cap(nm)}: нет ни одной связи.`, target: selB(b) });
    }
    for (const a of arrows) {
      const ends = [a.from, a.to].map(e => e.k === 'box' ? m.boxes[e.box] : null);
      if (method === 'dfd') {
        if (ends[0] && ends[1] && !isFunc(ends[0]) && !isFunc(ends[1])) {
          out.push({ message: `Поток «${a.label || 'без подписи'}» соединяет ${boxRef(m, ends[0].id, true)} и ${boxRef(m, ends[1].id, true)} напрямую. В DFD данные проходят через процесс.`, target: { type: 'arrow', id: a.id } });
        }
        if (!(a.label || '').trim()) out.push({ message: 'Поток без подписи.', target: { type: 'arrow', id: a.id } });
      }
    }
  }
  for (const b of boxes) {
    const others = refConflicts(m, b);
    if (!others.length) continue;
    const o = others[0], what = isFunc(b) ? `Номер работы ${b.ref}` : `Номер ${boxNumber(m, b.id)}`;
    const where = refOwner(m, o);
    out.push({ message: `${what} повторяется: он же у ${where}${o.diagram === b.diagram ? ' на этой диаграмме' : ' на диаграмме ' + diagramNode(m, o.diagram)}.`, target: selB(b) });
  }
  if (method !== 'idef0') return out;
  for (const s of struct.stubs) out.push({ message: `Стрелка ${s.code} «${s.label || 'без подписи'}» с родительской диаграммы не подключена.` });
  for (const it of struct.items) {
    if (it.tunnel) out.push({ message: `Стрелка «${it.ends[0].a.label || 'без подписи'}» не связана с родительской диаграммой (отмечена скобками [ ]).`, target: { type: 'arrow', id: it.ends[0].a.id } });
  }
  return out;
}

export function validateModel(m) {
  const out = [];
  for (const d of diagramOrder(m)) {
    for (const it of validateDiagram(m, d)) out.push({ diagram: d, node: diagramNode(m, d), ...it });
  }
  return out;
}

/* ---------- serializable views ---------- */
export function boxDetails(m, id) {
  const b = m.boxes[id];
  const out = {
    id: b.id, kind: b.kind || 'func', name: b.name || '', diagram: b.diagram,
    num: b.num, number: boxNumber(m, id), label: boxLabel(m, b),
    x: b.x, y: b.y, w: b.w, h: b.h, note: b.note || '', ref: b.ref ?? null,
    child: b.child || null, childNode: b.child && m.diagrams[b.child] ? diagramNode(m, b.child) : null,
  };
  if (b.kind === 'junction') { out.jtype = b.jtype; out.sync = !!b.sync; }
  if (isFunc(b)) { out.freq = b.freq; out.dur = b.dur; out.override = !!b.override; out.costs = b.costs || {}; }
  return out;
}

export function endDetails(m, e) {
  if (!e) return null;
  if (e.k === 'box') {
    const out = { type: 'box', box: e.box, boxNumber: boxNumber(m, e.box), side: e.side };
    if (Number.isFinite(e.at)) out.at = e.at;
    return out;
  }
  const out = { type: 'border', side: e.side, link: e.link || null };
  if (e.local) out.local = true;
  if (Number.isFinite(e.at)) out.at = e.at;
  return out;
}

export function arrowDetails(m, id) {
  const a = m.arrows[id];
  const out = {
    id: a.id, diagram: a.diagram, label: a.label || '',
    from: endDetails(m, a.from), to: endDetails(m, a.to),
    style: a.style || 'normal', branch: a.branch || null, hideLabel: !!a.hideLabel,
  };
  return out;
}

export function diagramDetails(m, d) {
  const dg = m.diagrams[d];
  const pBox = dg.parentBox ? m.boxes[dg.parentBox] : null;
  return {
    id: d, node: diagramNode(m, d), title: diagramTitle(m, d), method: methodIn(m, d),
    isRoot: !dg.parentBox,
    parentBox: dg.parentBox || null,
    parentDiagram: pBox ? pBox.diagram : null,
    parentDiagramNode: pBox ? diagramNode(m, pBox.diagram) : null,
    boxes: boxesOf(m, d).map(b => boxDetails(m, b.id)),
    arrows: arrowsOf(m, d).map(a => arrowDetails(m, a.id)),
    issues: validateDiagram(m, d),
  };
}

export function modelSummary(m) {
  return {
    format: m.format, version: m.version, name: m.name, author: m.author || '', status: m.status || 'working',
    created: m.created, modified: m.modified,
    root: { id: m.root, node: diagramNode(m, m.root) },
    numbering: { ...m.numbering },
    diagrams: diagramOrder(m).map(d => {
      const dg = m.diagrams[d];
      const pBox = dg.parentBox ? m.boxes[dg.parentBox] : null;
      return {
        id: d, node: diagramNode(m, d), title: diagramTitle(m, d), method: methodIn(m, d),
        parentBox: dg.parentBox || null, parentNode: pBox ? diagramNode(m, pBox.diagram) : null,
        boxCount: boxesOf(m, d).length, arrowCount: arrowsOf(m, d).length,
        issueCount: validateDiagram(m, d).length,
        functions: funcsOf(m, d).map(b => ({
          id: b.id, number: boxNumber(m, b.id), label: boxLabel(m, b), name: b.name,
          child: b.child || null, childNode: b.child && m.diagrams[b.child] ? diagramNode(m, b.child) : null,
        })),
      };
    }),
  };
}
