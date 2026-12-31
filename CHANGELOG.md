---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: c1bee0fe32bcc558a94d05805cc22308_5f4c8424013a11f29b6352540072b1e8
    ReservedCode1: K8rszqg2PCEybdymQT+7MrZxcuoonM6CzeotvIxNi16FaJJ8ne1zeXW3fv0s6vCdQD+hrtJO76vcK8S2r3wxkewkldn6ksXAn7J5nKB8+N/5rEQfiLmVis+OoSXjkStCgDAIqje+U5lPgoVdUF67p81NkG/n5Y/66HTJRr8pUz13eAEN7b/oNJfrKPg=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: c1bee0fe32bcc558a94d05805cc22308_5f4c8424013a11f29b6352540072b1e8
    ReservedCode2: K8rszqg2PCEybdymQT+7MrZxcuoonM6CzeotvIxNi16FaJJ8ne1zeXW3fv0s6vCdQD+hrtJO76vcK8S2r3wxkewkldn6ksXAn7J5nKB8+N/5rEQfiLmVis+OoSXjkStCgDAIqje+U5lPgoVdUF67p81NkG/n5Y/66HTJRr8pUz13eAEN7b/oNJfrKPg=
---



# CHANGELOG

## [2026-12-31] v3.0.4：诊断 / 黑名单 / 旧功能对齐（原生版正式替代 WebView 壳）

**① 诊断（`AppState.kt` 诊断段 + `Diagnostics.kt`）**
- 五层网络自检 `deepNetDiag`：① 应用源站 `/api/sources` ② 音源 API/自建服务 `/api/health` ③ 国内通道 baidu ④ 国外通道 api.github.com ⑤ **全源并行搜索实测**（全部已启用可搜索音源，关键词「周杰伦」，每批 12 源 Promise.all，30s 总预算，逐源输出 ✅ n 首 / ⚠ 0 首 / ❌ 错误 + 耗时 + 汇总）+ ⑥ 音源加载统计 + 结论；头部带版本 / 设备 / Android / 冷启动首帧 / 在线离线。
- 播放诊断 `playDiag`：优选音源并发搜「周杰伦」取真实样本歌 → 与点播同一套 `buildPlan` 取链 → `DiagSupport.probeAudio` 以 Range `bytes=0-2047` 实测直连 CDN vs 自有中继 `/api/lx/audio`（状态码 + Content-Type + 实际字节，不下载整首歌）→ 追加 `/api/music-url` 服务端统一取链实测 → 结论（直连/中继可用性判断）。
- 设置页「网络与播放诊断」卡片：网络诊断 / 播放诊断 / 复制报告（ClipboardManager）/ 上报报告（`POST /api/diag` 公开免令牌，带 version/ua/loadStat/report，返回编号），结果区可滚动可选中。
- 服务端复用既有 `/api/diag`（POST 公开，list/get 需令牌）；`test/carlx-server.mjs` 新增 4 条断言（POST 免令牌返回编号、list 无令牌 401、list 含刚上报记录、get 取回完整报告 + loadStat）。

**② 失效源黑名单 / 「接口失效」徽标 / 音源开关（`SourcePolicy.kt` + `AppState.kt` + `MainActivity.kt`）**
- `SourcePolicy`：静态黑名单 7 个（与 3.0.0 `KNOWN_BAD_SOURCES` 一致：非常刀 v5 / 西瓜聚合 / 全豆要 V4.1 / 裤佬 v3.0.0 / v3.1.0 / 杰翔 V2.3.0 ×2），脚本名归一（去 `.js`）匹配；动态失效标记 TTL 6 小时。
- 后台测速排序 `runSpeedTest`：只测已启用可搜索源；报错或 0 结果的源写入 `src_auto_bad`（若全部源都失败则不标记，避免断网误伤）；成功则清除标记。
- 搜索 / 跨源回退只使用「脚本启用 + 未动态失效」的来源；全部关闭/失效时回退全部来源并写日志；`recomputeSourcePolicy()` 生成 `badSources`（失效列表）与 `scriptRows`（按脚本聚合的开关列表）。
- 设置页「音源开关与失效源」卡片：失效/关闭列表（脚本名 + 「接口失效」徽标 + 来源 + 「重新启用」）、「音源开关」弹窗（按脚本聚合开关，显示来源数/平台，静态黑名单脚本带徽标）；持久化 `src_auto_bad` / `src_force_on` / `src_force_off`。

**③ 专属铭牌（F12）**
- 设置页 `NameplateCard`：黄铜渐变铭牌「李杰秋专属 / 纯 DIY 定制 · 独一无二 · 仅此一台 / NO. LSJQ-2026-1215 · HANDCRAFTED EDITION」。

**④ 离线态不白屏 / 冷启动（F1）**
- `offline` 状态：ConnectivityManager（API 23+ NetworkCapabilities，21-22 activeNetworkInfo）在启动、回前台、20s 同步循环、音源加载失败时刷新；顶栏下方「⚠ 离线模式」横幅；离线时跳过测速并提示使用本地缓存；音源索引走 12h 本地缓存，离线状态文案区分。
- 新增 `res/values/styles.xml` `Theme.CarLx`：深色 `#0E1116` 启动窗口背景（Manifest 切换），避免首帧前白屏闪烁。
- 冷启动：`loadLocalData()` 移入后台协程（不阻塞首帧）；`markFirstFrame()` 首帧渲染回调记录耗时写日志（>3s 警告）并进入诊断环境信息。

**⑤ 对齐 V3.0.0 旧功能**
- 搜索历史：最多 20 条（prefs `search_history`），搜索页空结果时显示可横向滚动芯片，点击复搜、单条 ✕ 删除、一键清空。
- 播放模式：列表循环 / 单曲循环 / 随机播放（`PlayMode`，底部播放栏「循/单/随」按钮切换 + 当前模式标签）；播完按模式续播 / 重播 / 随机（随机不重复当前首）。
- 原生版自 3.0.1 起已替代 WebView 壳；本版补齐诊断 / 黑名单 / 铭牌 / 搜索历史 / 播放模式后功能对齐 V3.0.0（歌词 / 榜单 / 定位按计划在 V3.0.6）。

**⑥ 版本与发布**
- `android/gradle.properties`：3.0.4 / 304；`package.json` 3.0.4；`public/app-update.json` 先写 3.0.4 占位、CI 出包后回填真实 size/sha256；产物 `CarLXMusic-v3.0.4-android.apk` + 别名 `CarLXMusic-android.apk`。
- 测试：`npm run test:server` 全 PASS（含 diag 用例）；`test:native`、`test:native:search`、网页 e2e 回归；本地 `assembleDebug` 通过（versionCode 304 / versionName 3.0.4）。
- 已知说明：静态黑名单脚本默认不参与搜索，可在设置页「音源开关」或失效源「重新启用」手动开启；动态失效 6 小时后自动复测恢复。


## [2026-12-31] v3.0.3：树莓派统一后台 + 多端数据同步（收藏 / 歌单 / 历史 / 设置）

**设计决策**：PRD 第七节原计划另起 `lx-music-sync-server(:9527)` + Tunnel ingress；实际收口进 **carlx-api 同一个 :1311 容器**（已有 HTTPS/Tunnel/令牌），不新增容器与端口、不改 cloudflared，多端统一走 `/api/sync/v2`（后续 iOS/其他端接入同一套接口）。记录为对 PRD 第五、七节的偏差。

