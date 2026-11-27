#!/usr/bin/env node
'use strict';
// Builds IDEF0-Studio.html: the studio page with the bp1-to-xml converter and the ERwin XML importer inlined,
// so .bp1 and ERwin XML files open from a single offline file.
const fs = require('fs');
const path = require('path');

const root = __dirname;
const conv = path.join(root, '..', 'bp1-to-xml');
const mods = {
  './lib/reader': path.join(conv, 'lib', 'reader.js'),
  './lib/bp1': path.join(conv, 'lib', 'bp1.js'),
  './lib/pmxml': path.join(conv, 'lib', 'pmxml.js'),
  './lib/index': path.join(conv, 'lib', 'index.js'),
  './src/erwin-import': path.join(root, 'src', 'erwin-import.js'),
};

let bundle = 'window.erwinImport = (function () {\n  const defs = {}, cache = {};\n';
for (const [id, file] of Object.entries(mods)) {
  const src = fs.readFileSync(file, 'utf8').replace(/<\/script/gi, '<\\/script');
  bundle += `  defs[${JSON.stringify(id)}] = function (module, exports, require) {\n${src}\n};\n`;
}
bundle += `  function req(id) {
    let key = id.replace(/\\.js$/, '');
    if (!defs[key]) key = key.replace(/^\\.\\.?\\/(lib\\/)?/, './lib/');
    if (cache[key]) return cache[key].exports;
    const module = { exports: {} };
    cache[key] = module;
    defs[key](module, module.exports, req);
    return module.exports;
  }
  return {
    convertBp1ToXml: req('./lib/index').convertBp1ToXml,
    erwinXmlToStudio: req('./src/erwin-import').erwinXmlToStudio,
  };
})();`;

const page = fs.readFileSync(path.join(root, 'src', 'studio.html'), 'utf8');
if (!page.includes('/*__ERWIN_BUNDLE__*/')) throw new Error('studio.html: no /*__ERWIN_BUNDLE__*/ marker');
const body = page.replace('/*__ERWIN_BUNDLE__*/', () => bundle);

// Artifact page: the body as is (the artifact host adds the document skeleton).
const artifactOut = process.argv[2];
if (artifactOut) {
  fs.writeFileSync(artifactOut, body, 'utf8');
  console.log('written', artifactOut);
}

// Standalone file: same page with its own doctype and head.
const standalone = '<!doctype html>\n<html lang="ru">\n<head>\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n</head>\n<body>\n' +
  body + '\n</body>\n</html>\n';
const out = path.join(root, 'IDEF0-Studio.html');
fs.writeFileSync(out, standalone, 'utf8');
console.log('written', out);
