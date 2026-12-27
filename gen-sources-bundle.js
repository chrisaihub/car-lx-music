'use strict';
// 把 public/sources 下的音源打包为单个 sources-bundle.js（供 APK 内嵌加载）
//
// 用法: node gen-sources-bundle.js <sources目录> <输出文件>
//
// v2.0.2 起：打包时用 esbuild 做语法降级（target=es2019）。
// 车机 WebView 内核普遍停留在 Chrome 55~79，不支持可选链 `?.` / 空值合并 `??`
// （Chrome 80+ 才有），而这 46 个音源里大量使用 —— new Function 执行时直接抛
// SyntaxError，整个脚本失效、音源一个都不注册，表现为「网络全绿但搜不到歌」。
// 降到 es2019 只改动 ?. / ?? 等少数新语法，async/await 原样保留（内核支持）。
//
// esbuild 不可用时自动跳过降级，仍能打包（只是老内核上可能加载失败）。
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
const out = process.argv[3];
if (!dir || !out) { console.error('usage: node gen-sources-bundle.js <srcDir> <outFile>'); process.exit(1); }

let esbuild = null;
try { esbuild = require('esbuild'); } catch (e) { /* 未安装则不做降级 */ }

const TARGET = process.env.CARLX_SOURCES_TARGET || 'es2019';

// v2.0.13：混淆脚本（jsjiami.com / obfuscator.io）在 LX 沙箱（new Function）里执行会触发
// 反篡改自校验或字符串移位自解密，陷入死循环，永久阻塞主线程（网页/headless/车机全平台卡死）。
// 构建期直接排除，避免打包进 APK 内嵌 bundle。
const JSJIAMI_EXCLUDE = [
  'aya音源v1.0.2（QQ无下载）.js',
  'aya音源v1.0.2（QQ无法下载）.js',
  '聚合API接口2.0.js',
  // obfuscator.io 自解密死循环（实测 3.5s 内无法完成初始化）
  'fish-music1.9.0.js',
  'lx-玉宁熙1.2.5.js',
  'xinghai-music-sourcev2.3.20.js',
  '星海音乐源 v3.2.22.js',
  '星海音乐源 v3.2.23.js',
  // 防篡改自毁脚本：校验 name+description 的 md5 != 1494383538 就 while(true) 死循环
  'lx-music-source V3.0.js',
  '公众号音源2.js',
];

const files = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.js'))
  .filter((f) => !JSJIAMI_EXCLUDE.includes(f))
  .sort();
const transformFailed = [];
let downgraded = 0;

const arr = files.map((f) => {
  let code = fs.readFileSync(path.join(dir, f), 'utf8');
  if (esbuild) {
    try {
      const r = esbuild.transformSync(code, {
        target: TARGET,
        loader: 'js',
        minify: false,
        legalComments: 'none',
      });
      if (r && typeof r.code === 'string' && r.code.length) {
        code = r.code;
        downgraded++;
      }
    } catch (e) {
      // 单个音源降级失败不阻断整体构建：保留原文，并记录到构建日志
      transformFailed.push(f + ' :: ' + ((e && e.message) || e));
    }
  }
  return { name: f, code: code };
});

// </script> 转义，避免破坏外层 <script> 标签
const json = JSON.stringify(arr).replace(/<\//g, '<\\/');
fs.writeFileSync(out, 'window.CAR_LX_SOURCES = ' + json + ';\n');

console.log('bundled', files.length, 'sources ->', out, '(' + Math.round(fs.statSync(out).size / 1024) + ' KB)');
if (esbuild) {
  console.log('syntax downgrade: target=' + TARGET + ' ok=' + downgraded + '/' + files.length);
  if (transformFailed.length) {
    console.log('降级失败的音源（保留原文）:');
    transformFailed.forEach((x) => console.log('  - ' + x));
  }
} else {
  console.log('WARN: 未安装 esbuild，跳过语法降级（老内核车机可能加载失败）');
}