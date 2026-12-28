import * as db from './db.js'
import { getVisibleMessages } from './branches.js'
import { filterMemoryRecords, memoryFingerprint } from './memoryRecords.js'
import type { MemoryMessage, MemoryRecord } from './memoryTypes.js'

/**
 * 当前会话在下次发送时真正会生效的记忆：固定记忆 + 当前分支有效且未被更正隐藏的条目。
 * 不展示已被取代的旧条目，避免用户删改那些本来就不会发送的内容。
 */
export const loadEffectiveSessionMemory = async (
  sessionId: string
): Promise<{ fixed: string; records: MemoryRecord[] }> => {
  const snapshot = await db.loadMemorySnapshot(sessionId)
  if (!snapshot) {
    return { fixed: '', records: [] }
  }
  const visible = getVisibleMessages(snapshot.session)
  const referenced = new Set(snapshot.records.flatMap((record) => record.sources.map((source) => source.messageId)))
  const path = new Map<string, MemoryMessage>()
  for (const message of visible) {
    path.set(message.id, {
      message,
      fingerprint: referenced.has(message.id) ? await memoryFingerprint(message) : '',
    })
  }
  const records = filterMemoryRecords(snapshot.records, sessionId, path)
  const order = new Map(visible.map((message, index) => [message.id, index]))
  const position = (record: MemoryRecord) =>
    Math.max(...record.sources.map((source) => order.get(source.messageId) ?? -1))
  return {
    fixed: snapshot.session.contextMemory?.fixed ?? '',
    records: [...records].sort((a, b) => position(b) - position(a)),
  }
}

/** 原位更新条目文本：保留原 sources / kind / actor，确保来源与角色校验仍然通过。 */
export const updateSessionMemoryRecordText = async (
  sessionId: string,
  recordId: string,
  text: string
): Promise<boolean> => {
  const nextText = text.trim()
  if (!nextText) {
    return false
  }
  const snapshot = await db.loadMemorySnapshot(sessionId)
  const record = snapshot?.records.find((item) => item.id === recordId)
  if (!record) {
    return false
  }
  return db.editMemoryRecords(sessionId, [{ ...record, text: nextText }], [])
}

/** 物理删除条目，下一轮立即不再注入；不走模型 supersedes 匹配，绝不留下新旧并存。 */
export const deleteSessionMemoryRecords = async (
  sessionId: string,
  recordIds: string[]
): Promise<boolean> =>
  recordIds.length > 0 && db.editMemoryRecords(sessionId, [], recordIds)

/**
 * 批量更新条目的固定状态（单个事务并递增 memoryRevision）：
 * 'pin' 立即固定（也用于批准 AI 的待确认固定建议，同时清除 pinPending）；
 * 'unpin' 取消固定（同时清除 pinPending，条目保留为普通自动记忆，不误删事实）。
 */
export const setSessionMemoryRecordsPinned = async (
  sessionId: string,
  recordIds: string[],
  mode: 'pin' | 'unpin'
): Promise<boolean> => {
  if (recordIds.length === 0) {
    return false
  }
  const snapshot = await db.loadMemorySnapshot(sessionId)
  if (!snapshot) {
    return false
  }
  const ids = new Set(recordIds)
  const puts: MemoryRecord[] = []
  for (const record of snapshot.records) {
    if (!ids.has(record.id) || record.sessionId !== sessionId) {
      continue
    }
    const next: MemoryRecord = { ...record }
    delete next.pinned
    delete next.pinPending
    if (mode === 'pin') {
      next.pinned = true
    }
    puts.push(next)
  }
  return puts.length > 0 && db.editMemoryRecords(sessionId, puts, [])
}