**① 服务端 `deploy/carlx-api/server.js`（v3.0.3 服务端侧）**
- `POST/GET /api/sync/v2`：条目级 Last-Write-Wins 同步，四个集合 `favorites / playlists / history / settings`；条目结构 `{col,key,value,updatedAt,deleted,device,rev}`；`rev` 全局单调，客户端带 `since` 增量拉取；删除写墓碑（`deleted:true`，30 天后清理）；旧于/等于现有时间戳的写入忽略（相等保留已有，幂等重试安全）；单条 value ≤ 512KB、单次 ≤ 5000 条。
- `GET/PUT/POST/DELETE /api/songlist`、`GET/POST/DELETE /api/history`：歌单 / 播放历史的 REST 视图，与 sync/v2 共用同一份数据（`songKeyOf` 规则：`platform|id`，缺 id 用 `platform|fp:name|singer|album`；`/api/history` POST 自动累加 `playCount`）。
- `POST/GET /api/music-url`：服务端统一取链（按 `id+platform` 或 `name+singer` 严格匹配 → 同曲直链；返回 `/api/lx/audio?...` 中继地址 + `direct` + `via`，12s 预算，公开接口与 `/api/lx/*` 一致）。
- 数据目录支持 `CARLX_DATA_DIR` 覆盖（默认仍 `./data`）；`/api/health` 增 `sync2:true`；旧 `/api/sync`（整包）保持兼容不动；数据落 `data/sync-v2.json`（原子写）。

**② Android 车机端**
- `SyncStore.kt`：本地 SQLite 离线缓存（`carlx_sync.db`，`items` 表与 sync/v2 同构 + `dirty` 脏标记、`meta` 表存 `rev` 游标）；选 Android 内置 `SQLiteOpenHelper`（未引入 Room/KSP，PRD 第三/五节「Room」记为偏差，schema 语义一致）。
- `SyncClient.kt`：`POST /api/sync/v2` 推拉（`X-Carlx-Token` 鉴权，401 明确提示）、`POST /api/music-url` 服务端取链；`value` 以原始 JSON 类型放入，字符串值重新转义。
- `AppState.kt`：收藏 / 歌单 / 历史 / 设置（`quality`、`auto_download`）本地即写即用 → 1.2s 防抖推送；启动、回前台、每 20s 轮询、设置页「立即同步」；成功后清 dirty（仅 updatedAt 未变的）、按 LWW 应用服务端增量并刷新状态；离线时保持本地可用，状态提示「已离线保存（N 项待同步）」；同步令牌支持构建期 `CARLX_SYNC_TOKEN`（gradle 属性/环境变量 → `BuildConfig.SYNC_TOKEN`）或设置页手填（SharedPreferences）。
- 播放增强：取链顺序变为 直链（音质降级）→ 中继 → **服务端 `/api/music-url`** → 跨源回退；收藏/历史里的歌可回放（`sourceKey` 失效时按平台找可用源；`Song.archive()`/`archiveToSong()` 归档结构）；播放成功自动写历史（`playCount` 累加）。
- UI（`MainActivity.kt`）：三 Tab「搜索 / 我的 / 设置」；搜索行新增 `♡/♥` 收藏与 `＋` 加入歌单（弹窗选歌单或新建并加入）；「我的」含 收藏 / 歌单（新建、进入、播放全部、移除单曲、删除）/ 历史（次数与时间、清空）；设置页新增「多端同步」卡片（状态、令牌、立即同步、自动同步开关、音质切换 320k/128k/flac）。
- 权限 / 依赖无新增；版本号 `3.0.3` / `303`。

**③ 测试**
- 新增 `npm run test:server`（`test/carlx-server.mjs`，真实起 server.js 子进程 + 临时数据目录）：鉴权 401、A 推 B 拉可见、墓碑增量、陈旧写忽略、LWW 冲突（新者胜）、非法条目过滤、`/api/songlist` CRUD 与 sync/v2 同源、`/api/history` 累加与同源、旧 `/api/sync` 兼容、`/api/music-url` 协议、重启持久化；CI 在 `assembleRelease` 前加跑 `timeout 120 npm run test:server`。
- 回归：`test:native`、`test:native:search`、`npm run test`（网页 e2e 6/0）全部通过；本地 `assembleDebug` 编译通过。

**④ 发布**
- 产物 `CarLXMusic-v3.0.3-android.apk` + 别名 `CarLXMusic-android.apk` + `app-update.json`（真实 size/sha256）；树莓派侧需 Marvis 按 `车机音乐-v3.0.3-树莓派部署交接-MARVIS.md`：替换 `server.js`（备份 + `node --check` + 重启）、上传 3 个文件、提供同步令牌（`CARLX_TOKEN`）。
- 已知前置：树莓派 carlx-api 设了 `CARLX_TOKEN`（sync/v2 等接口 401 保护），车机需在「设置 → 多端同步」填入同一令牌才能同步；或后续在仓库 Secrets 加 `CARLX_SYNC_TOKEN` 由 CI 注入构建。


## [2026-12-31] v3.0.2：搜索 + 取链 + 原生播放（QuickJS 换引擎 + 多源并发 + Media3）

**核心修复**：`quickjs-android 1.4.6` 执行 `JS_Eval` 后不驱动 JS Promise 微任务（JNI 源码确认不调 `JS_ExecutePendingJob`），音源脚本里 `await lx.request(...)` / `.then(...)` 永不落地，V3.0.1 原生版无法搜索/取链。本版换引擎为 **`io.github.dokar3:quickjs-kt-android:1.0.0-alpha13`**（Kotlin 2.0.0 编译，与工程 Kotlin 2.0.21 兼容），其 `evaluate` 内部自动 `awaitAsyncJobs()` 驱动微任务、`asyncFunction` 桥接协程，并支持中断。

**① 原生音源引擎升级（`SourceEngine.kt` + `assets/js/native-lx-runtime.js`）**
- `QuickJs.create(Dispatchers.IO)`，`memoryLimit=512MB` / `maxStackSize=2MB`；`carLxRequest` 改为 `asyncFunction`（原生侧 IO 协程并发 HTTP，JS 同步/`Promise` 两种接法都兼容）；
- JS 侧新增宿主协议：`__LX_API__.searchMany`（`Promise.all` 并发调各源 handler，兼容回调式 / 返回值式 / Promise 式）、`beginSearch` / `beginInvoke` / `takeResult`（Kotlin 侧 `evaluate` 返回即异步已落地，再取 `__carLxResult`）；
- 补齐 ES 垫片：`AggregateError`、`Promise.any`、`Promise.allSettled`、`Array.at`、`String.replaceAll`、`Object.hasOwn`、`Object.fromEntries`、`structuredClone`；
- 结果归一化 `normalizeSearchList` 兼容 `{list}` / `{data:{list}}` / 数组 / 数字时长（秒）等格式；
- 保留死循环防护（黑名单 + 内容特征预跳过）。

**② 多源并发搜索 + 智能测速（`AppState.kt`）**
- 加载完成后后台静默 `runSpeedTest()`：全可搜索源搜「晴天」limit=3，按耗时排序缓存 `src_rank`（SharedPreferences），取最快 3 源为优选；
- 搜索两波：第一波 = 自建源 + 优选源（无测速记录时全部源按批跑，满 12 条即止）；第一波 0 结果 → 第二波其余全部源；`SEARCH_BATCH=12` 并发、总截止 20s、`name|singer` 去重、增量上屏；
- 状态行实时反馈：找到 N 条 · M 个源命中 / 未找到（附错误）/ 搜索超时。

