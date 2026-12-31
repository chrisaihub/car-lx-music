package com.carlx.music

/** 全局配置（V3.0.1：原生 APK 底座 + 在线自动更新） */
object AppConfig {
    val versionName: String get() = BuildConfig.VERSION_NAME
    val versionCode: Int get() = BuildConfig.VERSION_CODE
    val ua: String get() = "CarLXMusic-Native/$versionName (Android; car-lx-music)"

    /**
     * 更新清单候选源：全部拉一遍，取 versionCode 最高的那一份（版本相同取靠前的源）。
     * 不按先后「第一个成功就用」——树莓派镜像可能滞后（现状仍停在旧版），
     * 取最高版本才能保证新版本发布后车机一定能看到。
     *
     * 第一位是 GitHub Release 资产 `releases/latest/download/app-update.json`：
     * CI 构建时按真实 APK 生成（size/sha256 一定对得上），是清单的权威来源；
     * 其余为国内可达的镜像（Pages / raw / 树莓派），内容相同、仅在 Release 不可达时兜底。
     */
    val manifestUrls = listOf(
        "https://github.com/chrisaihub/car-lx-music/releases/latest/download/app-update.json",
        "https://carmusic.chrishub.top/app-update.json",
        "https://raw.githubusercontent.com/chrisaihub/car-lx-music/main/public/app-update.json",
        "https://carlx.chrishub.top/app-update.json",
    )

    /** 音源索引 + 脚本下载的候选基址（按顺序尝试） */
    val sourceBases = listOf(
        "https://carmusic.chrishub.top",
        "https://carlx.chrishub.top",
    )

    /** 自建后台（音频中继 /api/lx/audio 等），树莓派经 Cloudflare Tunnel 暴露 */
    const val relayBase: String = "https://carlx.chrishub.top"

    fun shortName(url: String): String = when {
        url.contains("releases/latest/download") -> "GitHub Release 清单"
        url.contains("carmusic.chrishub.top") -> "网页网关"
        url.contains("raw.githubusercontent.com") -> "GitHub raw"
        url.contains("carlx.chrishub.top") -> "树莓派后台"
        url.contains("github.com") -> "GitHub Release"
        else -> url.take(48)
    }
}
