'use strict';
// 把 public/sources 下的音源打包为单个 sources-bundle.js（供 APK 内嵌加载）
// 用法: node gen-sources-bundle.js <sources目录> <输出文件>
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
const out = process.argv[3];
if (!dir || !out) { console.error('usage: node gen-sources-bundle.js <srcDir> <outFile>'); process.exit(1); }

const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
const arr = files.map((f) => ({ name: f, code: fs.readFileSync(path.join(dir, f), 'utf8') }));
// </script> 转义，避免破坏外层 <script> 标签
const json = JSON.stringify(arr).replace(/<\//g, '<\\/');
fs.writeFileSync(out, 'window.CAR_LX_SOURCES = ' + json + ';\n');
console.log('bundled', files.length, 'sources ->', out, '(' + Math.round(fs.statSync(out).size / 1024) + ' KB)');