**③ 取链与播放兜底**
- `buildPlan(song)`：直链（选定音质 → 320k → 128k 阶梯降级，http 自动升 https，降级标记）+ 自建中继兜底（`https://carlx.chrishub.top/api/lx/audio?...`，仅 kuwo/netease 且有 id）；
- `resolveAndPlay` 逐条候选经 Media3 **真实试播**（`loadAndPlay`：就绪返回时长 / `onPlayerError` 中文分类，10s 超时）；
- 全部候选失败 → `crossSource(song)`：按测速榜取前 6 个其他源搜同名同歌手再取链回退。

**④ Media3 原生播放（`PlaybackService.kt` + `PlaybackManager.kt`）**
- `media3-exoplayer` + `media3-session` 1.4.1；`PlaybackService : MediaSessionService` 前台服务（`mediaPlayback` 类型），通知栏 / 锁屏 / 媒体键可控；
- 音频焦点（USAGE_MEDIA / CONTENT_TYPE_MUSIC）、耳机拔出（becoming noisy）自动暂停、`onTaskRemoved` 无播放时 `stopSelf`；
- `PlaybackManager` 经 `MediaController` 连接，500ms 进度回调，`describe(PlaybackException)` 分四类中文错误。

**⑤ 车机 UI（`MainActivity.kt`）**
- 两 Tab：搜索页（搜索框 + 状态行 + 结果 `LazyColumn`，播放中高亮/♫‖ 标记/来源/时长）+ 设置页（可搜索来源数、更新、日志）；
- 底部播放栏：标题 / 歌手·来源 / 状态、⏮ ▶❚❚ ⏭、进度条 + 时间 + 实际播放来源标签；
- 权限：`POST_NOTIFICATIONS`（API 33+ 运行时申请）、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_MEDIA_PLAYBACK`、`WAKE_LOCK`。

**⑥ 版本与发布**
- `android/gradle.properties`：`CARLX_VERSION_NAME=3.0.2` / `CARLX_VERSION_CODE=302`；`package.json` version 3.0.2；
- 新增测试脚本 `npm run test:native:search`（协议单测）与 `npm run test:native:live`（真网联调），CI 在 `assembleRelease` 前跑 `test:native` + `test:native:search`；
- 产物不变：`CarLXMusic-v3.0.2-android.apk` + `CarLXMusic-android.apk`（别名）+ `app-update.json`（真实 size/sha256）；本版需 Marvis 执行交接单第十节补丁（放行带版本号 APK 路由）后镜像才 200。

**⑦ 验证**
- `npm run test:native:search`：PASS（async handler 命中、回调式 handler、无 handler 明确报错、`musicUrl` 320k/128k、不支持 action 拒绝、`normalizeSearchList` 兼容多种结构）；
- `npm run test:native`：PASS（46 脚本加载成功 45、注册 40、**208 源**、失败 1）；
- `npm run test:native:live`（真网，含 46 个真实脚本）：搜「晴天」命中 6 个可搜索源（酷我 5 条 / 溯音酷我 3 条 / 汽水 25 条等）；取链得 `http://kw-er.kuwo.cn/...`（`audio/ogg`，`Range` 请求 206）；
- 本地 Gradle `assembleDebug` 编译通过（13,475,443 B）。

**已知偏差 / 下一步**
- `quickjs-kt alpha13` 虽支持 interrupt，但此版本 API 未暴露 `evaluationTimeout`，仍用预过滤 + 黑名单兜底（PRD 中「无中断」偏差未变）；
- 树莓派第十节补丁（放行 `CarLXMusic-vX.Y.Z-android.apk`）待 Marvis 执行；Cloudflare Tunnel SSH 排在 V3.0.2 之后；
- 下一版 V3.0.3：树莓派统一后台 + 同步。


## [2026-12-31] v3.0.1：原生 APK 底座（Kotlin + Compose + QuickJS）+ 在线自动更新 + 版本化安装包

**技术路线切换**：按用户决策采用 **方案 B（原生 Kotlin 重写 + 内嵌 QuickJS 跑音源脚本）**，从 WebView 壳切到原生工程（`android/` 改为 Gradle 工程，包名仍 `com.carlx.music`，固定签名不变，可直接覆盖 3.0.0 及更早版本）。

**① 原生底座**
- `android/` 重构为标准 Gradle 工程：AGP 8.5.2 + Kotlin 2.0.21 + Compose（BOM 2024.06.00），compileSdk 34 / minSdk 21；
- 版本号唯一入口 `android/gradle.properties`：`CARLX_VERSION_NAME=3.0.1` / `CARLX_VERSION_CODE=301`；
- 旧 `MainActivity.java`（WebView 壳）与手写 javac/d8/aapt2 构建脚本退役，`build-apk.sh` 改为调 Gradle 并产出带版本号文件。

**② QuickJS 音源沙箱（`SourceEngine.kt` + `assets/js/native-lx-runtime.js`）**
- 依赖 `io.github.taoweiji.quickjs:quickjs-android:1.4.6`（AAR 自带 arm64-v8a / armeabi-v7a / x86 / x86_64）；
- 与网页版同一套 `lx` 协议：`EVENT_NAMES` / `on` / `send` / `request`（`carLxRequest` 原生桥同步 HTTP 回传，回调语义与 `public/lx-runtime.js` 一致）/ `utils`（复用 `public/lx-utils.js` 同一份 md5/aes/rsa/buffer 实现）/ `currentScriptInfo`；
- 脚本清单走 `{base}/api/sources`（候选基址：carmusic 网关 → 树莓派），脚本 `{base}/sources/<name>`，本地 12 小时缓存 + 失败回落缓存；
- 死循环防护沿用 3.0.0 黑名单 + 内容特征（jsjiami / obfuscator.io / md5 自毁），10 个危险脚本 Kotlin 侧预跳过，JS 侧再校一遍兜底（当前 QuickJS AAR 未暴露中断处理器，无法用指令计数超时中断，故采用预过滤策略）；
- 补齐 QuickJS 缺的浏览器垫片：`atob/btoa`、`TextEncoder/TextDecoder`、`crypto.getRandomValues`、`queueMicrotask`、`setTimeout`（宿主在加载后统一泵出）、`console` 回传原生日志。

**③ 应用内在线自动更新（`Updater.kt`）**
- 启动静默检查 + 手动「检查更新」；清单并行拉取 4 个候选源（GitHub Release 资产 `releases/latest/download/app-update.json` 为权威源 → 网页网关 → raw → 树莓派），取 versionCode 最高的一份；
- 下载：应用内下载到 `getExternalFilesDir("updates")`，支持断点续传（`Range`），主地址失败自动换镜像；
- 校验：APK 大小 + SHA256 + **签名证书与本机一致**（不一致直接拒绝安装并删除分片）；
- 安装：`FileProvider` → 系统安装器；Android 8+ 未授权时先跳「安装未知应用」页，返回后 `onResume` 自动继续；
- 发现新版本默认自动下载并校验（设置可关），校验通过后展示「立即安装 vX」。

**④ 安装包带版本号**
- 产物：`CarLXMusic-v3.0.1-android.apk` + `CarLXMusic-android.apk`（最新版别名，兼容旧壳兜底地址）；CI Release 同时附 `app-update.json`（真实 size/sha256）；
- CI（`.github/workflows/build.yml`）改 Gradle 构建；`public/app-update.json` 不再作为构建触发路径（避免「回填清单 → 重新构建 → sha 又变」的死循环）。

