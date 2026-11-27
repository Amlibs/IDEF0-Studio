'use strict';
// Import of ERwin Process Modeler XML (File > Save As > XML, or the output of bp1-to-xml) into an IDEF0 Studio model.
// ERwin keeps arrows as polylines that may branch and join at nodes; the Studio keeps one arrow per
// source -> target pair and lays the lines out itself, so every path through the branch nodes becomes one arrow.

// ---------------------------------------------------------------- minimal XML reader

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENT[e] ?? m;
});

function parseXml(text) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) { top.text += m[1]; continue; }
    if (m[6] !== undefined) { top.text += unescapeXml(m[6]); continue; }
    if (!m[3]) continue;
    const tag = m[3].replace(/^.*:/, '');
    if (m[2] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    m[4].replace(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, k, a, b) => { attrs[k.replace(/^.*:/, '')] = unescapeXml(a ?? b); return ''; });
    const node = { tag, attrs, children: [], text: '' };
    top.children.push(node);
    if (m[5] !== '/') stack.push(node);
  }
  return root;
}

const kids = (n, tag) => n.children.filter((c) => c.tag === tag);
const kid = (n, tag) => n.children.find((c) => c.tag === tag);
const groupItems = (n, tag) => kids(n, tag + '_Groups').flatMap((g) => kids(g, tag));
const propsOf = (n) => n.children.find((c) => c.tag.endsWith('Props'));
function prop(n, name, member) {
  const p = propsOf(n);
  if (!p) return '';
  const c = p.children.find((x) => x.tag === name && (member === undefined || x.attrs.member_name === member || x.attrs.index === String(member)));
  return c ? c.text : '';
}
const num = (s, d = 0) => { const v = parseFloat(String(s).replace(',', '.')); return Number.isFinite(v) ? v : d; }; // ERwin writes decimals with the locale's comma

// ---------------------------------------------------------------- import

const DA = { x0: 20, y0: 56, x1: 980, y1: 606 }; // Studio drawing area
const STATUS = { WORKING: 'working', DRAFT: 'draft', RECOMMENDED: 'recommended', PUBLICATION: 'publication' };
// junction type from PMJunctionBoxTypeString, or from PMBoxType (7 AND, 8 AND sync, 9 OR, 10 OR sync, 11 XOR)
function junctionType(str, boxType) {
  const t = (str || '').toUpperCase();
  if (t.includes('XOR') || boxType === 11) return { jtype: 'xor', sync: false };
  const sync = /(^|[^A])SYNCHRONOUS/.test(t) || boxType === 8 || boxType === 10;
  if (t.includes('AND') || boxType === 7 || boxType === 8) return { jtype: 'and', sync };
  return { jtype: 'or', sync };
}
const KIND = { PMActivity: 'func', PMJunction: 'junction', PMReferent: 'referent', PMDataStore: 'store', PMExternal: 'external' };
const METHOD = { 0: 'idef0', 1: 'dfd', 2: 'idef3' };
// PMArrowDrawingStyleFlag: 0 precedence, 1 relational, 2 object flow, 3 bidirectional, 4 referent
const STYLE = { 0: 'normal', 1: 'relational', 2: 'objflow', 3: 'bidir', 4: 'referent' };
const STYLES_OF = { idef0: ['normal'], dfd: ['normal', 'bidir'], idef3: ['normal', 'relational', 'objflow', 'bidir', 'referent'] };
const MIN_SIZE = { func: [70, 40], store: [60, 22], external: [50, 26], junction: [14, 24], referent: [50, 24] };

