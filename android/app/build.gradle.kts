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

android {
    namespace = "com.carlx.music"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.carlx.music"
        minSdk = 21
        targetSdk = 34
        versionCode = carlxVersionCode.toInt()
        versionName = carlxVersionName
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

    // 技术路线 B：内嵌 QuickJS 跑洛雪音源脚本（AAR 自带 arm64-v8a / armeabi-v7a .so）
    implementation("io.github.taoweiji.quickjs:quickjs-android:1.4.6")
}