**⑤ 验证**
- `npm run test:native`（quickjs-emscripten 同引擎跑真实音源脚本）：56 个索引脚本，预跳过黑名单 10 个，沙箱内 46 个脚本执行成功 45、注册 40 个脚本、**208 个来源可用**、失败 1（聚合API接口(decrypt) 自检失败）、0 个死循环；
- `npm run test`（Playwright e2e）：6 通过 / 0 失败；
- 本地 Gradle `assembleDebug` / `assembleRelease` 编译通过；APK 校验：`com.carlx.music` / versionCode 301 / versionName 3.0.1 / 含 4 个 ABI 的 QuickJS `.so`；
- CI 构建成功并发布 GitHub Release v3.0.1（固定签名证书）。

**遗留 / 下一步**
- 树莓派侧 APK 与 `app-update.json` 由 Marvis 按交接单更新（本版起镜像文件名带版本号）；
- V3.0.2：搜索 + 取链 + 原生播放（Media3）。


## [2026-12-31] v3.0.0：整合 2.0.14/2.0.15 全部修复（恢复丢失功能 + 在线加载 + 离线提示）

**背景**：v2.0.12「基于远程 v2.0.11 继续」时把本地 12 月 15 日加的一批功能覆盖掉了（它们只活在 `git stash@{0}` 里）——智能测速排序、跨源回退取链、音质自动降级、接口失效源黑名单、网络/播放诊断、APK 在线加载壳。再加上车机装的是旧 APK/旧内嵌资源，用户侧表现为「搜不到歌、诊断只剩一点点、铭牌没了」的「原始状态」。本版一次性全部恢复并补齐：

**① 恢复智能测速排序（smartRank）**
- `testSourceSpeed` 测速结果写入 `smartRank`（`car_lx_src_rank`），按 ms 排序取前 3 个最快源；
- `doSearch` 改两波：第一波 = 自建源 + 最快 3 源（有结果即止）；第一波 0 结果才自动扩展第二波全部音源（延续现有「先到先显示」增量渲染与 16 并发池）。

**② 恢复跨源回退 + 音质自动降级**
- `fetchDirectUrl` 按「选定音质 → 320k → 128k」阶梯取链，http 链接自动升级 https；降级时 toast 提示；
- 新增 `crossSourceResolve`：本源取链失败 → 按优选榜换 6 个源搜同名同歌手再取链；在 `buildPlayCandidates`（无候选时）与 `loadAndPlay`（全部候选失败后）两处兜底。

**③ 恢复接口失效源黑名单**
- `KNOWN_BAD_SOURCES`（非常刀 v5 / 西瓜聚合 / 全豆要 / 裤佬 ×2 / 杰翔 ×2）在未显式配置开关时默认关闭，设置里仍可手动开启。

**④ 恢复诊断能力**
- 新增「深度诊断」：全源并行搜索实测（不抽样）+ 连通性分层报告；
- 新增「播放诊断」：样本歌 → 取链 → 直连/反代分别用 Audio 实测；
- 设置页按钮：开始检测 / 深度诊断 / 播放诊断 / 上报 / 复制 / 导出。

**⑤ APK 壳恢复「在线优先」+ 离线模式提示（治 B1/B2）**
- `MainActivity` 恢复 `REMOTE_URL=https://carmusic.chrishub.top/`：打开即拉线上最新版（网页更新即时生效，无需重装）；
- 加载中显示「正在连接」遮罩；`onReceivedError` → `handleMainFrameError()`：原生 HTTP 探活，可达重试 ≤2 次，真不可达才切内置兜底，并在顶部常驻「离线模式 · 当前为内置旧版」横幅 + toast（不再静默退回旧版让人误以为功能没了）；
- 令牌在每次 `onPageFinished` 重新注入；新增 `NativeBridge.getToken()` 同步兜底（页面重载后 `window.CARLX_TOKEN` 不丢）。

**⑥ 版本号**：`3.0.0` / versionCode `300`（app.js、manifest、MainActivity、build.yml、package.json、app-update.json 全端点同步）；`?v=` 推进到 `20261231`。

---

## [2026-12-27] v2.0.13：修「加载音源卡死主线程」致命 bug + Playwright e2e 回归测试

**根因**：v2.0.12 合并进来的部分混淆音源脚本，在 `lx-runtime.js` 的 `new Function` 沙箱里执行时会**死循环、永久阻塞主线程**——网页、车机 WebView(Chrome74)、headless 测试全平台一致卡死，表现为「页面白屏 / 点击无响应 / 侧栏一直停在「加载音源中」」。逐个脚本超时实测（`new Function` 3.5s 未完成即判定死循环）定位到两类元凶：

- **jsjiami.com 混淆**（3 个）：`aya音源v1.0.2（QQ无下载/无法下载）.js`、`聚合API接口2.0.js` —— `while(!![])` 反篡改自校验死循环；
- **obfuscator.io 混淆**（5 个）：`fish-music1.9.0.js`、`lx-玉宁熙1.2.5.js`、`xinghai-music-sourcev2.3.20.js`、`星海音乐源 v3.2.22/23.js` —— `_0x` 字符串移位自解密，被 esbuild 降级改写后移位错乱死循环；
- **md5 防篡改自毁**（2 个）：`lx-music-source V3.0.js`、`公众号音源2.js` —— `rHash(md5(name+description)) != 1494383538` 即 `while(true){ i.push(rawScript.repeat(10000)) }` 死循环+内存爆炸。

**修复（三层防护）**：
1. `public/lx-runtime.js` 的 `loadScript` 在 `new Function` 执行前加静态特征检测 + 显式黑名单，命中即跳过执行并记入诊断（不阻塞主线程）；
2. `gen-sources-bundle.js` 构建期排除这 10 个脚本（56 → 46 个脚本，201 个可用来源）；
3. 重新生成 `sources-bundle.js`，`index.html` 资源 `?v=` 推进到 `20201215` 强制刷新旧缓存。

**新增 `npm run test`（Playwright + 系统 Chrome 真实浏览器 e2e）**：`test/e2e.mjs` 覆盖整条链路 —— ① 加载页面+音源就绪（断言 201 来源）② 搜索「晴天」出结果 ③ 点行内 ▶ 取链（断言 `audio.src` 被赋值为 http 地址）④ 检查更新（断言拉到远端清单，显示「已是最新版本」）。`bash test/run.sh` 自动起服务 → 跑测试 → 收尾。实跑结果：**6 项通过 / 0 失败**。

## [2026-12-27] v2.0.12：合并 my-lx-music 备份仓（音源 47→56）+ 布局修复 + 自动更新缓存修复 + 移除公开令牌

本版四件事：

