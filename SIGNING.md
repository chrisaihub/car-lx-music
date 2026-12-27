---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: c1bee0fe32bcc558a94d05805cc22308_dbe6cbd3fb3f11f191f5525400f8a581
    ReservedCode1: 1JMjLMXCB3C9SsMQRL0fQ1RnQskb1KC5hKipFlvwWDqGL6+WE3kgd2v1rMit//t7iGAEfl7OS+OtDQbCKn3khu6klSbDAkLqnVM+aUn+8iGYZ2Z4/J8vvc02EqMIGOzBSUqJhO1S42PK0f5GJYOwH0uFnqwIeGfwJcDksJZurXrzYt2z1kdR1GT0Y4s=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: c1bee0fe32bcc558a94d05805cc22308_dbe6cbd3fb3f11f191f5525400f8a581
    ReservedCode2: 1JMjLMXCB3C9SsMQRL0fQ1RnQskb1KC5hKipFlvwWDqGL6+WE3kgd2v1rMit//t7iGAEfl7OS+OtDQbCKn3khu6klSbDAkLqnVM+aUn+8iGYZ2Z4/J8vvc02EqMIGOzBSUqJhO1S42PK0f5GJYOwH0uFnqwIeGfwJcDksJZurXrzYt2z1kdR1GT0Y4s=
---

# APK 签名密钥说明（重要，务必先读）

本文档说明**签名密钥放在哪里、为什么绝不能上传 GitHub、丢了会怎样、换电脑怎么恢复**。

> 本文档只记录「密钥的位置与规矩」，**不记录密钥内容，也不记录 keystore 密码**。
> 真正的密钥文件永远只存在本机，不进仓库。

---

## 1. 项目位置

| 用途 | 绝对路径 |
|---|---|
| 项目根目录（本地仓库） | `C:\Users\Chris\Projects\car-lx-music` |
| 远端仓库 | `https://github.com/chrisaihub/car-lx-music` |
| 线上网页版 | `https://carmusic.chrishub.top/` |

---

## 2. 签名密钥在哪里

全部集中在项目内的 `android\signing\` 目录：

| 文件 | 绝对路径 | 大小 | 说明 |
|---|---|---|---|
| 签名密钥库 | `C:\Users\Chris\Projects\car-lx-music\android\signing\carlx-release.p12` | 2590 B | **核心文件**。PKCS12 格式，alias `carlx`，本地构建直接用它签名 |
| Base64 副本 | `C:\Users\Chris\Projects\car-lx-music\android\signing\keystore_b64.txt` | 3456 B | 同一密钥的 Base64 文本，用于粘贴到 GitHub Secrets |

密钥元信息（可与 `apksigner verify --print-certs` 输出核对）：

| 项 | 值 |
|---|---|
| alias | `carlx` |
| 格式 | PKCS12 |
| 证书主体 | `CN=CarLXMusic, O=Car, C=CN` |
| 证书 SHA-256 | `8534856BB2435A724182C18700092B3561899617EBA5ACAB4044E7CCED4EF6C8` |
| 有效期 | 2026-01-01 至 2053-01-01 |
| 密码 | 见 `build-apk.sh` 中 `CARLX_KEYSTORE_PASS` 的默认值，或 GitHub Secret |

> 每个新版 APK 的证书 SHA-256 **必须都是这一串**。发版后可用
> `apksigner verify --print-certs CarLXMusic-android.apk | findstr SHA-256` 核对，
> 对不上就说明签名又变了，在线更新一定会失败。

---

## 3. 绝对不能上传 GitHub

仓库 `chrisaihub/car-lx-music` 是**公开仓库**，任何人都能浏览和下载。签名密钥一旦上传：

- 任何人拿到 `.p12` + 密码，就能签出**冒充你**的 APK，车机会当成正版升级装进去；
- 该密钥已经在车机上生效，**无法偷偷换掉**：换密钥必须用户先卸载重装，代价极高；
- 泄露后唯一的补救就是重新生成密钥，并让所有车机卸载重装一次。

因此做了三层防护，**不要绕过**：

1. **`.gitignore` 已排除整个目录**
   ```
   # 固定签名密钥库（本地构建用，不入库；CI 用 Secrets 注入的 Base64）
   android/signing/
   ```
2. **提交前可自检**（应无输出）
   ```powershell
   cd C:\Users\Chris\Projects\car-lx-music
   git ls-files android/signing/
   git ls-files | Select-String -Pattern "\.p12$|\.jks$|keystore"
   ```
3. **CI 构建不用文件，用 Secret**：GitHub Actions 里只放加密的 Secret，仓库文件里看不到内容。

⚠️ 三个禁区：

- 不要 `git add -f android/signing/...` 强制添加；
- 不要把 `.p12` / Base64 内容贴进 Issues、PR、讨论区、聊天群、截图；
- 不要把 Base64 写进任何会入库的文件（包括本文档、`build-apk.sh`、README）。

`keystore_b64.txt` 虽然只是文本，但它**等同于密钥本体**，同样是禁区。

---

## 4. 必须备份（这是唯一副本）

`carlx-release.p12` 目前**只有这一份**，就在本机项目目录里。项目目录被误删、磁盘损坏、换电脑，都可能让它永久消失。

- 丢失后果：所有已装 2.0.1 及以后版本的车机**再也无法在线升级**，只能卸载重装（本地歌单会被清空）。
- 备份建议：至少存两处离线位置（网盘私有目录、U 盘、密码管理器附件、加密压缩包）。
- 备份时建议给 `.p12` 设个压缩密码，但**压缩密码不要和 keystore 密码相同**。

恢复方式：把备份的 `carlx-release.p12` 放回 `android\signing\`，重新生成 Base64：
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\Users\Chris\Projects\car-lx-music\android\signing\carlx-release.p12")) | Set-Content -NoNewline android\signing\keystore_b64.txt
```

