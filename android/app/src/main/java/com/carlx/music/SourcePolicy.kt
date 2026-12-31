package com.carlx.music

/**
 * V3.0.4：音源失效黑名单 / 开关策略（纯 Kotlin，无 Android 依赖）。
 *
 * 两层失效判定：
 *  1. 静态黑名单 [KNOWN_BAD_SCRIPT_BARES]：V3.0.0 时期恢复的「取链已确认失效的公益聚合源」，
 *     默认关闭（设置页可手动重新启用），避免拖慢搜索与误导；
 *  2. 动态失效：后台测速排序里报错或 0 结果的来源，标记为「接口失效」（6 小时后自动复测恢复）。
 */
object SourcePolicy {
    /** 与 public/app.js 的 KNOWN_BAD_SOURCES 一致（不带 .js 后缀） */
    val KNOWN_BAD_SCRIPT_BARES: List<String> = listOf(
        "非常刀 v5",
        "西瓜聚合",
        "全豆要-聚合音源-V4.1（酷狗挂了）",
        "裤佬SVIP音源(二改整合版) v3.0.0",
        "裤佬SVIP音源(二改整合版) v3.1.0",
        "杰翔聚合音源V2.3.0",
        "杰翔聚合音源V2.3.0（QQ用不了）",
    )

    /** 动态失效标记有效期：到期后下一次全源测速会重新探测（避免临时故障永久封死） */
    const val AUTO_BAD_TTL_MS: Long = 6 * 60 * 60 * 1000L

    private val JS_SUFFIX = Regex("\\.js$", RegexOption.IGNORE_CASE)

    /** "非常刀 v5.js" → "非常刀 v5"（脚本名归一，用于黑名单匹配与开关 key） */
    fun bareScript(name: String): String = name.trim().replace(JS_SUFFIX, "").trim()

    fun isKnownBad(scriptName: String): Boolean = KNOWN_BAD_SCRIPT_BARES.contains(bareScript(scriptName))

    /** 动态失效标记是否仍在有效期内（ts 为标记时间戳；0/过期 = 不再失效） */
    fun isAutoBadActive(markedAt: Long, now: Long = System.currentTimeMillis()): Boolean =
        markedAt > 0 && now - markedAt in 0..AUTO_BAD_TTL_MS

    /**
     * 脚本是否启用（手动开关优先）：
     *  - 静态黑名单脚本：默认关闭，手动强制开启后可用；
     *  - 普通脚本：默认启用，手动关闭后不可用。
     */
    fun isScriptEnabled(bare: String, forceOn: Set<String>, forceOff: Set<String>): Boolean {
        return if (KNOWN_BAD_SCRIPT_BARES.contains(bare)) forceOn.contains(bare) else !forceOff.contains(bare)
    }
}
