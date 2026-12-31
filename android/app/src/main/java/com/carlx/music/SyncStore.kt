package com.carlx.music

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/** 同步条目（与树莓派 /api/sync/v2 的 item 一一对应；dirty=本地待推送） */
data class SyncItem(
    val col: String,
    val key: String,
    val valueJson: String?,
    val updatedAt: Long,
    val deleted: Boolean,
    val dirty: Boolean = false,
)

/**
 * V3.0.3 本地离线缓存（收藏 / 歌单 / 播放历史 / 设置 + 同步游标）
 *
 * 设计：Android 内置 SQLite（SQLiteOpenHelper），不引入 Room/KSP（少一套注解处理器与版本对齐风险）。
 * 表 items 与树莓派 /api/sync/v2 同构：col + key 为主键，value 为 JSON 文本，updatedAt 做条目级
 * Last-Write-Wins，deleted=1 是删除墓碑，dirty=1 表示本地改了还没推上服务端。
 * 所有方法同步阻塞，调用方放在 IO 协程里。
 */
class SyncStore(context: Context) : SQLiteOpenHelper(context, "carlx_sync.db", null, 1) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE items (" +
                "col TEXT NOT NULL, key TEXT NOT NULL, value TEXT, " +
                "updatedAt INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, dirty INTEGER NOT NULL DEFAULT 0, " +
                "PRIMARY KEY(col, key))"
        )
        db.execSQL("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    }

    private fun cv(it: SyncItem): ContentValues = ContentValues().apply {
        put("col", it.col)
        put("key", it.key)
        put("value", it.valueJson)
        put("updatedAt", it.updatedAt)
        put("deleted", if (it.deleted) 1 else 0)
        put("dirty", if (it.dirty) 1 else 0)
    }

    private fun row(c: Cursor): SyncItem = SyncItem(
        col = c.getString(0),
        key = c.getString(1),
        valueJson = if (c.isNull(2)) null else c.getString(2),
        updatedAt = c.getLong(3),
        deleted = c.getInt(4) == 1,
        dirty = c.getInt(5) == 1,
    )

    private val cols = arrayOf("col", "key", "value", "updatedAt", "deleted", "dirty")

    fun getMeta(k: String): String? =
        readableDatabase.rawQuery("SELECT v FROM meta WHERE k=?", arrayOf(k)).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }

    fun setMeta(k: String, v: String) {
        writableDatabase.insertWithOnConflict("meta", null, ContentValues().apply {
            put("k", k)
            put("v", v)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun get(col: String, key: String): SyncItem? =
        readableDatabase.rawQuery("SELECT ${cols.joinToString(",")} FROM items WHERE col=? AND key=?", arrayOf(col, key)).use { c ->
            if (c.moveToFirst()) row(c) else null
        }

    /** 本地写入（标记 dirty 等待推送）；updatedAt 由调用方保证大于旧值 */
    fun putLocal(col: String, key: String, valueJson: String?, updatedAt: Long, deleted: Boolean) {
        writableDatabase.insertWithOnConflict(
            "items", null, cv(SyncItem(col, key, valueJson, updatedAt, deleted, true)), SQLiteDatabase.CONFLICT_REPLACE
        )
    }

    /** 某集合未删除条目，按 updatedAt 倒序 */
    fun listLive(col: String): List<SyncItem> =
        readableDatabase.rawQuery(
            "SELECT ${cols.joinToString(",")} FROM items WHERE col=? AND deleted=0 ORDER BY updatedAt DESC", arrayOf(col)
        ).use { c ->
            val out = ArrayList<SyncItem>()
            while (c.moveToNext()) out.add(row(c))
            out
        }

    fun listDirty(limit: Int = 500): List<SyncItem> =
        readableDatabase.rawQuery(
            "SELECT ${cols.joinToString(",")} FROM items WHERE dirty=1 ORDER BY updatedAt ASC LIMIT ?", arrayOf(limit.toString())
        ).use { c ->
            val out = ArrayList<SyncItem>()
            while (c.moveToNext()) out.add(row(c))
            out
        }

    fun dirtyCount(): Int =
        readableDatabase.rawQuery("SELECT COUNT(*) FROM items WHERE dirty=1", null).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }

    /** 推送成功：只清 updatedAt 未变的 dirty（避免清掉期间的新改动） */
    fun clearDirty(col: String, key: String, updatedAt: Long) {
        writableDatabase.update(
            "items", ContentValues().apply { put("dirty", 0) },
            "col=? AND key=? AND updatedAt=?", arrayOf(col, key, updatedAt.toString())
        )
    }

    /** 应用服务端下发的条目：比本地新才覆盖（dirty=0）；旧的忽略。返回是否有覆盖。 */
    fun applyRemote(col: String, key: String, valueJson: String?, updatedAt: Long, deleted: Boolean): Boolean {
        val cur = get(col, key)
        if (cur != null && updatedAt <= cur.updatedAt) return false
        writableDatabase.insertWithOnConflict(
            "items", null, cv(SyncItem(col, key, valueJson, updatedAt, deleted, false)), SQLiteDatabase.CONFLICT_REPLACE
        )
        return true
    }
}
