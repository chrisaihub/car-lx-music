# 车载洛雪音乐（Car LX Music）

[![GitHub](https://img.shields.io/badge/GitHub-chrisaihub%2Fcar--lx--music-181717?logo=github)](https://github.com/chrisaihub/car-lx-music)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Android](https://img.shields.io/badge/Android-5.0%2B-3ddc84?logo=android&logoColor=white)](https://github.com/chrisaihub/car-lx-music/releases)

将洛雪音乐（LX Music）改造为**车规级车载大屏播放器**的完整封装版本：
安卓车机 APK + 零依赖 Node 服务 + 车机大屏触控界面，开箱即用。

> 基于 [chrisaihub/my-lx-music](https://github.com/chrisaihub/my-lx-music) 中的 46 个洛雪音源脚本重新封装。
> 本项目代码以 MIT 协议开源，仅供学习与个人自用，请支持正版音乐。

---

## ✨ 改造内容

### 1. 功能（保留原有 + 新增自定义列表）
- ✅ 聚合搜索：一次搜索同时查 QQ / 网易 / 酷狗 / 酷我 / 咪咕 / 汽水 等平台（18 个可搜索来源并发）
- ✅ 播放：标准 / 高品质 / 无损 / Hi-Res 四档音质，音源自动回退
- ✅ 歌词：LRC 逐行滚动歌词 + 全屏播放页
- ✅ 封面：专辑图自动加载
- ✅ 播放队列：顺序播放、上/下一首、进度拖拽、记住进度
- 🆕 **自定义列表**：新建 / 改名 / 删除歌单，收藏夹，歌曲可添加、排序（↑↓）、移除
- 🆕 **歌单导出**：一键导出为洛雪标准列表文件（`lx_list_part_列表名.json`），电脑/手机洛雪可直接导入
- 🆕 音源开关：46 个音源脚本可在设置里按需启停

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

## 🚀 部署运行

### 方式 ⭐：在线网页版（免 U 盘、随时更新，推荐）

网页版已部署上线，**车机 / 手机 / 电脑浏览器打开同一个网址即可**，无需安装、无需 U 盘：

> 在线地址：`https://car-lx-music.app.workbuddy.host/?sharecode=R24HXIUL2U`

- 首次打开会自动记住登录态（Cookie 30 天），之后浏览器收藏夹一键直达
- 车机建议把该网址**添加到桌面/书签**，开机全屏浏览器直接打开
- 三端访问同一网址，播放列表用「多端同步」（Gitee）即可互通

**更新流程（核心优势）**：代码改完后，在有 WorkBuddy 的机器上：

```bash
cd car-lx-music && ./sync-web.sh        # 把 public/ 同步到发布目录 car-lx-music-web/
```

然后让 WorkBuddy 重新发布 `car-lx-music-web/` 目录即可 —— **链接不变，车机刷新就是新版**，
彻底告别每次拷 U 盘。发布目录只含运行必需文件（1.4MB），不含 1.1GB 构建工具链。

**绑定自己的域名**：发布平台不提供原生域名绑定，需用反向代理。仓库已附
[`cloudflare-worker.js`](cloudflare-worker.js)（Cloudflare Workers 免费方案）：

1. 域名 NS 接入 Cloudflare → Workers & Pages → Create Worker → 粘贴脚本 → Deploy
2. Worker → Settings → Triggers → Custom Domains → 添加 `music.你的域名.com`
3. 车机收藏 `https://music.你的域名.com`

脚本会自动注入 `sharecode` 并透传 POST 代理请求；若将来重新发布后 sharecode 变化，
只需改脚本顶部两个常量重新部署。国内访问 Cloudflare 速度尚可；若域名已在国内 CDN /
自建服务器，用 Nginx `proxy_pass` 反代到上面的在线地址同样可行。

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
├── sync-web.sh           # 同步前端到网页发布目录（更新网页版第一步）
├── cloudflare-worker.js  # 自有域名反向代理（Cloudflare Workers）
├── ../car-lx-music-web/  # 网页版发布目录（精简，1.4MB，由 sync-web.sh 生成）
├── LICENSE               # MIT
├── .github/workflows/    # CI：自动构建 APK 并发布 Release
└── public/
    ├── index.html       # 车机大屏界面
    ├── style.css        # 车规级主题（夜间/白天/自动三主题）
    ├── app.js           # 播放器逻辑（搜索/播放/歌词/自定义列表/同步/设置）
    ├── lx-runtime.js    # 洛雪音源运行时（globalThis.lx 沙箱）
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
