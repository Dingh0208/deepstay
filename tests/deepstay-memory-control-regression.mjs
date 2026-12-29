import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = new URL('../src/', import.meta.url)
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(root.href)) {
      const file = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(fileURLToPath(file))) return { url: file.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(root.href) && url.endsWith('.ts')) {
      return {
        format: 'module',
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
await import('fake-indexeddb/auto')
const saved = new Map()
globalThis.localStorage = {
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value),
  removeItem: (key) => saved.delete(key),
}
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'
globalThis.requestAnimationFrame = (callback) => setTimeout(callback, 0)
globalThis.cancelAnimationFrame = clearTimeout

const settings = await import(new URL('services/settings.ts', root))
const db = await import(new URL('services/chat/db.ts', root))
const store = await import(new URL('services/chat/store.ts', root))
const drafts = await import(new URL('services/chat/drafts.ts', root))
const { loadEffectiveSessionMemory, updateSessionMemoryRecordText, deleteSessionMemoryRecords } =
  await import(new URL('services/chat/memoryControl.ts', root))

settings.setLocale('zh-CN')
settings.setContextMemoryEnabled(true)
settings.setGeneration({ contextTokens: 24_000 })
settings.setApiConnection({
  apiKey: 'memory-control-key',
  apiBaseUrl: 'https://memory-control.example.test/v1',
  apiProtocol: 'openai',
  model: 'fixture',
  models: ['fixture'],
})

const sse = (text) => new Response(
  `data: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream' } }
)
const chatRequests = []
const isExtraction = (body) => JSON.stringify(body).includes('你只负责整理已有聊天记录')
let extractRecordsEnabled = true
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  if (isExtraction(body)) {
    const promptText = body.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')
    const sample = /\[user · [^\]]+ · ([^\]]+)\]\n([^\n]{16})/.exec(promptText)
    const records = sample ? [{
      kind: 'preference', actor: 'user', realm: 'self_report', key: '称呼',
      text: '用户偏好设定记录',
      sources: [{ messageId: sample[1], quote: sample[2] }],
      supersedes: [],
    }] : []
    return sse(JSON.stringify({ summary: '小镇相处的脉络。', records }))
  }
  chatRequests.push(body)
  return sse('我在听。')
}

const wait = async (predicate) => {
  const deadline = Date.now() + 10_000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('memory control test timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
const openSession = async (id, messages) => {
  await db.saveSession({ id, title: id, createdAt: 1, updatedAt: 2, messages })
  store.useChatStore.setState((state) => ({ sessions: [...state.sessions.filter((s) => s.id !== id), { id, title: id, createdAt: 1, updatedAt: 2 }] }))
  store.selectSession(id)
  await wait(() => store.useChatStore.getState().sessionCache[id])
}

const history = Array.from({ length: 12 }, (_, index) => [
  {
    id: `mc-u-${index}`, role: 'user',
    content: index === 0 ? '我希望以后你叫我青禾，这是专属称呼。' : `第${index}轮日常对话。${'今天去了河边散步看云。'.repeat(12)}`,
    files: [], createdAt: 1_700_000_000_000 + index * 20_000,
  },
  {
    id: `mc-a-${index}`, role: 'assistant', model: 'fixture', status: 'done', stopReason: 'end_turn',
    blocks: [{ type: 'text', text: `第${index}轮回应。${'慢慢聊着最近的趣事。'.repeat(12)}` }],
    createdAt: 1_700_000_000_005 + index * 20_000,
  },
]).flat()

await store.initChat()
const id = 'memory-control-main'
await openSession(id, structuredClone(history))
const checks = []

// 1. Preview does not write to DB; applying writes only selected (possibly edited) entries.
const beforePreviewSnapshot = await db.loadMemorySnapshot(id)
const beforeCount = beforePreviewSnapshot.records.length
const result = await store.compactSession(id, { preview: true })
assert.equal(result, 'preview')
const afterPreviewSnapshot = await db.loadMemorySnapshot(id)
assert.equal(afterPreviewSnapshot.records.length, beforeCount, 'dry-run must not write records to IndexedDB')
assert.deepEqual(afterPreviewSnapshot.state, beforePreviewSnapshot.state, 'dry-run must not bump memoryRevision')
const preview = store.getCompactionPreview(id)
assert.ok(preview && preview.update.records.length === 1, 'preview cached one extracted record')
const previewRecordId = preview.update.records[0].id
assert.equal((await db.loadMemorySnapshot(id)).records.length, beforeCount, 'preview record is only in memory cache')
checks.push('Manual compaction preview intercepts commit and never writes records or revisions to the database')

// Editing text inside the preview and applying writes exactly the edited text.
const editedPreviewRecord = { ...preview.update.records[0], text: '用户希望被称呼为青禾（微调）' }
assert.equal(await store.applyCompactionPreview(id, [editedPreviewRecord]), true)
assert.equal(store.getCompactionPreview(id), undefined, 'applied preview is cleared from cache')
const appliedSnapshot = await db.loadMemorySnapshot(id)
assert.ok(appliedSnapshot.records.some((record) => record.id === previewRecordId && record.text === '用户希望被称呼为青禾（微调）'))
assert.ok(!appliedSnapshot.records.some((record) => record.text === '用户希望被称呼为青禾'), 'unedited preview text not written')
checks.push('Applying a preview persists only the selected, user-edited records and clears the cached preview')

// 2. Load effective memory, edit in place, and verify the next real request carries the edited text.
let view = await loadEffectiveSessionMemory(id)
const storedRecord = view.records.find((record) => record.id === previewRecordId)
assert.ok(storedRecord, 'extracted record is active and returned by the editor view')
assert.ok(await updateSessionMemoryRecordText(id, previewRecordId, '用户现在明确要求叫小松'))
view = await loadEffectiveSessionMemory(id)
assert.ok(view.records.some((record) => record.id === previewRecordId && record.text === '用户现在明确要求叫小松'))
assert.ok(!view.records.some((record) => record.text === '用户希望被称呼为青禾（微调）'), 'old text replaced in place')

drafts.setDraftText(id, '继续聊今天的事。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])
assert.equal(chatRequests.length, 1, 'one chat request sent')
assert.ok(JSON.stringify(chatRequests[0]).includes('用户现在明确要求叫小松'), 'edited memory text reaches the outbound prompt')
checks.push('Editing an existing record text updates in place and reaches the next real request without failing source checks')

// 3. Delete removes the latest memory immediately; full disappearance in prompt requires snapshot replay off.
assert.equal(await deleteSessionMemoryRecords(id, [previewRecordId]), true)
chatRequests.length = 0
drafts.setDraftText(id, '再聊两句。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])
assert.equal(chatRequests.length, 1)
const contextsWithReplayOn = chatRequests[0].messages.filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('[本会话历史记忆'))
assert.ok(contextsWithReplayOn.at(-1) && !contextsWithReplayOn.at(-1).content.includes('用户现在明确要求叫小松'), 'latest injected memory no longer carries the deleted record')
assert.ok(contextsWithReplayOn.length > 1, 'historical snapshots still replay by default (explaining why old text can linger)')

// Turn off snapshot replay: next request carries no trace of the deleted text anywhere.
settings.setReplayMemorySnapshots(false)
chatRequests.length = 0
drafts.setDraftText(id, '再确认一次删除效果。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])
assert.equal(chatRequests.length, 1)
assert.ok(!JSON.stringify(chatRequests[0]).includes('用户现在明确要求叫小松'), 'with snapshot replay off, deleted text is fully absent from the next request')

const seeded = { ...editedPreviewRecord, id: `${previewRecordId}-live` }
await db.editMemoryRecords(id, [seeded], [])
await assert.rejects(db.editMemoryRecords('another-session', [], [seeded.id]), /another session/)
const ownerSnapshot = await db.loadMemorySnapshot(id)
assert.ok(ownerSnapshot.records.some((record) => record.id === `${previewRecordId}-live`), 'foreign-session deletion rejected and original record kept')
checks.push('Deleted entries leave the latest memory immediately (and disappear fully when snapshot replay is off); cross-session edits are rejected')

// 4. A stale preview is refused when the conversation changed while the dialog was open.
const staleId = 'memory-control-stale'
await openSession(staleId, structuredClone(history))
const stalePreviewResult = await store.compactSession(staleId, { preview: true })
assert.equal(stalePreviewResult, 'preview')
const staleRows = store.getCompactionPreview(staleId).update.records
assert.ok(staleRows.length >= 1, 'stale preview has records')
// User sends another message while preview is open -> sourceRevision changes.
drafts.setDraftText(staleId, '预览开着时我又发了一条新消息。')
assert.equal(store.sendMessage(staleId), true)
await wait(() => !store.useChatStore.getState().streaming[staleId])
const appliedStale = await store.applyCompactionPreview(staleId, staleRows)
assert.equal(appliedStale, false, 'stale preview must not overwrite newer memory state')
assert.equal(store.getCompactionPreview(staleId), undefined, 'stale preview discarded')
checks.push('A preview becomes invalid once the conversation changes and cannot overwrite newer memory')

// 5. Direct compactSession without preview still writes immediately (upstream contract).
const directId = 'memory-control-direct'
await openSession(directId, structuredClone(history))
const directResult = await store.compactSession(directId)
assert.equal(directResult, 'saved')
const directSnapshot = await db.loadMemorySnapshot(directId)
assert.ok(directSnapshot.records.length >= 1, 'direct compaction writes records immediately')
checks.push('Direct compactSession without preview keeps the existing immediate-write behavior')

console.log(JSON.stringify({ passed: true, checks, scope: 'Real store, IndexedDB and dry-run preview lifecycle with mock extraction network only.' }, null, 2))
hooks.deregister()
