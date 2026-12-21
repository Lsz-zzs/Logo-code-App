'use strict'

/** 数据库小工具（db 由调用方注入，便于单测与复用；本模块不依赖 wx-server-sdk） */

function errorText(err) {
  if (!err) return ''
  return `${err.errMsg || ''} ${err.message || ''} ${err.errCode || ''}`
}

function isDuplicateError(err) {
  return /duplicate|already exist|-502001|E11000/i.test(errorText(err))
}

function isNotFoundError(err) {
  return /not exist|not found|cannot find|does not exist|-502004/i.test(errorText(err))
}

/** 指定 _id 插入；已存在返回 false（幂等写入的基石） */
async function addIfAbsent(collection, data) {
  try {
    await collection.add({ data })
    return true
  } catch (err) {
    if (isDuplicateError(err)) return false
    throw err
  }
}

async function getDoc(collection, id) {
  if (!id) return null
  try {
    const res = await collection.doc(id).get()
    return (res && res.data) || null
  } catch (err) {
    if (isNotFoundError(err)) return null
    throw err
  }
}

async function setDoc(collection, id, data) {
  await collection.doc(id).set({ data })
  return true
}

function chunk(list, size) {
  const arr = Array.isArray(list) ? list : []
  const n = Number(size) > 0 ? Number(size) : 20
  const result = []
  for (let i = 0; i < arr.length; i += n) {
    result.push(arr.slice(i, i + n))
  }
  return result
}

/** 分批写入（逐批 await，避免打爆数据库连接与并发限制） */
async function batchInsert(collection, rows, size) {
  const groups = chunk(rows, size || 20)
  let inserted = 0
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]
    // eslint-disable-next-line no-await-in-loop
    const results = await Promise.all(group.map((row) => addIfAbsent(collection, row)))
    inserted += results.filter(Boolean).length
  }
  return inserted
}

/** 用 _id 分批更新（每批 Promise.all） */
async function batchUpdateIds(collection, ids, data, size) {
  const groups = chunk(ids, size || 20)
  let updated = 0
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]
    // eslint-disable-next-line no-await-in-loop
    const results = await Promise.all(
      group.map(async (id) => {
        try {
          await collection.doc(id).update({ data })
          return true
        } catch (err) {
          if (isNotFoundError(err)) return false
          throw err
        }
      })
    )
    updated += results.filter(Boolean).length
  }
  return updated
}

function regExpEscape(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildSearchKey(parts) {
  return (parts || [])
    .filter(Boolean)
    .map((item) => String(item).toLowerCase())
    .join(' ')
}

/** 总数：无 where 时 count() 直接可用 */
async function countQuery(query) {
  const res = await query.count()
  return (res && res.total) || 0
}

module.exports = {
  isDuplicateError,
  isNotFoundError,
  addIfAbsent,
  getDoc,
  setDoc,
  chunk,
  batchInsert,
  batchUpdateIds,
  regExpEscape,
  buildSearchKey,
  countQuery
}
