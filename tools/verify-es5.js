#!/usr/bin/env node
/**
 * 构建期校验：public/sources 下的音源脚本，经过打包时的语法降级后，
 * 必须全部能被 ES2019 解析器解析通过。
 *
 * 背景：车机 WebView 内核常年停留在 Chrome 7x ~ 8x 的水平。音源脚本里只要出现
 * `?.` / `??` 这类较新语法，整个脚本会直接抛 SyntaxError，音源一个都注册不上，
 * 表现就是「网络正常但搜不到任何歌」。所以这条校验不过，构建就该红灯。
 *
 * 用法：node tools/verify-es5.js [音源目录]（默认 public/sources）
 * 环境变量：CARLX_SOURCES_TARGET（默认 es2019，与 gen-sources-bundle.js 保持一致）
 */
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const acorn = require('acorn');

const TARGET = process.env.CARLX_SOURCES_TARGET || 'es2019';
const ECMA = 2019;
const dir = process.argv[2] || path.join('public', 'sources');

if (!fs.existsSync(dir)) {
  console.error('[verify-es5] 目录不存在: ' + dir);
  process.exit(1);
}

const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.js')).sort();
if (!files.length) {
  console.error('[verify-es5] 目录内没有 .js 文件: ' + dir);
  process.exit(1);
}

const rawBad = [];
const outBad = [];

for (const f of files) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8');

  try {
    acorn.parse(src, { ecmaVersion: ECMA });
  } catch (e) {
    rawBad.push(f);
  }

  let out;
  try {
    out = esbuild.transformSync(src, {
      target: TARGET,
      loader: 'js',
      minify: false,
      legalComments: 'none',
    }).code;
  } catch (e) {
    outBad.push(f + ' :: 降级失败：' + e.message);
    continue;
  }

  try {
    acorn.parse(out, { ecmaVersion: ECMA });
  } catch (e) {
    outBad.push(f + ' :: 降级后仍不合法：' + e.message);
  }
}

console.log('[verify-es5] target=' + TARGET + ' 音源脚本总数=' + files.length);
console.log('[verify-es5] 原文超出 ES' + ECMA + ' 的数量=' + rawBad.length + '（正常，打包时会自动降级）');
if (rawBad.length) rawBad.slice(0, 10).forEach((f) => console.log('  原文超纲: ' + f));

if (outBad.length) {
  console.error('[verify-es5] 降级后仍有 ' + outBad.length + ' 个脚本无法被 ES' + ECMA + ' 解析：');
  outBad.forEach((x) => console.error('  ✗ ' + x));
  console.error('[verify-es5] 构建中止：这些脚本在车机上会直接 SyntaxError，音源全部失效。');
  process.exit(1);
}

console.log('[verify-es5] 全部 ' + files.length + ' 个脚本降级后均可被 ES' + ECMA + ' 解析，通过。');