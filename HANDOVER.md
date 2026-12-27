# 交接说明（full-snapshot 分支）

本分支是 2026-12-27 10:0x 的全量项目快照，供人工审查或换模型接手使用。**与 main 分支无关，GitHub Pages 仍由 main 驱动。**

## 这个项目是什么

安卓车载音乐播放器（WebView 套壳 + 洛雪音源脚本）。前端全部在 `public/`，原生壳是单文件 `android/app/src/main/java/com/carlx/music/MainActivity.java`，后端是树莓派上的 Node 服务 `deploy/carlx-api/server.js`（线上实际运行版本，已核对哈希一致）。

## 当前卡点

车机停在 v2.0.6，症状链：搜不到歌 / 播不了。已逐版修复但**实机尚未验证成功**：

| 版本 | 修的什么 | 状态 |
|---|---|---|
| 2.0.6→2.0.8 | 补 Chrome74 缺失的 `Promise.any` 等 12 项 ES 垫片 | 已发布 |
| 2.0.7 | 注入 `lx.utils`/`currentScriptInfo`；车机无浏览器时改应用内下载 | 已发布 |
| 2.0.9 | 恢复被 `applySpeedResult()` 批量关闭的音源开关 | 已发布 |
| 2.0.10 | `scope.name = x` 命中 Window 访问器抛 `Illegal invocation`，改用 `defineProperty` | 已发布，无头环境验证通过 |
| 2.0.11 | 检查更新串行拉清单最坏 22s → 并行 11s；补点击反馈 | 已发布 |

**2.0.10 的关键证据**：网页版、模拟器、APK 三份线上诊断结论一致 —— `脚本 47 / 执行成功 0 / 注册 0 / 来源 0`，而 `加载失败 无`。这个自相矛盾指向异常发生在 `loadScript` 的 try 之外。修复后无头 Chrome 加载前 6 个源：`total=6 ok=6 注册=6 来源=40 failed=0`。

**仍未验证的**：真实车机装 2.0.11 后，设置页启动日志应显示 `启用状态: 脚本 47/47 · 来源 X/233`，X 接近 233。若仍是 0，下一层要查的是车机 WebView 的实际内核版本与 `assets/` 加载路径，而不是音源脚本本身。

## 已核实的代码隐患（可直接排）

1. **`public/app.js` 第 19 行硬编码 API 令牌**（`CARLX_TOKEN`，38 字符，明文）。该文件长期在公开仓库，任何人可调用 `carlx.chrishub.top` 的同步与音频代理接口，消耗自有树莓派带宽。应改为服务端签发 + 短期票据。
2. **两份 `server.js` 并存且内容不同**：根目录 `server.js`（9,397 B，旧版僵尸）与 `deploy/carlx-api/server.js`（39,964 B，线上真身，哈希 `a73deda3...` 完全一致）。改错文件会导致"改了没生效"，这是本项目最容易踩的坑。
3. **三份 `app-update.json` 版本各不相同**：`public/`（2.0.11，模板，size=0 为防自引用，正常）／`deploy/`（停在 **2.0.7**，陈旧）／`app-update-online-209.json`（2.0.9，历史遗留）。误用 `deploy/` 那份发布会让车机回退到 2.0.7。
4. **`android/` 下堆积 26 个历史构建目录**（原始约 55 MB，本快照内已各自压成 `temp/snapshots/build-dirs/*.zip`）。
5. `public/app.js` 与 `lx-runtime.js` 实测最低只需 **ES2017**，车机 Chrome74 可解析，语法层面不是卡点。

## 构建与发布

- 构建：`build-apk-211.ps1`（PowerShell，零删除分步：robocopy → javac → d8 → aapt2 → ZipArchive 注入 dex → zipalign → apksigner）。工具链在 `tools/`，未纳入本快照。
- 签名：固定签名 `8534856b...4ef6c8`。**密钥库 `android/signing/carlx-release.p12` 未纳入本公开分支**，本地备份在 `C:\Users\Chris\.marvis-secrets\backup-signing\signing-v2.0.11.zip`。
- 发布：APK 与线上清单上传到树莓派 `/home/chris/data/carlx-api/data/`，`ssh pi`（root）。主站清单需写真实 `size`/`sha256`，仓库内 `public/app-update.json` 保持 `size=0`。

## 目录导览

| 路径 | 说明 |
|---|---|
| `public/app.js` | 前端主逻辑（2400+ 行），更新检查、播放、搜索、同步、诊断都在这里 |
| `public/lx-runtime.js` | 音源脚本沙箱，`loadScript`、ES 垫片、scope 隔离 |
| `public/lx-utils.js` | 补 `lx.utils`（crypto/buffer）给依赖桌面版的音源 |
| `public/sources/` | 47 个音源脚本，构建时打包成 `sources-bundle.js` |
| `deploy/carlx-api/server.js` | 线上后端真身（`/api/lx/*`、Range APK、清单） |
| `temp/snapshots/diag/` | 线上诊断数据（网页/模拟器/APK 三端） |
| `temp/snapshots/ops-log/` | 逐次变更的操作日志（改前/操作/改后/原因/回滚） |
| `CHANGELOG.md` | 每版真因与证据链，排查时先读这个 |
