---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: c1bee0fe32bcc558a94d05805cc22308_2fb05c5900d611f29b6352540072b1e8
    ReservedCode1: sYXtTKHC6E7w5k2uRWnYZhAhOpdE3p9LJy8Pr0UfDfjpXw8Xc9xGvHFYQKEYFWVJFM60TMvko1XBBOOqtz2D0O5Mmo74gckG+QDVJL0dRLpVvwIPB0c9wcp4Fx5jpqlCqDdIDwhFt4rmW5VuXo55NOAr9gxbaPi1KLHm9zDwcnuvwjtKtdlVexW3pFY=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: c1bee0fe32bcc558a94d05805cc22308_2fb05c5900d611f29b6352540072b1e8
    ReservedCode2: sYXtTKHC6E7w5k2uRWnYZhAhOpdE3p9LJy8Pr0UfDfjpXw8Xc9xGvHFYQKEYFWVJFM60TMvko1XBBOOqtz2D0O5Mmo74gckG+QDVJL0dRLpVvwIPB0c9wcp4Fx5jpqlCqDdIDwhFt4rmW5VuXo55NOAr9gxbaPi1KLHm9zDwcnuvwjtKtdlVexW3pFY=
---

# CHANGELOG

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