---

## 5. CI 构建如何使用这把密钥

链路：GitHub Secret → 环境变量 → `build-apk.sh` 还原成临时 `.p12` → `apksigner` 签名 → 临时文件删除。

| 环节 | 具体做法 |
|---|---|
| Secret 名称 | `CARLX_KEYSTORE_B64`（必填）、`CARLX_KEYSTORE_PASS`（可不填，不填走脚本默认密码） |
| 配置地址 | https://github.com/chrisaihub/car-lx-music/settings/secrets/actions/new |
| 取 Base64 | `Get-Content "C:\Users\Chris\Projects\car-lx-music\android\signing\keystore_b64.txt" -Raw \| Set-Clipboard` |
| 工作流注入 | `.github/workflows/build.yml` 的 Build APK 步骤 `env:` 中引用两个 Secret |
| 脚本兜底顺序 | ① 环境变量 `CARLX_KEYSTORE_B64` → ② 本地 `android/signing/carlx-release.p12` → ③ 两者都没有：**直接构建失败** |

第 ③ 条是**故意设计的硬失败**：宁可不发版，也绝不现场生成新密钥。
历史教训——v1.0.0 / v1.1.0 / v2.0.0 每次构建都在 CI 临时机器上新生成密钥，导致三个版本证书各不相同，2.0.0 的私钥随机器销毁后彻底丢失，车机在线更新直接报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`。

---

## 6. 发版检查清单

1. `AndroidManifest.xml` 的 `versionCode` / `versionName` 递增（当前 201 / 2.0.1）；
2. `public/app.js` 的 `APP_VERSION`、`APP_UA` 同步；
3. `public/app-update.json` 的 `version`、`versionCode`、`changelog` 同步；
4. `.github/workflows/build.yml` 的 `tag_name`、`name`、`body` 改成新版本；
5. push 到 `main` → Actions 构建 → 下载 APK → 核对证书 SHA-256 是否为第 2 节那串；
6. 证书一致 → 车机「设置 - 关于与更新 - 检查更新」可在线升级。

---

## 7. 车机安装注意事项

- **2.0.0 → 2.0.1 需要卸载一次**：旧版证书已不可恢复，覆盖安装必失败。
- 卸载前先在应用内「设置 - 导出歌单」备份歌单（卸载会清空应用数据）。
- **2.0.1 及以后保持同一证书，可一直在线升级，不再需要卸载。**

---

## 8. 常见报错对照

| 报错 | 原因 | 处理 |
|---|---|---|
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | 新 APK 证书与已装版本不一致 | 核对证书 SHA-256；若密钥确已丢失，只能卸载重装 |
| CI 报「找不到固定签名密钥库，已中止构建」 | 没配 `CARLX_KEYSTORE_B64`，本地也没有 `android/signing/carlx-release.p12` | 配 Secret，或放回本地密钥文件 |
| `apksigner` 报密码错误 | `CARLX_KEYSTORE_PASS` 配了但值不对 | 清空该 Secret（走默认密码），或填正确密码 |
*（内容由AI生成，仅供参考）*
