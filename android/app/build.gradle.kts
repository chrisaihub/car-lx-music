plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val carlxVersionName: String = providers.gradleProperty("CARLX_VERSION_NAME").get()
val carlxVersionCode: String = providers.gradleProperty("CARLX_VERSION_CODE").get()

// 固定签名：优先 rootProject/signing/carlx-release.p12（CI 从 Secrets 解出，本地手放）
// 与 3.0.0 及更早版本同一张证书 → 可直接覆盖安装（在线更新不断链）
val releaseKeystore = rootProject.file("signing/carlx-release.p12")
// V3.0.3：同步令牌（树莓派 carlx-api 的 CARLX_TOKEN）可在构建期经 gradle 属性 / 环境变量 CARLX_SYNC_TOKEN 注入；
// 留空则 APK 不带令牌，由设置页「同步令牌」手填（不把密钥写进仓库）
val carlxSyncToken: String = (providers.gradleProperty("CARLX_SYNC_TOKEN").orNull
    ?: System.getenv("CARLX_SYNC_TOKEN") ?: "").replace("\\", "\\\\").replace("\"", "\\\"")

android {
    namespace = "com.carlx.music"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.carlx.music"
        minSdk = 21
        targetSdk = 34
        versionCode = carlxVersionCode.toInt()
        versionName = carlxVersionName
        buildConfigField("String", "SYNC_TOKEN", "\"$carlxSyncToken\"")
    }

    signingConfigs {
        create("release") {
            if (releaseKeystore.exists()) {
                storeFile = releaseKeystore
                storeType = "PKCS12"
                storePassword = System.getenv("CARLX_KEYSTORE_PASS") ?: "CarLX2026SignKey"
                keyAlias = System.getenv("CARLX_KEY_ALIAS") ?: "carlx"
                keyPassword = System.getenv("CARLX_KEYSTORE_PASS") ?: "CarLX2026SignKey"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            if (releaseKeystore.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            // debug 也沿用同一签名（本机有密钥库时），避免测试包与正式包不能互相覆盖
            if (releaseKeystore.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.06.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.0")
    implementation("androidx.core:core-ktx:1.13.1")

    // 技术路线 B：内嵌 QuickJS 跑洛雪音源脚本。
    // V3.0.2 起从 taoweiji quickjs-android 换到 dokar3 quickjs-kt（alpha13 = 兼容 Kotlin 2.0.21 的最后一版）：
    // 旧 AAR 不驱动 JS Promise 微任务（JS_ExecutePendingJob），音源脚本里的 await / .then 永远不落地；
    // 新 AAR 在 evaluate 里驱动 pending job，并与协程桥接 asyncFunction，搜索/取链才能并发跑起来。
    implementation("io.github.dokar3:quickjs-kt-android:1.0.0-alpha13")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")

    // V3.0.2：Media3 播放（ExoPlayer + MediaSession 后台播放 / 通知 / 媒体键 / 音频焦点）
    implementation("androidx.media3:media3-exoplayer:1.4.1")
    implementation("androidx.media3:media3-session:1.4.1")
}