function erwinXmlToStudio(xmlText) {
  const doc = parseXml(xmlText.replace(/^﻿/, '').replace(/\r\n?/g, '\n'));
  const pm = kid(kid(doc, 'ProcessModeler') || doc, 'PMModel');
  if (!pm) throw new Error('это не XML-файл ERwin Process Modeler');
  const warnings = [];
  const byId = new Map();
  (function index(n) { if (n.attrs.id) byId.set(n.attrs.id, n); n.children.forEach(index); })(pm);

  // model objects shown in boxes
  const objects = new Map();
  for (const tag of ['PMActivity', 'PMJunction', 'PMReferent', 'PMDataStore', 'PMExternal']) {
    for (const o of groupItems(pm, tag)) {
      const ob = { tag, kind: KIND[tag], name: prop(o, 'Name'), note: prop(o, 'PMDefinitionString') };
      if (tag === 'PMActivity') {
        // ABC: frequency, duration, the override flag (0x40) and the costs per cost center
        Object.assign(ob, { freq: num(prop(o, 'PMFrequency'), 1), dur: num(prop(o, 'PMDuration'), 0), override: (num(prop(o, 'PMOverrideCostsFlag')) & 0x40) !== 0 });
        ob.rawCosts = groupItems(o, 'PMActivityCost').map((c) => ({ cc: prop(c, 'PMCostCenterRef'), cost: num(prop(c, 'PMCost')) }));
      }
      if (tag === 'PMJunction') Object.assign(ob, { name: '', ref: num(prop(o, 'PMJunctionBoxNumber')) || null }, junctionType(prop(o, 'PMJunctionBoxTypeString'), num(prop(o, 'PMBoxType'))));
      if (tag === 'PMDataStore') ob.ref = num(prop(o, 'PMDatastoreNumber')) || null;
      if (tag === 'PMExternal') ob.ref = num(prop(o, 'PMExternalNumber')) || null;
      objects.set(o.attrs.id, ob);
    }
  }
  const arrowName = (id) => { const a = byId.get(id); return a ? prop(a, 'Name') : ''; };

  // diagrams and their parent boxes
  const diagrams = groupItems(pm, 'PMDiagram').map((d) => ({
    node: d, id: d.attrs.id, name: prop(d, 'Name'),
    decompOf: prop(d, 'PMDecompositionOfRef'), parent: prop(d, 'PMParentDiagramRef'),
    method: num(prop(d, 'PMMethodologyCode')),
    area: { x: num(prop(d, 'PMActiveAreaDimension', 'x'), 1109), y: num(prop(d, 'PMActiveAreaDimension', 'y'), 615) },
    borders: { [prop(d, 'PMLeftRef')]: 'left', [prop(d, 'PMTopRef')]: 'top', [prop(d, 'PMRightRef')]: 'right', [prop(d, 'PMBottomRef')]: 'bottom' },
    boxes: groupItems(d, 'PMBox'),
  }));
  if (!diagrams.length) throw new Error('в файле нет диаграмм');
  const boxHome = new Map();
  for (const g of diagrams) for (const b of g.boxes) boxHome.set(b.attrs.id, g);
  let root = diagrams.find((g) => boxHome.get(g.decompOf) === g) || diagrams.find((g) => g.parent === g.id) || diagrams[0];

  // ---- Studio model skeleton
  const pad = (n) => String(n).padStart(2, '0');
  const created = (() => {
    const y = num(prop(pm, 'PMCreatedDate', 'y')), mo = num(prop(pm, 'PMCreatedDate', 'm')), dd = num(prop(pm, 'PMCreatedDate', 'd'));
    return y ? `${pad(dd)}.${pad(mo)}.${y}` : new Date().toLocaleDateString('ru-RU');
  })();
  const sm = {
    format: 'idef0-studio', version: 1, name: prop(pm, 'Name') || 'Модель из ERwin', author: prop(pm, 'PMAuthor'),
    status: STATUS[(prop(pm, 'PMStatusString') || '').toUpperCase()] || 'working',
    created, modified: new Date().toLocaleDateString('ru-RU'), seq: 1, root: null, diagrams: {}, boxes: {}, arrows: {},
  };
  const nid = (p) => p + (sm.seq++);

  // ABC units and cost centers
  const TIME_RU = { SECONDS: 'Секунды', MINUTES: 'Минуты', HOURS: 'Часы', DAYS: 'Дни', WEEKS: 'Недели', MONTHS: 'Месяцы', QUARTERS: 'Кварталы', YEARS: 'Годы' };
  const tu = prop(pm, 'PMTimeUnit').trim();
  sm.abc = {
    show: true, corner: ['cost', 'freq', 'dur'][num(prop(pm, 'PMActBoxCornerDisplayType'))] || 'cost',
    symbol: prop(pm, 'PMCurrencySymbol') || 'р.', placement: [1, 2, 3, 4].includes(num(prop(pm, 'PMCurrencyPlacement'))) ? num(prop(pm, 'PMCurrencyPlacement')) : 2,
    // PMCostDecimalPlaces packs the decimals in diagrams (upper 4 bits) and in reports (lower 4 bits)
    decimals: (num(prop(pm, 'PMCostDecimalPlaces')) >> 4) & 15, reportDecimals: num(prop(pm, 'PMCostDecimalPlaces')) & 15,
    timeUnit: TIME_RU[tu.toUpperCase()] || tu || 'Дни',
    freqDecimals: num(prop(pm, 'PMFrequencyDecimalPlaces'), 2), durDecimals: num(prop(pm, 'PMDurationDecimalPlaces'), 2),
  };
  // numbering (Model Properties › Numbering)
  const flag = (k) => num(prop(pm, k)) !== 0;
  sm.numbering = {
    prefix: prop(pm, 'PMPrefix') || 'A', actPrefix: flag('PMShowActivityPrefixFlag'), persistent: flag('PMNoAutoRenumberFlag'),
    actConv: ['single', 'diagram', 'none'][num(prop(pm, 'PMActivityNumberConventionFlag'))] || 'single',
    diaPrefix: prop(pm, 'PMShowDiagramPrefixFlag') === '' ? true : flag('PMShowDiagramPrefixFlag'),
    diaDots: num(prop(pm, 'PMDiagramNumberConventionFlag')) === 1,
    storePrefix: flag('PMShowDatastorePrefixFlag'), extPrefix: flag('PMShowExternalPrefixFlag'),
  };
  sm.costCenters = [];
  const ccOf = new Map(); // ERwin cost center id -> Studio id
  for (const c of groupItems(pm, 'PMCostCenter')) {
    const id = nid('c');
    ccOf.set(c.attrs.id, id);
    sm.costCenters.push({ id, name: prop(c, 'Name') || 'Центр затрат', note: prop(c, 'PMDefinitionString') });
  }

  const studioBoxOf = new Map(); // ERwin box id -> Studio box id
  const studioDiagramOf = new Map(); // ERwin diagram id -> Studio diagram id
  const otherMethods = [];
  let skipped = 0;

  const queue = [{ g: root, parentBox: null }];
  const seen = new Set();
  while (queue.length) {
    const { g, parentBox } = queue.shift();
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    const did = nid('d');
    const method = METHOD[g.method] || 'idef3';
    // ERwin shows ICOM codes for the whole model (Display › ICOM codes); the Studio keeps the switch per diagram
    sm.diagrams[did] = { id: did, parentBox, method, hideCodes: num(prop(pm, 'PMShowICOMCodeFlag')) === 0 };
    if (parentBox) sm.boxes[parentBox].child = did;
    else sm.root = did;
    studioDiagramOf.set(g.id, did);
    if (!METHOD[g.method]) otherMethods.push(`«${(g.name || 'без названия').replace(/\s+/g, ' ').trim()}»`);

    // geometry: the ERwin drawing frame is mapped onto the Studio drawing area, keeping proportions
    const fx0 = 20, fy0 = 20, fx1 = g.area.x - 24, fy1 = g.area.y - 25;
    const s = Math.min((DA.x1 - DA.x0) / (fx1 - fx0), (DA.y1 - DA.y0) / (fy1 - fy0));
    const ox = DA.x0 + ((DA.x1 - DA.x0) - (fx1 - fx0) * s) / 2, oy = DA.y0 + ((DA.y1 - DA.y0) - (fy1 - fy0) * s) / 2;
    const tx = (x) => Math.round(ox + (x - fx0) * s), ty = (y) => Math.round(oy + (y - fy0) * s);

    // boxes, numbered in ERwin order
    const boxes = g.boxes.map((b) => ({
      b, l: num(prop(b, 'PMBoxCoordinates', 'left')), t: num(prop(b, 'PMBoxCoordinates', 'top')),
      r: num(prop(b, 'PMBoxCoordinates', 'right')), btm: num(prop(b, 'PMBoxCoordinates', 'bottom')),
      order: num(prop(b, 'PMPersistentBoxNumber') || prop(b, 'PMUowIdNumber'), 999),
      uow: num(prop(b, 'PMUowIdNumber')) || null,
      obj: objects.get(prop(b, 'PMActivityRef')) || { tag: 'PMActivity', kind: 'func', name: '', note: '' },
    }));
    // a context diagram has one function; DFD and IDEF3 context diagrams may also hold other objects
    const funcs = boxes.filter((x) => x.obj.kind === 'func');
    if (!parentBox && funcs.length > 1) {
      warnings.push('На контекстной диаграмме ERwin больше одной функции; в Студии оставлена первая.');
      funcs.sort((a, b) => a.order - b.order || a.l - b.l).slice(1).forEach((x) => boxes.splice(boxes.indexOf(x), 1));
    }
    const erRect = new Map(); // ERwin box id -> its rectangle in ERwin coordinates
    let fn = 0;
    boxes.sort((a, b) => (a.obj.kind === 'func' ? 0 : 1) - (b.obj.kind === 'func' ? 0 : 1) || a.order - b.order || a.l - b.l).forEach((x) => {
      const bid = nid('b'), kind = x.obj.kind, mn = MIN_SIZE[kind];
      const w = Math.max(mn[0], tx(x.r) - tx(x.l)), h = Math.max(mn[1], ty(x.btm) - ty(x.t));
      const bx = Math.min(Math.max(tx(x.l), DA.x0 + 4), DA.x1 - 4 - w), by = Math.min(Math.max(ty(x.t), DA.y0 + 4), DA.y1 - 4 - h);
      const sb = sm.boxes[bid] = { id: bid, diagram: did, name: x.obj.name, x: bx, y: by, w, h, num: kind === 'func' ? ++fn : 0, child: null, note: x.obj.note || '', kind };
      if (kind === 'junction') { sb.jtype = x.obj.jtype; sb.sync = x.obj.sync; }
      if (x.obj.ref) sb.ref = x.obj.ref;
      if (kind === 'func') {
        Object.assign(sb, { freq: x.obj.freq ?? 1, dur: x.obj.dur ?? 0, override: !!x.obj.override, costs: {} });
        for (const c of x.obj.rawCosts || []) if (ccOf.has(c.cc) && c.cost) sb.costs[ccOf.get(c.cc)] = (sb.costs[ccOf.get(c.cc)] || 0) + c.cost;
      }
      if (kind === 'func' && method === 'idef3' && x.uow) sb.ref = x.uow;
      studioBoxOf.set(x.b.attrs.id, bid);
      erRect.set(x.b.attrs.id, x);
    });

    // arrows: walk every path from a box or border through branch nodes to a box or border
    const segs = [];
    for (const lab of groupItems(g.node, 'PMArrowLabel')) {
      const name = arrowName(prop(lab, 'PMArrowRef'));
      for (const sg of groupItems(lab, 'PMArrowSegment')) {
        const p = propsOf(sg);
        const verts = p ? p.children.filter((c) => c.tag === 'PMVertices').map((c) => c.text.match(/-?\d+/g).map(Number)) : [];
        const pts = [verts[0]];
        for (let k = 1; k < verts.length; k += 2) pts.push(verts[k]);
        segs.push({ name, pts, src: prop(sg, 'PMSourceConnectionRef'), snk: prop(sg, 'PMSinkConnectionRef'), style: STYLE[num(prop(sg, 'PMArrowDrawingStyleFlag'))] || 'normal',
          srcTun: num(prop(sg, 'PMSourceTunnelStyleFlag')), snkTun: num(prop(sg, 'PMSinkTunnelStyleFlag')) });
      }
    }
    const endKind = (ref) => {
      const n = byId.get(ref);
      if (!n) return null;
      if (n.tag === 'PMBorder') return { kind: 'border', side: g.borders[ref] || 'left' };
      if (n.tag === 'PMBox') return studioBoxOf.has(ref) ? { kind: 'box', box: studioBoxOf.get(ref), rect: erRect.get(ref) } : null;
      if (n.tag === 'PMNode') return { kind: 'node', id: ref };
      return null;
    };
    const fromNode = new Map();
    for (const sg of segs) {
      sg.from = endKind(sg.src); sg.to = endKind(sg.snk);
      if (sg.from && sg.from.kind === 'node') {
        if (!fromNode.has(sg.from.id)) fromNode.set(sg.from.id, []);
        fromNode.get(sg.from.id).push(sg);
      }
    }
    const targetSide = (pts) => {
      const a = pts[pts.length - 2], b = pts[pts.length - 1];
      if (!a || !b) return 'L';
      if (a[1] === b[1]) return 'L';          // horizontal: an input (also when it comes in from the right)
      return b[1] > a[1] ? 'T' : 'B';         // going down: control; going up: mechanism
    };
    // DFD and IDEF3: the side of the box the point lies on
    const sideAt = (x, pt) => {
      if (!x || !pt) return 'L';
      const d = [['L', Math.abs(pt[0] - x.l)], ['R', Math.abs(pt[0] - x.r)], ['T', Math.abs(pt[1] - x.t)], ['B', Math.abs(pt[1] - x.btm)]];
      d.sort((p, q) => p[1] - q[1]);
      return d[0][0];
    };
    const BSIDE = { left: 'L', top: 'T', right: 'R', bottom: 'B' };
    const free = method !== 'idef0';
    const made = new Set();
    for (const start of segs) {
      if (!start.from || start.from.kind === 'node') continue;
      const stack = [[start, new Set()]];
      while (stack.length) {
        const [sg, visited] = stack.pop();
        if (!sg.to) { skipped++; continue; }
        if (sg.to.kind === 'node') {
          if (visited.has(sg.to.id)) continue;
          const nv = new Set(visited); nv.add(sg.to.id);
          for (const nx of fromNode.get(sg.to.id) || []) stack.push([nx, nv]);
          continue;
        }
        const a = start.from, b = sg.to;
        if (a.kind === 'border' && b.kind === 'border') { skipped++; continue; }
        if (a.kind === 'box' && b.kind === 'box' && a.box === b.box) { skipped++; continue; }
        let from, to;
        if (free) {
          from = a.kind === 'box' ? { k: 'box', box: a.box, side: sideAt(a.rect, start.pts[0]) } : { k: 'border', side: BSIDE[a.side] || 'L', link: null };
          to = b.kind === 'box' ? { k: 'box', box: b.box, side: sideAt(b.rect, sg.pts[sg.pts.length - 1]) } : { k: 'border', side: BSIDE[b.side] || 'R', link: null };
        } else {
          from = a.kind === 'box' ? { k: 'box', box: a.box, side: 'R' }
            : { k: 'border', side: a.side === 'top' ? 'T' : a.side === 'bottom' ? 'B' : 'L', link: null };
          to = b.kind === 'box' ? { k: 'box', box: b.box, side: targetSide(sg.pts) } : { k: 'border', side: 'R', link: null };
        }
        // round tunnel (style 1) at the sheet edge: an arrow kept local to this diagram; square (2) is unresolved
        if (from.k === 'border' && start.srcTun === 1) from.local = true;
        if (to.k === 'border' && sg.snkTun === 1) to.local = true;
        const label = sg.name || start.name;
        let style = sg.style !== 'normal' ? sg.style : start.style;
        if (!STYLES_OF[method].includes(style)) style = 'normal';
        const key = JSON.stringify([from, to, label, style]);
        if (made.has(key)) continue;
        made.add(key);
        const aid = nid('a');
        sm.arrows[aid] = { id: aid, diagram: did, label, from, to, lx: null, ly: null, hideLabel: false, style };
      }
    }

    // border arrows of a decomposition continue the arrows of the parent box: link them by name and side
    if (parentBox) {
      const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ');
      const parentArrows = Object.values(sm.arrows).filter((x) => x.diagram === sm.boxes[parentBox].diagram);
      for (const ar of Object.values(sm.arrows)) {
        if (ar.diagram !== did) continue;
        const end = ar.from.k === 'border' ? ar.from : ar.to.k === 'border' ? ar.to : null;
        if (!end) continue;
        // outgoing border arrows continue the parent's outputs, incoming ones its inputs, controls and mechanisms
        const out = method === 'idef0' ? end.side === 'R' : end === ar.to;
        const cands = parentArrows.filter((pa) => norm(pa.label) === norm(ar.label) && (out
          ? pa.from.k === 'box' && pa.from.box === parentBox
          : pa.to.k === 'box' && pa.to.box === parentBox));
        const match = cands.find((pa) => out || pa.to.side === end.side) || (method === 'idef0' ? null : cands[0]);
        if (match) end.link = match.id;
      }
    }

    // child diagrams
    for (const ch of diagrams) {
      if (ch === g || ch === root || seen.has(ch.id)) continue;
      const pb = studioBoxOf.get(ch.decompOf);
      if (pb && boxHome.get(ch.decompOf) === g) queue.push({ g: ch, parentBox: pb });
    }
  }

  const lost = diagrams.filter((g) => !seen.has(g.id)).length;
  if (otherMethods.length) warnings.push(`Диаграммы ${otherMethods.join(', ')} нарисованы в нотации, которой нет в Студии (например, Swim Lane), и показаны как IDEF3.`);
  if (skipped) warnings.push(`Пропущено стрелок без начала или конца: ${skipped}.`);
  if (lost) warnings.push(`Не удалось встроить в иерархию диаграмм: ${lost}.`);
  if (groupItems(pm, 'PMNodeTree').length) warnings.push('Деревья узлов (Node Tree) не переносятся: Студия показывает структуру модели в боковой панели.');
  return { model: sm, warnings };
}

module.exports = { erwinXmlToStudio, parseXml };