1. **合并备份仓**：`my-lx-music` 备份仓的 9 个音源并入本仓库（aya×2、fish-music、lx-玉宁熙、sixyin、念心、独家音源-v8/v9、墨澜 v2.3.8），音源总数 47 → 56，全部通过 esbuild ES2019 降级转译与语法校验。my-lx-music 保留作为洛雪官方客户端安装包的 Release 存档（README 已加归档说明）。
2. **布局修复**：底部播放条在 800px 级窄车机上时间戳叠压为 `00:0000:00`——`#np-info` 的 `flex: 0 0 240px` 不可收缩挤压进度条所致；改为 `flex: 0 1 240px; min-width: 120px` 并给进度条区加 `min-width: 132px`，时间戳加 `flex-shrink: 0`；窄屏断点下歌名区收窄到 170px、控制键与封面同步缩小。另修复「关于」文案写死 v2.0.5 不随版本走（改为 `renderUpdateUI()` 动态渲染 `APP_VERSION`）。
3. **「无法自动更新」缓存根因**：`index.html` 引用全部无版本号 + 静态资源 `max-age=3600`，发新版后浏览器（车机 WebView 尤甚）最长 1 小时拿旧文件，普通刷新无效。改为三级缓存：HTML `no-cache`；带 `?v=` 的资源 30 天 `immutable`（版本号变 URL 变，天然失效）；无版本号资源 5 分钟。资源引用统一加 `?v=20201214`。
4. **安全修复**：同步令牌 `carlx_9f3d…` 自 v2.0.5 起明文硬编码在公开仓库 `public/app.js`，任何人都可调用自有服务的同步读取接口。改为壳层注入：`build-apk.sh` 从环境变量/`android/signing/carlx-token.txt` 读令牌写入 assets，`MainActivity` 页面加载前 `evaluateJavascript` 注入 `window.CARLX_TOKEN`，`app.js` 从 window 读取；公开仓库不再出现明文。未配置令牌时 APK 其余功能不受影响（同步读取侧不可用）。

## [2026-12-27] v2.0.11：修「车机上点检查更新没反应」——串行拉清单最坏 22 秒才回话

车机停在 v2.0.6，「检查更新」按下去没有任何反应。逐层排查后确认这不是按钮没绑上，而是**等待期间界面几乎不动**：

- 按钮绑定本身正常：`index.html` 的 `id="btn-check-update"` 与 `app.js` 的 `$('#btn-check-update')` 完全对得上，`bindEvents()` 位于 `boot()` 音源 `try/catch` 之外，音源全崩也不会跳过绑定。
- 原生桥也正常：`MainActivity.httpRequest` 自 v2.0.1 起任何异常都会回一次 JS，`bridgeHttp` 另有 `timeout+3000ms` 兜底，不会永久卡死。
- 真正的问题是**串行**：`fetchUpdateManifest()` 依次请求「自有服务」和「GitHub raw」，每个 8s 请求 + 3s 桥兜底，**最坏 22 秒**才有结果。这 22 秒里界面只有一行小字停在「正在检查…」，车机上等同于按了没反应。
- 另一个独立症状：v2.0.6 的「立即更新」是 `openUpdateUrl()` → `NativeBridge.openUrl` → **车机没有系统浏览器**，点了必然静默无响应。该路径在 v2.0.7 已改为应用内 DownloadManager 下载并自动拉起安装器。

### 本版改动

1. **清单源并行竞速**：两个源同时发起，谁先返回 `version` 用谁，最坏等待从 22s 降到 11s（Node 实测：`22002ms → 11001ms`）。
2. **点击即时反馈**：按下瞬间 `toast('正在检查更新…')` 并把按钮置灰，完成/失败各给一句 toast，不再只依赖一行小字。
3. **防重复点击**：`updateChecking` 互斥，连点不会让多个请求互相覆盖界面文字。
4. **`<label>` 绑定**：给「检查更新」文字标签补 `for="btn-check-update"`，点到文字也能触发。
5. **版本串统一**：`APP_UA` 与断网兜底清单从滞留的 `2.0.9` 更正为 `2.0.11`。

### 验证

Node 探针（acorn 抽取 `fetchUpdateManifest`/`checkUpdate` 真实函数体，三种桥接场景）：

| 场景 | v2.0.10 | v2.0.11 |
|---|---|---|
| 原生桥永不回调 | 22002 ms，两源各 11s 串行超时 | **11001 ms**，并行超时，明细齐全 |
| 桥回调网络错误 | 44 ms，返回失败 | 21 ms，返回失败 |
| 桥回调 200 清单 | 20 ms，识别成功 | 20 ms，识别成功 |

APK：435,172 B，versionCode 211 / versionName 2.0.11，签名 `8534856b...4ef6c8`（与原固定签名一致，可直接覆盖安装），SHA256 `95b4928ce917b6a15a634f9d9a84758665f1f539ff802ef1646f1930d5512e77`。

## [2026-12-27] v2.0.10：找到「网页/模拟器能播、车机播不了」的共因——每个音源脚本都在执行前就崩了

用户明确反馈「模拟器上或者网页上都能正常播放，就是到车里不行」。拉取线上诊断后发现：**网页版（QQBrowser/Chrome 146）、模拟器（vivo V2366GA / Android 15 / Chrome 110）两份报告的结论完全一致**，并不是车机独有：

```
脚本总数: 47 / 执行成功: 0 / 注册成功: 0 / 可用来源: 0
加载失败: 无
执行成功但未注册任何来源 20 个：ChrisHub自建源.js | HYWmusic_... | HelloWorld音源...
启用状态: 脚本 47/47 · 来源 0/0
```

「执行成功 0」而「加载失败 无」是自相矛盾的，说明异常根本不在 `loadScript` 内部的 try 里。

### 真因：`scope.name = ...` 每次都在 try 之外抛 TypeError

`lx-runtime.js` 为每个音源脚本建独立作用域：

```js
const scope = Object.create(realGlobal);   // realGlobal === window
scope.name = scriptInfo.name || name;      // ← 这里
```

`window.name` 是 Window 上的**访问器属性**，其 setter 内部要求 `this` 是真正的 Window 实例。对以 window 为原型的派生对象赋值时，原型链上的 setter 被调用、`this` 却是 `scope`，于是抛：

```
TypeError: Illegal invocation
```

这行位于 `loadScript` 的 `try` 之前，异常直接冒泡到 `app.js` 的 `catch (e) { console.error('加载音源失败', ...) }` —— **只进浏览器控制台，不进 `loadStat.failed`**。所以诊断永远显示「失败 无、来源 0」，把真因完整掩盖了。

Node 里模拟时 `window` 是普通对象、没有这个访问器，因此本地一直「46 成功 / 44 注册」，线下验证全绿却与真机不符。

### 最小复现（真浏览器实测）

```
A 赋值 name        -> 抛错 TypeError: Illegal invocation
B defineProperty   -> 成功 name=demo-script
赋值 lx/env/global/process/Buffer/require -> 均正常
```

只有 `name` 一个属性有问题，其余赋值无害——因此修复面很小。

### 修复内容

| 文件 | 改动 |
|---|---|
| `public/lx-runtime.js` | scope 的所有自有属性改用 `Object.defineProperty` 创建，绕开原型链访问器；`window.lx` 的临时替换同样改为 `defineProperty`，并在 `finally` 按原属性描述符还原（宿主注入访问器时也不会再炸） |
| `public/app.js` | 新增 `state.appLoadErrors`，把宿主层（`loadScript` 之外）的异常写入诊断报告；诊断新增「宿主层加载异常」段 |
| `deploy/carlx-api/server.js` | 酷我→网易云同曲映射候选数 10 → 30（前 10 条常全是翻唱），失败信息带上候选条数，便于区分「搜索无结果」与「有结果但歌手对不上」 |
| 版本号 | `AndroidManifest` 210 / 2.0.10、`MainActivity.APP_VER`、`index.html`、`app.js` 同步 |

`SETTINGS_VER` 保持 209 不动：v2.0.9 已做过一次「音源开关恢复全部启用」迁移，本版不应再重置用户手动关闭的选择。

### 影响范围

v2.0.7 引入 per-script scope 起，**所有真实浏览器环境**（网页、模拟器、车机）都是 0 可用来源。历史诊断里 2.0.5 时代的「46/38/36/187」是引入该逻辑之前的数字。

### 产物与验证

