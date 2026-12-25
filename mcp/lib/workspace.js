// File layer of the MCP server: everything lives inside one workspace folder.
// Model files are ordinary IDEF0 Studio files (*.idef0.json).
import fs from 'node:fs';
import path from 'node:path';
import { isModel, normalize, modelSummary } from './model.js';

export class Workspace {
  constructor(dir) {
    this.root = path.resolve(dir || process.cwd());
    fs.mkdirSync(this.root, { recursive: true });
    this.activeFile = null; // absolute path of the current model, if any
  }

  rel(abs) {
    return path.relative(this.root, abs).split(path.sep).join('/');
  }

  // Resolve any path inside the workspace; paths outside the workspace are rejected.
  resolvePath(p) {
    let f = String(p ?? '').trim();
    if (!f) throw new Error('Не указан файл (file).');
    f = f.replace(/\\/g, '/');
    const abs = path.resolve(this.root, f);
    const rel = path.relative(this.root, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Путь «${p}» находится вне рабочей папки ${this.root}.`);
    }
    return abs;
  }

  // Model file path: "orders" and "orders.json" both mean "orders.idef0.json" in the workspace root.
  resolveFile(file) {
    let f = String(file ?? '').trim().replace(/\\/g, '/');
    if (!f) throw new Error('Не указан файл модели (file).');
    if (!/\.json$/i.test(f)) f += '.idef0.json';
    return this.resolvePath(f);
  }

  exists(abs) {
    try { return fs.statSync(abs).isFile(); } catch (e) { return false; }
  }

  read(abs) {
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); }
    catch (e) {
      if (e.code === 'ENOENT') throw new Error(`Файл модели «${this.rel(abs)}» не найден в рабочей папке.`);
      throw new Error(`Не удалось прочитать «${this.rel(abs)}»: ${e.message}`);
    }
    text = text.replace(/^\uFEFF/, '');
    let m;
    try { m = JSON.parse(text); }
    catch (e) { throw new Error(`Файл «${this.rel(abs)}» не является корректным JSON: ${e.message}`); }
    if (!isModel(m)) throw new Error(`Файл «${this.rel(abs)}» не является моделью IDEF0 Studio (нет format: "idef0-studio" и структуры диаграмм).`);
    return normalize(m);
  }

  write(abs, model) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(model, null, 1), 'utf8');
  }

  // All model files in the workspace (up to 5 levels deep, dot folders and node_modules skipped).
  _scan() {
    const out = [];
    const walk = (dir, depth) => {
      if (depth > 5) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const ent of entries) {
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
          walk(abs, depth + 1);
          continue;
        }
        if (!ent.isFile()) continue;
        const isIdef = /\.idef0\.json$/i.test(ent.name);
        const isJson = /\.json$/i.test(ent.name);
        if (!isIdef && !isJson) continue;
        let entry = null;
        try {
          const m = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
          if (isModel(m)) {
            const mm = normalize(m);
            const sum = modelSummary(mm);
            entry = {
              file: this.rel(abs), abs, name: mm.name, author: mm.author || '', modified: mm.modified,
              status: mm.status || 'working',
              diagrams: sum.diagrams.length, boxes: Object.keys(mm.boxes).length, arrows: Object.keys(mm.arrows).length,
              issues: sum.diagrams.reduce((n, d) => n + d.issueCount, 0),
            };
          } else if (isIdef) entry = { file: this.rel(abs), abs, error: 'файл не является моделью IDEF0 Studio' };
        } catch (e) {
          if (isIdef) entry = { file: this.rel(abs), abs, error: String((e && e.message) || e) };
        }
        if (entry) out.push(entry);
      }
    };
    walk(this.root, 0);
    out.sort((a, b) => a.file.localeCompare(b.file));
    return out;
  }

  list() {
    return this._scan().map(({ abs, ...rest }) => rest);
  }

  // The file to work with: explicit file, else the active model, else the only model in the folder.
  resolveActive(file) {
    if (file !== undefined && file !== null && String(file).trim() !== '') return this.resolveFile(file);
    if (this.activeFile) return this.activeFile;
    const models = this._scan().filter(e => !e.error);
    if (models.length === 1) return models[0].abs;
    if (models.length === 0) {
      throw new Error(`Модель не выбрана, а в рабочей папке ${this.root} нет файлов .idef0.json. Создайте модель инструментом create_model или укажите file.`);
    }
    throw new Error('Модель не выбрана: в рабочей папке несколько моделей (' + models.map(e => e.file).join(', ') + '). Укажите file или вызовите open_model.');
  }

  activeRel() {
    return this.activeFile ? this.rel(this.activeFile) : null;
  }
}

// A safe file base for a new model, like Studio's «Сохранить»: "Выполнение заказа.idef0.json".
export function slugBase(name) {
  const base = String(name || 'модель').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 80);
  return base || 'модель';
}
