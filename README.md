---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: c1bee0fe32bcc558a94d05805cc22308_618d4815013a11f29b6352540072b1e8
    ReservedCode1: ZXezLs4BbP1+uFcpu6t3xKDhT3wtjcjD8HTBVTYmdgw7hCYX4B30lHoUsLKeieUR+OYJlCpjI+U+mhEONqpDDZvAEw4vnySNBirillMO0GgFTFCwydEf8nU9wI14ZWEvaUf4777RdT1SGIVIJYY0UmCnjARiJ6/oE1XVxxzVT0WsH169HVhOOOMOBtU=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: c1bee0fe32bcc558a94d05805cc22308_618d4815013a11f29b6352540072b1e8
    ReservedCode2: ZXezLs4BbP1+uFcpu6t3xKDhT3wtjcjD8HTBVTYmdgw7hCYX4B30lHoUsLKeieUR+OYJlCpjI+U+mhEONqpDDZvAEw4vnySNBirillMO0GgFTFCwydEf8nU9wI14ZWEvaUf4777RdT1SGIVIJYY0UmCnjARiJ6/oE1XVxxzVT0WsH169HVhOOOMOBtU=
---

# 车载洛雪音乐（Car LX Music）

[![GitHub](https://img.shields.io/badge/GitHub-chrisaihub%2Fcar--lx--music-181717?logo=github)](https://github.com/chrisaihub/car-lx-music)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Android](https://img.shields.io/badge/Android-5.0%2B-3ddc84?logo=android&logoColor=white)](https://github.com/chrisaihub/car-lx-music/releases)

将洛雪音乐（LX Music）改造为**车规级车载大屏播放器**的完整封装版本：
安卓车机 APK + 零依赖 Node 服务 + 车机大屏触控界面，开箱即用。

> 基于 [chrisaihub/my-lx-music](https://github.com/chrisaihub/my-lx-music) 中的 46 个洛雪音源脚本重新封装。
> 本项目代码以 MIT 协议开源，仅供学习与个人自用，请支持正版音乐。

---

## 🆕 V3.0.4 原生版（技术路线 B：Kotlin + Compose + 内嵌 QuickJS + 树莓派统一后台）

> 从 3.0.1 起，APK 不再走 WebView 壳，而是**原生 Android 工程**（目录 `android/`，Gradle 构建）；
> 旧 `public/` 网页版继续保留为 Web 端（`https://carmusic.chrishub.top/`）。
> **3.0.2**：音源引擎换为 dokar `quickjs-kt`（驱动 JS Promise 微任务），落地**多源并发搜索 + 取链 + Media3 原生播放**。
> **3.0.3**：树莓派统一后台扩展 `carlx-api`（`/api/sync/v2` 条目级 LWW、`/api/songlist`、`/api/history`、`/api/music-url`），车机端 SQLite 离线缓存 + **收藏 / 歌单 / 播放历史 / 设置多端同步** + 「我的」页。
> **3.0.4**：**网络/播放诊断**（五层自检 + 直连 vs 中继实测，一键复制/上报）+ **失效源黑名单**（7 个已知失效脚本默认关闭 + 测速失效标「接口失效」6h 复测 + 音源脚本开关）+ 「李杰秋专属」黄铜铭牌 + 离线模式横幅 / 深色启动窗口 / 冷启动首帧计时 + 搜索历史 / 播放模式（对齐 V3.0.0）。

| 项 | 说明 |
|---|---|
| 工程 | `android/`（AGP 8.5.2 + Kotlin 2.0.21 + Jetpack Compose，compileSdk 34 / minSdk 21） |
| 音源引擎 | QuickJS（`io.github.dokar3:quickjs-kt-android:1.0.0-alpha13`）跑洛雪音源脚本：`assets/js/lx-utils.js` + `native-lx-runtime.js`；清单来自 `/api/sources`，本地 12h 缓存；10 个会死循环的混淆/自毁脚本黑名单跳过 |
| 搜索（3.0.2） | 多源并发（每批 12 源）+ 后台智能测速排序（最快 3 源优选），第一波 0 结果自动扩全量；总截止 20s，`name\|singer` 去重，**增量上屏** |
| 取链与播放（3.0.2） | 音质阶梯降级（选定 → 320k → 128k）、http 自动升 https、自建中继兜底、跨源回退；`media3-exoplayer` + `media3-session` 1.4.1 后台播放（通知 / 媒体键 / 音频焦点），每条候选地址真实试播 |
| 在线自动更新 | 启动静默检查（4 个清单源取最高版本）→ 应用内下载（断点续传）→ SHA256 + 签名证书校验 → 自动拉起系统安装器；发现新版本默认自动下载并校验 |
| 多端同步（3.0.3） | 后台 `/api/sync/v2`（条目级 Last-Write-Wins、rev 增量、删除墓碑；集合 favorites/playlists/history/settings）+ `/api/songlist`、`/api/history`、`/api/music-url`；车机本地 SQLite 离线缓存，联网自动推拉；设置页填同步令牌（`X-Carlx-Token`）或构建期 `CARLX_SYNC_TOKEN` 注入 |
| 诊断与黑名单（3.0.4） | 设置页「网络与播放诊断」：网络诊断五层（应用源站 / 音源 API·自建服务 / 国内通道 / 国外通道 / 全源并行搜索实测）+ 播放诊断（样本歌 → 取链 → 直连 vs 中继 Range 字节实测），报告一键复制或上报 `POST /api/diag`（免令牌）；失效源黑名单：7 个已知失效聚合脚本默认关闭，测速失败/0 结果自动标「接口失效」（6h 复测），设置页可逐个重新启用 + 任意脚本开关；「李杰秋专属」铭牌；离线模式横幅 + 深色启动窗口（不白屏、冷启动首帧计时）；搜索历史（20 条）、播放模式（列表循环 / 单曲循环 / 随机播放） |
| 产物命名 | `CarLXMusic-v3.0.4-android.apk`（带版本号）+ `CarLXMusic-android.apk`（最新版别名）；CI Release 同时产出 `app-update.json`（真实 size/sha256） |
| 版本号入口 | `android/gradle.properties`：`CARLX_VERSION_NAME=3.0.4` / `CARLX_VERSION_CODE=304` |
| 签名 | 同包名 `com.carlx.music` + 固定签名证书，可直接覆盖 3.0.0 及更早版本，不丢数据 |
| 本地构建 | `./build-apk.sh`（需 JDK 17 + Android SDK platform-34 / build-tools 34；本地签名密钥库放 `android/signing/carlx-release.p12`） |
| 测试 | `npm run test:native`（QuickJS WASM 跑真实音源脚本：46 脚本 / 208 来源）、`npm run test:native:search`（搜索/取链协议单测）、`npm run test:server`（carlx-api 同步/歌单/历史/取链/诊断上报接口回归）、`npm run test:native:live`（真网联调，手跑）、`npm run test`（网页版 Playwright e2e） |

版本规划（V3.0.1 → V3.1.0 共 8 版，V3.1.0 前全部完成）见 `car-lx-music-PRD.md` 第七节。

---

## ✨ 改造内容

### 1. 功能（保留原有 + 新增自定义列表）
- ✅ 聚合搜索：一次搜索同时查 QQ / 网易 / 酷狗 / 酷我 / 咪咕 / 汽水 等平台（18 个可搜索来源并发）
- ✅ 播放：标准 / 高品质 / 无损 / Hi-Res 四档音质，音源自动回退
- ✅ 歌词：LRC 逐行滚动歌词 + 全屏播放页
- ✅ 封面：专辑图自动加载
- ✅ 播放队列：顺序播放、上/下一首、进度拖拽、记住进度
- 🆕 **搜索历史**：最近 20 条关键词存本地（localStorage `car_lx_search_history`），空态直接点芯片复搜，支持单条删除与一键清空
- 🆕 **新版歌词播放页**：网易云风格横屏布局（黑胶唱片旋转 + 逐行高亮歌词 + 点击歌词跳转 + 大进度条），歌词源不足时自动回退免费公开库 lrclib.net
- 🆕 **自定义列表**：新建 / 改名 / 删除歌单，收藏夹，歌曲可添加、排序（↑↓）、移除
- 🆕 **歌单导出**：一键导出为洛雪标准列表文件（`lx_list_part_列表名.json`），电脑/手机洛雪可直接导入
- 🆕 音源开关：46 个音源脚本可在设置里按需启停
- 🆕 **在线更新**：设置页「关于 / 更新」检查新版本，APK 由车机自己下载安装，无需重打包拷 U 盘

### 2. 车规级 UI
- 深色高对比主题（夜间不刺眼，白天看得清）
- 所有触控目标 ≥ 60px，播放键 82px，列表行高 92px
- 大字号（标题 23px+、全屏播放页 42px），一眼可读
- 横屏优先布局，适配 1280×720 / 1920×1080 等车机分辨率
- 无 hover 依赖，全部点按操作

### 3. 简化设置
只保留 5 项核心设置：**主题、音质、音量、记住进度、音源开关**。
原版复杂的网络代理、缓存、桌面歌词等设置已忽略。

### 4. 三种主题模式
- 🌙 夜间：深色高对比
- ☀️ 白天：浅色高对比
- 🌗 **自动（默认）**：按当地日出日落时间自动切换
  - 日出日落用 NOAA 天文算法本地计算（精度约 ±3 分钟，无需联网）
  - 定位方式：设备定位（APK 已内置定位权限）→ 25 个常用城市预设 → 手动输入经纬度
  - 无定位时自动回退北京；到达日出/日落时刻自动切换，期间每 30 秒校验
- 顶部按钮点击循环：夜间 → 白天 → 自动；分享链接 `?theme=auto|light|dark` 直达

---

## 📦 版本历史与下载

所有版本统一走固定签名，可相互覆盖安装；APK 均可在 [Releases](https://github.com/chrisaihub/car-lx-music/releases) 下载，自有服务镜像：`https://carlx.chrishub.top/CarLXMusic-android.apk`（始终为最新版）。

| 版本 | APK 大小 | SHA256（前 12 位） | 变更要点 |
| --- | --- | --- | --- |
| v3.0.0 | CI 构建 | — | **整合 2.0.14/2.0.15 全部修复**：① 恢复被合并覆盖的丢失功能——智能测速排序（两波搜索：最快 3 源优先，无结果自动扩全量）、跨源回退取链、音质自动降级（320k→128k）、接口失效源默认关闭、深度诊断、播放诊断；② APK 恢复在线优先加载（打开即线上最新版，不用重装）；加载失败探活重试 2 次，真断网才切内置并在顶部挂「离线模式 · 内置旧版」横幅；③ 令牌每次页面加载后自动重注入 + NativeBridge.getToken；④ 版本号 3.0.0 / versionCode 300 |
| v2.0.13 | CI 构建 | — | **修「加载音源卡死主线程」致命 bug + e2e 回归测试**：jsjiami/obfuscator.io 混淆脚本与 md5 防篡改自毁脚本在沙箱内 `while(true)` 死循环，导致页面白屏/无响应；运行时拦截 + 构建排除这 10 个脚本（56→46 脚本 / 201 可用来源），页面秒开；新增 `npm run test`（Playwright 真实浏览器覆盖 加载音源→搜索→取链→检查更新） |
| v2.0.12 | CI 构建 | — | **合并 my-lx-music 备份仓（音源 47→56）+ 布局修复 + 更新缓存修复 + 移除公开令牌**：底部播放条窄屏时间戳叠压修复；「关于」版本号动态渲染；三级缓存（HTML no-cache / 带版本号 30 天 immutable / 其他 5 分钟）解决「发新版车机拿旧文件」；同步令牌改壳层注入，公开仓库不再含明文 |
| v2.0.11 | 435,172 B | `95b4928ce917` | **修复「车机点检查更新没反应」**：清单拉取由串行改为并行竞速，最坏等待 22s → 11s；点击即 toast + 置灰、完成/失败都有明确提示、防连点、`<label>` 补 `for` 绑定；`APP_UA` 与兜底清单版本串归一 |
| v2.0.10 | 435,172 B | `9c30e27f960b` | **修复「网页/模拟器能播、车机播不了」的共因**：`scope.name` 赋值命中 Window 访问器，每个音源脚本在执行前抛 `TypeError: Illegal invocation`，且异常落在 try 之外不被统计 —— 表现为「47 脚本 / 执行成功 0 / 失败 0 / 来源 0」。改用 `defineProperty` 建自有属性，并把宿主层异常纳入诊断 |
| v2.0.9 | 435,172 B | `57736fa751e8` | **修复「2.0.0 能听、升级后播不了」**：历史测速 `applySpeedResult()` 把音源批量关闭并持久化，本版升级时一次性恢复为全部启用；诊断新增「启用脚本/来源数」；服务端 APK 支持 Range 续传 |
| v2.0.8 | 435,172 B | `9a792d8c80f1` | 补 Chrome74 缺失的 ES2021 运行时（`Promise.any` 等 12 项垫片），修取链阶段 `Promise.any is not a function` |
| v2.0.7 | 431,076 B | `5fa469c21239` | 注入 `lx.utils`/`currentScriptInfo`（9 个脚本可加载）、酷我占位曲识别、取链分阶段报错、应用内下载安装 |
| v2.0.6 | 414,628 B | `348234426284` | 新增 ChrisHub 自建源与服务端 `/api/lx/*`、搜索先到先显示、测速不再自动关源 |
| v2.0.5 | 410,532 B | `9634172064e1` | 同步超时分离（读 30s / 写 60s）、上传超时回读确认、失败指数退避、版本号全链路一致 |
| v2.0.4 | 410,532 B | `e761dbabc98d` | 收藏同步去重（云端 785 条脏数据清洗）、恢复专属铭牌、搜索历史、favicon |
| v2.0.3 | 406,436 B | `1c7e4d8c6a8b` | 设置页简化重构、固定签名与双通道分发（自有服务 + Release）、车机联网卡死修复 |
| v2.0.2 | 缺失 | — | 构建产物未留存（本机与历史 CI 均无归档），源码已并入后续提交线 |
| v2.0.1 | 缺失 | — | 构建产物未留存（同上）；固定签名与分层诊断自该版引入 |
| v2.0.0 | 422,844 B | `a46dfe6733e8` | 车载化首版：搜索历史、歌词播放页、列表加歌修复、应用内在线更新 |
| v1.1.0 | 406,327 B | `14aeac81b807` | 车机网络复用 Clash、自检与代理开关 |
| v1.0.0 | 402,231 B | `5858b7b4c4de` | 首个可用版本 |

> v2.0.1 / v2.0.2 的 APK 已确认无法找回，如确需请基于当时代码自行构建；构建机签名必须为项目固定签名，否则无法覆盖安装（见 `SIGNING.md`）。

---

## 🆕 v2.0 更新内容

v2.0 在 v1.1 基础上做四项改造，**不新增任何 npm 依赖、不引入任何付费服务**，前端仍为纯原生 JS/CSS。

### 1. 搜索历史
- 纯 localStorage 实现（键 `car_lx_search_history`），存字符串数组：最新在前、同关键词去重前置、上限 20 条
- 搜索有效关键词后自动记录（含从历史芯片点进去的搜索）
- 搜索空态（首次进入或搜索无结果）展示「最近搜索」区域：关键词芯片（触控高度 ≥60px）+ 每条右侧独立 `×` 单条删除 + 顶部「清空」按钮
- 点芯片即把关键词填入搜索框并立即搜索；历史为空时不显示该区域

### 2. 网易云风格歌词播放页
- **横屏 40 / 60 布局**：左侧圆形唱片（封面裁圆 + 深色黑胶外环 + 中心轴），播放时匀速旋转、暂停时停住并保留角度；唱片背后铺同一张封面做模糊放大背景 + 暗色蒙层，切歌即时更新
- **右侧信息区**：大号歌名、次要色歌手、可滚动歌词区、可拖动进度条（当前时间 / 总时长）、控制区（上一首、播放/暂停、下一首、播放模式、收藏、加入列表），按钮均 ≥60px
- **歌词交互**：当前行高亮放大、其余半透明，自动居中滚动；点击任意歌词行跳到该行时间点播放；手动滚动歌词区后 4 秒内不再自动抢滚动，松手仍停在当前行附近
- **歌词状态**：加载中显示「歌词加载中…」、确实没有显示「暂无歌词」；切歌时重置歌词状态
- **歌词源与缓存**：优先音源脚本 `lyric` 动作 → 失败回退免费公开歌词库 [lrclib.net](https://lrclib.net)（带 User-Agent，走项目已有代理封装：Web 走 `/api/proxy`、APK 走 `NativeBridge`，不硬编码直连）→ 仍失败才显示「暂无歌词」；成功歌词按「歌手-歌名」缓存到 `car_lx_lyric_cache`（最多 200 条，先进先出）
- **窄屏 / 竖屏降级**：媒体查询 `max-width:820px` 与 `orientation:portrait` 下改为上唱片下歌词，不溢出、不遮挡控制区

### 3. 列表添加歌曲修复
- 稳定判重键抽成 `songKey()`：`source + (songmid | id | hash | songId | copyrightId)`，缺失时回退 `_uid`，所有判重入口复用同一函数
- `loadData()` 加载时归一化老数据：`playlists` 非对象重置、每个列表缺 `songs` 补 `[]`、非法歌曲项过滤，避免渲染报错
- `saveData()` 写入失败（`QuotaExceededError` 等）明确 toast「保存失败：本地存储空间不足」，不再静默吞掉
- 加歌成功 toast「已加入「列表名」」并同步刷新列表首页与详情计数；重复加歌提示「该歌曲已在列表中」
- 弹层内支持「＋ 新建列表并加入」，一步创建并加歌
- 修复列表详情标题被 `switchView` 覆盖的问题；搜索结果行与全屏播放页均提供「加入列表」入口，空态文案与实际操作一致

### 4. APK 在线更新（不重打包、不拷 U 盘）
- 新增 `public/app-update.json` 作为更新清单：`version` / `versionCode` / `apkUrl` / `changelog`
- 前端新增 `APP_VERSION`（2.0.0）与设置页「关于 / 更新」分组：显示当前版本、上次检查时间、「检查更新」按钮；有新版显示版本号 + 更新说明 + 「立即更新」，无新版提示「已是最新版本」
- 应用启动 5 秒后静默检查一次（失败静默，不打扰）
- `MainActivity.java`：`.apk` 链接与非本站域名外链交由系统下载器 / 浏览器 / 安装器处理（`Intent.ACTION_VIEW` + `application/vnd.android.package-archive`），WebView 不自行加载；`lx-local-proxy` 拦截、`NativeBridge`、代理逻辑完全不变
- `AndroidManifest.xml` 增加 `REQUEST_INSTALL_PACKAGES` 权限；WebView UA 升级为 `CarLXMusic/2.0`

### 在线更新机制说明
- **网页版**：改完 `public/` 下的文件后重新发布即生效（车机刷新页面或重启浏览器即可拿到新版本），无需安装任何东西
- **APK**：在「设置 → 关于 / 更新」点「检查更新」，车机自己按 `app-update.json` 里的 `apkUrl` 下载新包并调用系统安装器安装——**不需要重新打包，也不需要 U 盘拷贝**。首次安装后建议在系统设置里允许本应用「安装未知应用」的权限。
- 更新清单来源：Web 版优先读同目录相对路径 `public/app-update.json`，APK 内读远端清单（`raw.githubusercontent.com` 上的同名文件），都走现有代理封装。
- 发新版时只需：改 `public/app-update.json` 的 `version` / `versionCode` / `changelog`，把新 APK 传到 GitHub Release 的固定资源名 `CarLXMusic-android.apk`。

---

## 🚀 部署运行

### 方式 ⭐：在线网页版（GitHub Pages 自动部署，推荐）

网页版已部署上线，**车机 / 手机 / 电脑浏览器打开同一个网址即可**，无需安装、无需 U 盘：

> 在线地址：`https://carmusic.chrishub.top/`
> 静态站源：`https://chrisaihub.github.io/car-lx-music/`（GitHub Pages，公开可直连）

- 首次打开会自动记住登录态，之后浏览器收藏夹一键直达
- 车机建议把该网址**添加到桌面/书签**，开机全屏浏览器直接打开
- 三端访问同一网址，播放列表用「多端同步」（WebDAV/Gitee）即可互通

**更新流程（核心优势）**：代码改完直接推仓库，无需任何本地发布动作：

```bash
git push origin main      # 推送后 Actions 自动部署 Pages（约 1 分钟）
```

车机刷新页面即是新版 —— 彻底告别 `sync-web.sh` + 手动重新发布。
缓存策略：网关对静态资源做 10 分钟粒度分片，任何一次 push 最迟 10 分钟内全量刷新。

**网关结构**：`https://carmusic.chrishub.top/` 由 Cloudflare Worker（
[`cloudflare-worker.js`](cloudflare-worker.js)）承接：

| 请求 | 处理方式 |
| --- | --- |
| `/api/proxy` | Worker 边缘代发（音源脚本跨域转发，逻辑与 `server.js` 一致） |
| `/api/webdav` | Worker 边缘代发（网页版多端同步） |
| `/api/sources` | 转取 Pages 上构建期生成的 `sources-index.json` |
| `/api/health` | 边缘直接返回，用于探活 |
| 其余路径 | 反代 GitHub Pages（`/`→`index.html`，无扩展名路径回退 SPA） |

**部署 / 更新 Worker**（仅需一次，之后跟着仓库走）：

1. Cloudflare 控制台 → Workers & Pages → 打开现有 Worker
2. 编辑代码 → 粘贴 `cloudflare-worker.js` 全文 → Deploy
3. Worker → Settings → Triggers → Custom Domains → 绑定 `carmusic.chrishub.top`
4. 可选变量：`PAGES_ORIGIN`（默认 `https://chrisaihub.github.io`）、
   `PAGES_BASE`（默认 `/car-lx-music`）——换仓库名或账号只改变量，不用改代码

`sync-web.sh` 与 WorkBuddy 发布目录（`car-lx-music-web/`）已不在主流程内，
仅作为应急备用链路保留。

### 方式 0：直接安装 APK 到车机（推荐，完全独立运行）

仓库根目录已构建好 **`车载音乐.apk`**（约 400KB，兼容 Android 5.0+ 所有车机），
也可从 [Releases](https://github.com/chrisaihub/car-lx-music/releases) 下载：

1. 把 `车载音乐.apk` 拷进车机（U 盘 / 局域网 / 手机蓝牙均可）
2. 车机文件管理器点击安装（若提示，允许「未知来源应用」）
3. 桌面出现「车载音乐」图标，点开即用
   —— **无需电脑、无需 Node 服务器**：46 个音源已内嵌进 APK，
      音源跨域请求由 App 原生网络层转发（WebView 拦截）

重新构建 APK：`bash build-apk.sh`
（macOS 会自动使用 `tools/` 下已下载的 JDK 17 + Android build-tools，无需 Android Studio / Gradle；
首次构建需先按 [`tools/README`](tools/README.md) 或 `.github/workflows/build.yml` 安装构建工具；
推送到 `main` 后 GitHub Actions 也会自动构建并发布 Release）

### 方式一：本机 / 车机浏览器（Web 模式）

```bash
cd car-lx-music
node server.js        # 需 Node.js ≥ 16，无需 npm install
```

- 本机访问：`http://127.0.0.1:8080`
- 车机访问：车机与电脑连同一网络（或电脑开热点），车机浏览器打开
  `http://<电脑IP>:8080`（服务器启动时会打印局域网地址）

指定端口 / 地址：

```bash
PORT=9090 node server.js
HOST=0.0.0.0 PORT=8080 node server.js   # 默认即 0.0.0.0:8080
```

### 方式二：车机安卓大屏（APK 壳 / WebView）

车机本质是 Android 系统，两种做法任选：

1. **车机自带浏览器**直接打开 `http://<电脑IP>:8080`（多数车机有浏览器）。
2. 用任意「网页转 APP」工具（如 Website 2 APK Builder）把该地址打包成
   WebView 全屏 APK，开机自启即可，界面无需任何改动。

### 方式三：Linux 车机 / 车载盒子

```bash
node server.js &
# 开机自启（systemd）：
# [Service] ExecStart=/usr/bin/node /opt/car-lx-music/server.js
```

### 车机使用建议
- 手机开热点，车机连热点，电脑/盒子也连同一热点 → 车机输入电脑 IP 即可
- 或者直接在车机的 Termux / Linux 容器里跑 `node server.js`，本机访问 `127.0.0.1:8080`

---

## 📤 歌单导出（与洛雪音乐互通）

「我的列表」中每个列表（含收藏）都有**导出**按钮，一键生成洛雪标准的
单个列表文件 `lx_list_part_列表名.json`（官方 `playListPart` 格式，
歌曲含 name / singer / source / songmid / interval / albumName / img 等完整字段）。

导入到其他洛雪 app：
- **电脑（lx-music-desktop）**：我的列表 → 右键列表名或空白处 →「导入列表」→ 选择导出的 .json
- **手机（lx-music-mobile）**：我的列表 → 列表右键/菜单 →「导入列表」→ 选择文件

导出位置：
- Web 模式：浏览器直接下载
- APK 车机：写入车机「下载」目录（Android 10+ 走 MediaStore），用 U 盘拷走即可

> 提示：歌曲的音源标识（source + songmid）随文件一并导出。若目标洛雪 app
> 使用相同/兼容音源可直接播放；音源不同的话，在洛雪里右键歌曲「切换音源」重新匹配。

## 🌐 车机网络 / 复用 Clash（v1.1 新增）

v1.1 修复了 APK 端搜索全部失败的问题：原生层现在返回与 Node `/api/proxy` **完全相同**的包装 JSON
（`ok / statusCode / contentType / headers / body`），前端与 Web 版共用一套解析逻辑。
同时新增**一键网络自检**与**HTTP 代理**，不装 Clash 内核也能复用你现有的 Clash：

| 场景 | 做法 |
|------|------|
| 车机连手机热点 | 手机 Clash 打开「允许局域网连接」，设置里填 `手机IP:7890` |
| 已有 Clash 服务器 | 服务端 HTTP 代理端口对外开放时，填 `服务器IP:7890` |
| 不翻墙 | 代理留空关闭；Gitee 同步与国内音源照常可用 |

**操作**：设置 →「网络 / 代理（Clash）」→ 打开「启用代理」→ 填地址和端口 → 点「网络自检」。
自检分别检测国内网络、Gitee API、GitHub API（返回 401/403 也算连通，只是未认证）。

> 原理：Clash 客户端本质就是本地 HTTP/SOCKS 代理，APK 把自己的原生网络层指向它的 HTTP 端口即可，
> 不需要把 Clash 内核塞进车机，也不用 root。手机热点场景下手机就是网关。

## ☁️ 多端同步（手机 / 车机 / 电脑）

内置三种后端，**默认 Gitee Gist（免费、国内直连、无需翻墙、无需付费）**：

| 后端 | 适用 | 说明 |
|------|------|------|
| 🐴 Gitee Gist（默认） | 车机 / 手机 / 电脑 | 免费私有代码片段，国内直连，不需要代理 |
| 🥜 坚果云 WebDAV | 三端 | 免费版有流量限制，需应用密码 |
| 🐙 GitHub Gist | 有代理时 | 免费；车机需开启上面的 HTTP 代理 |

**Gitee 配置（一次性）**：
1. 注册 Gitee → 右上角头像 → 设置 → 私人令牌 → 生成新令牌 →
   勾选 **gists** 权限（`user_info` 通常必选）→ 复制令牌（**只显示一次**）
2. 车机 / 手机 / 电脑打开本应用 → 设置 → 多端同步 → 后端选「Gitee」→
   填同一个令牌 → 点「立即同步」
3. 首次同步自动创建私有 Gist 并记住 ID；开启「自动同步」后任一端改动自动推送

合并策略是**增量合并**（按 音源+歌曲ID 去重、同名歌单合并），**不传播删除**，不会误清空数据。
车机 APK 的同步请求也走原生 HTTP 桥，因此上面的 Clash 代理对 GitHub Gist 后端同样生效。

## 📁 目录结构

```
car-lx-music/
├── 车载音乐.apk          # ✅ 最终成品：车机安装包（已签名，可直接装）
├── build-apk.sh          # APK 一键构建脚本
├── gen-sources-bundle.js # 音源打包工具（内嵌进 APK）
├── android/              # Android 工程（WebView + 原生网络拦截 + 原生 WebDAV 同步）
├── server.js             # 零依赖 Node 服务器：静态托管 + CORS 反向代理（Web 模式）
├── package.json
├── test-e2e.js           # Web 模式端到端自测（node test-e2e.js）
├── test-apk-path.js      # 模拟 APK 原生桥路径的自测（需先启动 server.js）
├── sync-web.sh           # 旧流程：同步到 WorkBuddy 发布目录（已被 Pages 取代，仅备用）
├── cloudflare-worker.js  # 自有域名网关：静态反代 GitHub Pages + 边缘实现 /api
├── gen-sources-bundle.js # 把 public/sources 打包成 sources-bundle.js（APK/网页共用）
├── LICENSE               # MIT
├── .github/workflows/    # CI：build.yml 构建 APK 发 Release；pages.yml 部署网页版
└── public/
    ├── index.html       # 车机大屏界面
    ├── style.css        # 车规级主题（夜间/白天/自动三主题）
    ├── app.js           # 播放器逻辑（搜索/播放/歌词/自定义列表/同步/设置）
    ├── lx-runtime.js    # 洛雪音源运行时（globalThis.lx 沙箱）
    ├── app-update.json  # v2.0 更新清单（version / versionCode / apkUrl / changelog）
    └── sources/         # 46 个洛雪音源脚本（来自原仓库「音源」目录）
```

> 注：`tools/`（约 1.1GB 的 JDK + Android 构建工具）不纳入版本库，由本地/CI 按需下载。

---

## 🔧 工作原理

```
车机浏览器                     Node 服务器                各音乐平台 API
┌──────────────┐   POST /api/proxy   ┌──────────┐        ┌─────────┐
│ 车规级 UI     │ ──────────────────▶ │ 反向代理  │ ─────▶ │ 第三方API│
│ lx-runtime   │ ◀────────────────── │ (免CORS) │ ◀───── │         │
│ (音源沙箱)    │    JSON 响应        └──────────┘        └─────────┘
└──────────────┘
```

- 46 个音源脚本在 `lx-runtime.js` 构建的沙箱中运行（每脚本独立的
  `globalThis.lx`，异步回调也能正确归属音源）
- 浏览器无法直连第三方 API（跨域），统一走 Node 服务器的
  `/api/proxy` 转发（自动跟随重定向、解压 gzip/brotli）
- 歌曲音频/封面由浏览器直接加载播放，不经过代理（不占服务器带宽）

---

## ✅ 已验证

`node test-e2e.js` 端到端自测（2026-12-14）：

- 46 个音源脚本全部加载，注册 186+ 个音源（含异步注册）
- 搜索「晴天」→ 溯音·酷我返回周杰伦《晴天》叶惠美
- 取播放链接 → 返回酷我可播放音频直链
- 浏览器实机截图：搜索页 / 设置页 / 我的列表 均渲染正常

> 注：少数音源（monster、小熊猫、废材公社等约 5 个）依赖 Node 专有 API，
> 在浏览器沙箱中会自动跳过；裤佬SVIP 的部分后端 TLS 不稳定属上游问题。
> 其余 40+ 音源与全部核心功能均已验证可用。

v1.1 追加验证：
- `test-apk-path.js` 模拟车机 `file://` + 原生桥路径，搜「晴天」成功返回结果（修复前的根因即在此路径）
- Gitee API 国内连通性实测 HTTP 401（服务可达、需令牌），延迟约 0.28s
- Java 编译、d8、aapt2、APK 签名与 badging 全部通过

---

## ⚠️ 声明

- 本项目**代码**（`server.js`、`public/` 下自研前端、`android/`、构建脚本）采用 [MIT 协议](LICENSE) 开源。
- `public/sources/` 下的音源脚本来自公开网络收集（[my-lx-music](https://github.com/chrisaihub/my-lx-music)），
  版权归各自作者所有，仅供学习与技术研究，**请勿用于商业用途**。
- 本项目不提供任何音乐内容，所有音频均来自第三方平台；请支持正版音乐，如有版权问题请联系删除。

## 🤝 参与贡献

欢迎 Issue / PR：音源适配、车机兼容性反馈、UI 改进都可以。提交前建议本地跑一遍 `node test-e2e.js`。
*（内容由AI生成，仅供参考）*