- APK：`435,172 B` / versionCode 210 / versionName 2.0.10 / SHA256 `9c30e27f960b529b6910196ee45c2948dc454a49170c68a7374e8528b8403163` / MD5 `7059e72694d4df3c405fe6f3898cfea6`
- 签名证书 SHA-256：`8534856bb2435a724182c18700092b3561899617eba5acab4044e7cced4ef6c8`（与固定签名一致，可直接覆盖安装）
- APK 内资源校验：`app.js` 含 `APP_VERSION = '2.0.10'` 与 `appLoadErrors`、`lx-runtime.js` 含 defineProperty 修复、`index.html` 为 v2.0.10、`sources-bundle.js` 47 条
- 清单：`aapt2 dump badging` → `versionCode='210' versionName='2.0.10'`
- 线上：完整下载 435172 B / 2.46s / 哈希匹配；`Range: bytes=100000-100999` → `HTTP 206`、`Content-Range: bytes 100000-100999/435172`
- 服务端：`docker restart carlx-api` 后容器 Up

## [2026-12-26] v2.0.9：找到「2.0.0 能听、升级后一直播不了」的真因——音源被历史测速自动关掉了

用户反馈「我之前 2.0.0 版本是可以听的」，此前把问题归到「第三方音源失效」。这条信息推翻了该结论，逐版本比对后定位到真正被忽略的一层。

### 版本比对结果：音源与运行时对 2.0.0 → 2.0.5 完全没变

| 构建 | sources-bundle.js | lx-runtime.js | app.js |
| --- | --- | --- | --- |
| 2.0.0（12/19） | `1c10d8f73ade` | `ab1b339c2a19` | `65ad1cc3b761` |
| 2.0.5（12/25） | `1c10d8f73ade`（**同一份**） | `ab1b339c2a19`（**同一份**） | `1e7deea2dfe8` |
| 2.0.8 | `04bb34976b86` | `c1d8c1609c8d` | `91d6d347bf8c` |

2.0.0 与 2.0.8 的音源脚本是同一套 46 个（2.0.8 的 47 个只多了 `ChrisHub自建源.js`）。既然包内音源一模一样，「2.0.0 能听、之后不能听」就不可能是音源退化。

### 真因：`applySpeedResult()` 把音源批量关掉并写进 localStorage，之后谁也没再打开

| 版本 | `applySpeedResult` | `testSourceSpeed` | `enabledScriptIds` 自动写入 |
| --- | --- | --- | --- |
| 2.0.0 | 0 处（**没有测速功能**） | 0 处 | 无 |
| 2.0.5 | 2 处（定义 + 调用） | 3 处 | **有，自动关源并持久化** |
| 2.0.8 | 1 处（仅定义，已不调用） | 3 处 | 无（但不恢复） |

故障链：

1. 2.0.0 全新安装 → `enabledScriptIds = null` → **全部音源启用** → 能搜能播
2. 2.0.4/2.0.5 新增音源测速，按「最快源 ×2」阈值自动关闭音源，并 `saveSettings()` 写进 localStorage；车机弱网、或关键词暂无结果时，接口通但没结果的源被判成失效
3. 2.0.6 起停用自动关源（只展示结果），但**从不恢复已经被关掉的源**；`ensureNewScriptsEnabled()` 只补「本次新增脚本」，对已被关闭的老脚本无效
4. 2.0.7/2.0.8 修好了 `lx.utils` 与 `Promise.any`，脚本"能加载了"，但**能加载 ≠ 被启用** —— 大部分脚本仍停在关闭状态，于是依旧「搜不到、播不了」

这解释了 v2.0.7 车机诊断里「187 个来源可用，实测只有 ChrisHub +25、酷我 +2 有结果」的怪象：注册数是全量，实际参与搜索的只有被启用的少数几个。

### 修复

1. **音源开关一次性迁移**（`SETTINGS_VER = 209`）：从旧设置版本升级上来时，`loadSettings()` 把 `enabledScriptIds` 恢复为 `null`（全部启用），并记录原设置版本号 `srcResetFromVer` 进诊断。本版用户手动关闭的选择不会被重置。
2. **把「启用状态」纳入诊断**：新增 `reportSourceEnableStat()`，启动日志与诊断报告输出「启用状态: 脚本 x/47 · 来源 y/233」，低于总数时直接提示「有脚本处于关闭状态，搜不到歌时先看这里」。
3. 版本号 `2.0.8(208)` → `2.0.9(209)`，`APP_UA` 同步。

### 验证

| 项 | 结果 |
| --- | --- |
| 开关迁移单测（抽取 `loadSettings` 函数体，vm 实跑） | **5/5 通过**：旧设置(无ver)+仅3个脚本 → 恢复全部启用；旧设置未动过开关 → 保持；新版(ver=209)手动关闭 → 保留用户选择；ver=205 部分启用 → 迁移；新版全部启用 → 保持 |
| `node --check` 语法 | 通过 |
| APK 内资源校验 | 18 项全过（版本号 2.0.9 / UA / SETTINGS_VER / 迁移逻辑 / saveSettings 写 ver / reportSourceEnableStat / 启动调用 / 诊断行 / index.html / bundle 47 源 / 7 处 Promise.any / lx-utils / installPolyfills） |
| 原生壳 `APP_VER` | dex 内已是 `2.0.9`，无 `2.0.8` 残留（首轮构建漏改，与 v2.0.7 同一个坑，已重建） |
| 签名证书 SHA-256 | `8534856bb2435a724182c18700092b3561899617eba5acab4044e7cced4ef6c8`（与历史一致，可覆盖安装） |

### 产物

- APK：435,172 B，versionCode 209 / versionName 2.0.9
- SHA256：`57736fa751e8fad50eb61e1e966d96d131abc89b1ed6899fca4bb705beecf6cc`
- MD5：`43d0862976b4c76347f0f7ce6d322b58`
- 线上 `/app-update.json`：version 2.0.9 / code 209 / size 435172 / 真实 sha256
- 线上 APK 完整下载校验：435172 B / 5.46s / 79.6 KB/s / 哈希 PASS

### 顺带记录

- 部署期间 `carlx.chrishub.top` 公网下载一度 0 字节卡死（cloudflared 在 `14:16Z` 报 QUIC `timeout: no recent network activity` 后重连 lax13），链路恢复后重测 79.6 KB/s 正常，非应用侧问题。
- 备份：远端 `CarLXMusic-android-2.0.8.apk.bak`、`app-update.json.bak-2.0.9pre`；本地 `temp/backup-209/`。

### 回滚

- APK：`cp data/CarLXMusic-android-2.0.8.apk.bak data/CarLXMusic-android.apk`
- 清单：`cp data/app-update.json.bak-2.0.9pre data/app-update.json`
- 源码：`temp/backup-209/app.js.bak-208`、`AndroidManifest.xml.bak-208`


## [2026-12-26] v2.0.8：能搜到、点了播不了的第二真因——车机 WebView 缺 ES2021 运行时

v2.0.7 修完「脚本加载即崩」后，加载层从 38/47 提到 46/47，但播放仍可能失败。继续按层排查播放链路，发现**加载层正常、搜索层正常、播放取链层失败**，根因与音源本身无关。

### 真因：音源 bundle 里有 7 处取链主路径调用 `Promise.any`，而车机 Chrome 74 没有这个 API

`Promise.any` 是 Chrome 85+ 才有的 API。车机 WebView 固定为 Chrome 74 内核，调用时抛 `TypeError: Promise.any is not a function`；音源脚本内部用 `try/catch` 包住，异常被吞掉后统一改写成「所有API均失败」或「未找到可用fallback链」，最终在界面表现为「无法播放」。

