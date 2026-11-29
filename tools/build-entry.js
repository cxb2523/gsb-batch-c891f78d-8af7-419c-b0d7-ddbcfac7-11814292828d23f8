#!/usr/bin/env node
/**
 * VoxelWeave Studio — entry page builder.
 *
 * The entry page (index.html) is a tiny loader: it holds the workshop document
 * as XOR-obfuscated, base64-encoded chunks in hidden <div>s and, on load,
 * decodes and injects the real workshop into the live document.
 *
 * This tool turns src/workshop.html into that loader. Run:
 *   node tools/build-entry.js
 *
 * The key and chunk count are fixed so output is byte-stable across runs.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'workshop.html');
const OUT = path.join(ROOT, 'index.html');

const KEY = 'VoxelWeave-Studio/weave-key/2026/low-poly-palette-forge';
const CHUNKS = 9;

function encode(html) {
  const keyBuf = Buffer.from(KEY, 'utf8');
  const src = Buffer.from(html, 'utf8');
  const xored = Buffer.alloc(src.length);
  for (let i = 0; i < src.length; i++) xored[i] = src[i] ^ keyBuf[i % keyBuf.length];
  return xored.toString('base64');
}

function splitChunks(b64, n) {
  const size = Math.ceil(b64.length / n) || 1;
  const out = [];
  for (let i = 0; i < n; i++) out.push(b64.slice(i * size, (i + 1) * size));
  return out;
}

function build() {
  const html = fs.readFileSync(SRC, 'utf8');
  const b64 = encode(html);
  const chunks = splitChunks(b64, CHUNKS);
  const keyB64 = Buffer.from(KEY, 'utf8').toString('base64');

  const divs = chunks
    .map((c, i) => `  <div id="voxelchunk${i}" style="display:none">${c}</div>`)
    .join('\n');

  const entry = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VoxelWeave Studio</title>
<noscript><meta http-equiv="refresh" content="0;url=src/workshop.html"></noscript>
</head>
<body>
<!-- VoxelWeave Studio entry page.
     The workshop document is carried as ${CHUNKS} XOR-obfuscated base64 chunks.
     On load this page decodes them and injects the workshop into the document.
     Readable source: src/workshop.html. Rebuild: node tools/build-entry.js -->
${divs}
<div id="entry-fallback" style="display:none">正在载入 VoxelWeave Studio…</div>
<script>
(function(){
  var KEY = atob(${JSON.stringify(keyB64)});
  var parts = [];
  for (var i = 0; i < ${CHUNKS}; i++){
    var el = document.getElementById('voxelchunk' + i);
    parts.push(el ? el.textContent : '');
  }
  var joined = parts.join('');
  var bin = atob(joined);
  var bytes = new Uint8Array(bin.length);
  for (var j = 0; j < bin.length; j++){
    bytes[j] = bin.charCodeAt(j) ^ KEY.charCodeAt(j % KEY.length);
  }
  var payload = new TextDecoder('utf-8').decode(bytes);
  if (!payload || payload.indexOf('<') === -1){
    // Decode failure: keep the readable source reachable instead of a blank page.
    document.getElementById('entry-fallback').textContent = '载入失败，请打开 src/workshop.html。';
    document.getElementById('entry-fallback').style.display = 'block';
    return;
  }
  document.open();
  document.write(payload);
  document.close();
})();
</script>
</body>
</html>
`;

  fs.writeFileSync(OUT, entry, 'utf8');
  console.log('built', path.relative(ROOT, OUT), '(' + entry.length + ' bytes, payload ' + b64.length + ' b64 chars)');
}

build();