出现位置（`public/sources/` 中 8 个脚本，bundle 内共 7 处调用）：

| 脚本 | 用途 |
| --- | --- |
| stellarwave-v4.0.2.js | 音源 API 竞速取链 |
| 非常刀 v5.js | 后端链竞速取链 |
| 西瓜聚合.js | 多后端并发取链 |
| 回避聚合V0.0.1.js | 回退链竞速 |
| 栖弦Dev1.1.2蛊.js | 平台回退链 |
| 全豆要-聚合音源-V4.1.js | 竞速取链 |
| HelloWorld音源(中秋快乐).js | 并发取链 |
| stellarwave-v0.0.14.js | 并发取链 |

### 修复：`lx-runtime.js` 注入 12 项 ES 运行时垫片

垫片在音源脚本加载前执行，全部用 ES5 写法（避免垫片自身在老内核报语法错）：

`Promise.any`、`Promise.allSettled`、`AggregateError`、`String.prototype.replaceAll`、`Array.prototype.at`、`String.prototype.at`、`Array.prototype.findLast`、`Array.prototype.findLastIndex`、`Object.hasOwn`、`Object.fromEntries`、`queueMicrotask`、`structuredClone`、`globalThis`（兜底）。

垫片结果写入 `window.__LX_POLYFILLS__`，便于诊断上报。

### 验证

| 项目 | 结果 |
| --- | --- |
| 垫片单元测试（Chrome74 模拟环境） | **15/15 通过**（Promise.any 竞速/全失败 AggregateError.errors/空数组、allSettled、replaceAll 字符串与函数、Array.at、findLast(Index)、Object.hasOwn、fromEntries、structuredClone、queueMicrotask） |
| 47 个音源脚本加载统计（删除全部新 API 的模拟环境） | 46 成功 / 44 注册 / 233 来源，**与原生 Node 环境完全一致**（零回归） |
| 对照：v2.0.6 客户端运行时（无 utils 注入） | 38 成功 / 36 注册 / 188 来源 / 失败 9，与车机诊断 38/36/187/9 吻合，模拟环境可信 |
| APK 内资源校验 | 12 项全过（版本号、垫片存在、utils 注入、铭牌、bundle 7 处 Promise.any） |
| 签名 | 证书 SHA-256 `8534856b…ef6c8` 与历史一致，可覆盖安装 |

### 产物

- APK：435,172 B，versionCode 208 / versionName 2.0.8
- SHA256：`9a792d8c80f1996fdaac930df413833e93285fe59bacaf71f683c278df038886`
- MD5：`6ba4d6dbe10a3cdac20fba33711d0e19`
- 线上清单与包完整下载校验：均 PASS

## [2026-12-26] v2.0.7：不是「音源失效」，是运行时缺能力 + 酷我直链降级

用户反馈「车机仍提示无法播放 / 所有音源均失效，但电脑上洛雪能播同一批音源」，明确不认可粗颗粒度的「音源失效」结论。按其要求把故障拆到可定位的层级，最终找到两个互不相干、但叠加后表现为「全部不能播」的真因。

### 真因一：9 个音源脚本在车机运行时缺 `lx.utils` / `lx.currentScriptInfo`

| 项目 | 车机实测（v2.0.6 诊断 20261226-095727） |
| --- | --- |
| 脚本执行 | 47 个中成功 38，失败 9 |
| 注册来源 | 36 个脚本注册、187 条来源 |
| 失败信息 | 全部是 `Cannot read property 'crypto'/'buffer'/'name' of undefined` |

失败脚本（lx-music-source V3.0、monster、公众号音源2、小熊猫、废材公社、無名、聚合API接口×2、墨澜）依赖洛雪**桌面版**运行时提供的能力：

- `globalThis.lx.utils.crypto`：`md5` / `aesEncrypt` / `rsaEncrypt` / `randomBytes`
- `globalThis.lx.utils.buffer`：`from` / `bufToString`
- `globalThis.lx.currentScriptInfo`：`name` / `description`（部分脚本用它做防改名校验）

桌面版是 Node 环境自带这些能力，车机 WebView(Chrome 74) 没有 → 脚本一加载就抛错、一个来源都不注册。**这就是「电脑上能播、车机上全挂」的差异点**，与「音源失效」无关。

修复：新增 `public/lx-utils.js`，用纯 JS 实现 md5 / sha1 / AES(128/192/256, ECB/CBC, PKCS7) / RSA(PKCS#1 v1.5) / buffer 编解码，并在 `lx-runtime.js` 中注入 `utils`、`currentScriptInfo`（从脚本文档注释解析 `@name`/`@description` 等），同时补 `global`/`process`/`Buffer`/`require('crypto'|'buffer')` 与执行期 `window.lx` 切换。

实测（Node 模拟同一运行时，47 个脚本全量加载）：

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| 脚本执行成功 | 38 | **46** |
| 注册来源数 | 187 | **232** |
| 失败脚本 | 9 | 1（`聚合API接口(decrypt)` 自身服务端已停服） |

单元校验：md5/sha1/aes-128-cbc/aes-256-cbc/aes-128-ecb/buffer 编解码/RSA 往返共 16 项与 Node `crypto` 逐字节一致。

### 真因二：酷我官方取链接口已整体降级为「固定占位曲」

实测（同一时刻连续请求）：

| rid | 曲目 | antiserver 返回 |
| --- | --- | --- |
| 118990 | 发如雪 | `.../n1/69/32/588957081.mp3` |
| 228908 | 晴天 | `.../n1/69/32/588957081.mp3` |
| 999999999 | 不存在 | `.../n1/69/32/588957081.mp3` |

任意 rid 都返回同一首占位 mp3。这也解释了此前「点 A 放 B」的风险。修复策略：

1. 取链加占位曲指纹识别（已知文件名 + 运行时动态识别「两个不同 id 解析到同一 URL」）。
2. 酷我 rid 不再用于其他平台同 id 查询（id 空间独立），改为按「歌名 + 歌手」在网易云做**严格匹配**（歌名相近 + 歌手交集才算命中，宁可判无源也不播错歌），命中后走网易云 `outer/url` 取流，并缓存 6 小时映射。
3. 搜索改双源合并（`platform=auto`）：网易云在前（可直接播放），酷我补充元数据更准的原唱，交错输出、按去重键合并。
4. 保留自有域名音频反代 `/api/lx/audio`（Range/206），车机不再直连音乐站 CDN。

### 其他修复

5. **在线更新查不到新版本**：`isNewerVersion()` 此前把 `remote.versionCode`（安卓整数口径 206）与 `versionCodeOf('2.0.6')`（语义化口径 20006）混比，`206 > 20006` 永假。改为先比语义化 `version`，同口径时再比整数 code。
6. **应用内下载安装**：原生新增 `downloadApk()`（系统 DownloadManager + 下载完成广播拉起安装器），设置页按钮改为「下载并安装」，不再依赖车机浏览器。
7. **`APP_VER` 2.0.5 → 2.0.7**：此前原生壳版本未同步，导致 UA 与 `diagInfo.app` 一直报旧版本，误导排查。
8. **报错颗粒度**：播放失败按阶段输出（取链超时 / 音源无取链能力 / 链接无效 / 音频网络错误 / 解码失败 / 加载超时），并列出每条已尝试途径；自检结论分「加载层 / 搜索层 / 播放层」。
9. **音频路由设置**：新增 auto / 直链 / 反代三档，auto 为直链优先、失败自动换反代。
10. **自检新增音频链路实测**：服务端 `/api/lx/probe` 验证上游直链 + 车机拉 `/api/lx/audio` 验证自有域名取流，两路合并判断是 CDN 问题还是车机问题。

### 构建与发布核验

| 项 | 值 |
| --- | --- |
| APK 大小 | 431,076 B（上一版 414,628 B） |
| SHA256 | `5fa469c21239ed3811611566a6dbd4d293cb208001abcccdecbd182d15ac800e` |
| versionCode / versionName | 207 / 2.0.7 |
| 签名证书 SHA-256 | `8534856bb2435a724182c18700092b3561899617eba5acab4044e7cced4ef6c8`（与历史一致，可覆盖安装） |
| 线上清单 | `/app-update.json` → version 2.0.7 / code 207 / size 431076 / 真实 sha256 |
| APK 内嵌清单 | size=0、sha256=""（避免「清单记录自身哈希」悖论，实际校验以线上清单为准） |

服务端 `carlx-api`：新增 `/api/lx/audio`、`/api/lx/probe`，`/api/lx/url` 支持 `proxy=1` 与 `name`/`singer` 入参；备份 `server.js.bak-2.0.7pre`、`server.js.bak-2.0.7agg`。

### 回滚

- 服务端：`cp server.js.bak-2.0.7pre server.js && docker restart carlx-api`
- APK：`cp data/CarLXMusic-android-2.0.6.apk.bak data/CarLXMusic-android.apk`
- 清单：`cp data/app-update.json.bak-2.0.6 data/app-update.json`

## [2026-12-26] v2.0.6：车机搜不到歌的根因修复

### 问题定位（依据车机诊断报告 carlx-diag-1798260063649 / 1798260090512）

| 观测项 | 车机实测结果 | 判定 |
| --- | --- | --- |
| 版本 / 设备 | v2.0.5，BYD DiLink3.0，Android 10，WebView Chrome 74 | 正常 |
| 网络 | baidu / carlx.chrishub.top 探测与 HTTP 均 200 | 正常 |
| 音源加载 | 46 个脚本，执行成功 37，注册成功 35，可用来源 186 | 表面正常 |
| 实测搜索 | 汽水 VIP 404、咪咕/酷我 未找到、网易云/QQ `UnknownHostException: api.qs.la` | **全部失败** |
| 测速 | 三次「全部音源测速失败，保持原有设置」 | 失败 |
| 歌词 | lrclib.net 多次 404 | 失败 |
| 诊断上报 | `POST /api/diag` 两次 401「token 无效」 | 失败 |

结论：不是没网、也不是音源没加载，而是**所有第三方音源的上游接口都已失效或域名解析不了**（`api.qs.la` 已 NXDOMAIN），诊断自检仍把它们判为「异常项 无」，掩盖了真实故障。

### 变更内容

1. **新增内置音源 `public/sources/ChrisHub自建源.js`**：搜索 / 播放直链 / 歌词全部走自有后端，不再依赖第三方域名。
2. **服务端 `carlx-api` v2.0.6**：新增 `/api/lx/search`、`/api/lx/url`、`/api/lx/lyric`（酷我为主、网易云兜底，含伪 JSON 兼容与歌词定位）；`/api/diag` POST 取消 token 校验（读取侧仍校验）。
3. **搜索改「先到先显示」**：原逻辑 `Promise.all` 必须等最慢音源超时（最长 25s）才渲染；现改为工作池（并发 16）+ 单源 12s 截断 + 增量渲染（节流 800ms）+ 自建源优先 + 搜索序号丢弃过期结果。
4. **测速不再自动关闭音源**：`applySpeedResult()` 停用，改为只展示结果；避免弱网下把可用源批量关掉、越测越少。
5. **测速关键词** `测试` → `晴天`。
6. **新增音源脚本默认启用**（`ensureNewScriptsEnabled()`），老用户的历史开关设置不会挡住新源。
7. 版本号 `2.0.5(205)` → `2.0.6(206)`，`APP_UA` 同步。

### 构建与发布核验

- APK：`CarLXMusic-android.apk`，414,628 B，SHA256 `3482344262841a5728fae3af7f7c9f0f9065466a57d891f5b7b07a7a5d71e796`
- 签名证书 SHA-256 `8534856BB2435A724182C18700092B3561899617EBA5ACAB4044E7CCED4EF6C8`（与 2.0.5 一致，可覆盖安装）
- versionCode 206 / versionName 2.0.6
- 音源 bundle：47 个脚本，语法降级 es2019 全部通过（车机 Chrome 74 可解析）
- 端到端模拟（Node 模拟车机 NativeBridge + IPv4 + UA）：搜索「晴天」返回 25 条，首条 `228908 / 叶惠美`，直链 Range 校验 HTTP 206 `audio/mpeg`，歌词返回 65 行 LRC

### 回滚方式

- APK：`android/build-206-r3/CarLXMusic-android-2.0.6-draft.apk`（上一版 2.0.6 草稿）与 `android/build-205-1225222429/CarLXMusic-android-2.0.5.apk`
- 服务端：树莓派 `/home/chris/data/carlx-api/server.js.bak-2.0.5`（回退后 `docker restart carlx-api`）
- 线上数据：树莓派 `/home/chris/data/carlx-api/data/backup-2.0.5-20261226-135817/`

---

## [2026-12-26] CI 自动构建恢复

### 变更内容

- 仓库 Actions Secrets 已写入固定签名凭据：
  - `CARLX_KEYSTORE_B64`（`android/signing/keystore_b64.txt`，3456 字符，解码 2590 字节，与 `carlx-release.p12` 逐字节一致）
  - `CARLX_KEYSTORE_PASS`（固定签名口令）
- `.github/workflows/build.yml` 恢复 `push` 触发（`branches: [main]`），保留 `workflow_dispatch` 手动触发；触发路径仍限定为工作流、网页源码、Android 源码与构建脚本相关文件。
- 顶部注释更新为「push 自动构建已恢复」，说明 Secrets 已于 2026-12-26 配置。

### 构建验证

| 序号 | Run ID | 触发方式 | 提交 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | 51813154109 | workflow_dispatch | 4998f69e | 失败（Secrets 为空，签名步骤中止） |
| 2 | 51871707841 | workflow_dispatch | 4998f69e | 成功，全部 11 步通过 |
| 3 | 51875671514 | push（本次提交） | 8ad0626c | 成功，全部 11 步通过 |

CI 产物核验（run 51871707841）：

- 版本：`versionCode 205` / `versionName 2.0.5` / `package com.carlx.music`
- 签名证书主体：`CN=CarLXMusic, O=Car, C=CN`
- 证书 DER SHA-256：`8534856BB2435A724182C18700092B3561899617EBA5ACAB4044E7CCED4EF6C8`（与固定证书一致）
- APK 含 v2/v3 签名块，`META-INF/CARLX.RSA` 存在

### 回滚方式

- 撤销自动构建：把 `.github/workflows/build.yml` 中 `push:` 段重新注释，仅保留 `workflow_dispatch`。
- 撤销 Secrets：仓库 Settings → Secrets and variables → Actions 删除 `CARLX_KEYSTORE_B64`、`CARLX_KEYSTORE_PASS`。
- 文件级回滚：`git revert e14ed2b`（本地）/ `git revert 8ad0626c`（远端提交对象）。
*（内容由AI生成，仅供参考）*
*（内容由AI生成，仅供参考）*
