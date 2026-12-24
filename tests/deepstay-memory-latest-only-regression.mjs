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

const { toRequestMessages } = await import(new URL('services/chat/reply.ts', root))
const checks = []

// 1. Pure request assembly: stale per-reply memory snapshots are not replayed; latest context is sent once.
{
  const u1 = { id: 'u1', role: 'user', content: '第一轮', files: [], createdAt: 1000 }
  const a1 = {
    id: 'a1', role: 'assistant', parentId: 'u1', model: 'fixture', status: 'done', stopReason: 'end_turn',
    blocks: [{ type: 'text', text: '第一轮回答' }],
    requestContext: '[核心记忆] 用户希望被叫旧称呼A',
    searchContext: '历史搜索资料甲',
    createdAt: 1001,
  }
  const u2 = { id: 'u2', role: 'user', parentId: 'a1', content: '第二轮', files: [], createdAt: 2000 }
  const a2 = {
    id: 'a2', role: 'assistant', parentId: 'u2', model: 'fixture', status: 'done', stopReason: 'end_turn',
    blocks: [{ type: 'text', text: '第二轮回答' }],
    requestContext: '[核心记忆] 用户希望被叫旧称呼B',
    createdAt: 2001,
  }
  const question = { id: 'u3', role: 'user', parentId: 'a2', content: '最新提问', files: [], createdAt: 3000 }
  const latest = '[核心记忆] 用户希望被叫新称呼C'
  const replayed = toRequestMessages([u1, a1, u2, a2], question, undefined, false, undefined, false, undefined, latest)
  assert.ok(JSON.stringify(replayed).includes('旧称呼A'), 'default keeps upstream per-turn snapshot replay for cache prefix stability')
  const messages = toRequestMessages([u1, a1, u2, a2], question, undefined, false, undefined, false, undefined, latest, undefined, false)
  const serialized = JSON.stringify(messages)
  assert.ok(!serialized.includes('旧称呼A') && !serialized.includes('旧称呼B'), 'historical memory snapshots are not replayed')
  const contextMessages = messages.filter((message) => message.role === 'request_context')
  assert.equal(contextMessages.length, 1, 'only the latest request_context is attached to the current question')
  assert.ok(contextMessages[0].content.includes('新称呼C'))
  const questionIndex = messages.findIndex((message) => message.role === 'user' && message.content === '最新提问')
  assert.ok(messages.indexOf(contextMessages[0]) === questionIndex - 1, 'latest memory sits immediately before the current question')
  assert.ok(serialized.includes('历史搜索资料甲'), 'historical search references are still retained')
  assert.equal(a1.requestContext, '[核心记忆] 用户希望被叫旧称呼A', 'stored message data is not mutated')
  checks.push('toRequestMessages injects only the latest memory before the current question, keeps historical search context, and leaves stored snapshots untouched')
}

// 2. Real store: after compaction, the next request carries current memory once and no stale snapshot text.
const settings = await import(new URL('services/settings.ts', root))
const db = await import(new URL('services/chat/db.ts', root))
const store = await import(new URL('services/chat/store.ts', root))
const drafts = await import(new URL('services/chat/drafts.ts', root))
settings.setLocale('zh-CN')
settings.setApiConnection({
  apiKey: 'memory-latest-key',
  apiBaseUrl: 'https://memory-latest.example.test/v1',
  apiProtocol: 'openai',
  model: 'fixture',
  models: ['fixture'],
})
settings.setContextMemoryEnabled(true)
settings.setReplayMemorySnapshots(false)
settings.setGeneration({ contextTokens: 24_000 })

const chatRequests = []
let extractionCalls = 0
const sse = (text) => new Response(
  `data: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream' } }
)
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  const raw = JSON.stringify(body)
  const isExtract = raw.includes('你只负责整理已有聊天记录')
  if (isExtract) {
    extractionCalls += 1
    return sse(JSON.stringify({
      summary: '最新的相处脉络。',
      records: [{
        kind: 'preference', actor: 'user', realm: 'self_report', key: '称呼',
        text: '用户希望被叫现用称呼',
        sources: [{ messageId: body.messages.at(-1).content.match(/ID: ([^\]\s]+)/)?.[1] ?? '', quote: '' }],
        supersedes: [],
      }],
    }))
  }
  chatRequests.push(body)
  return sse('好的。')
}

await store.initChat()
const id = 'memory-latest-only-store'
const turns = Array.from({ length: 12 }, (_, index) => [
  {
    id: `u-${index}`, role: 'user', content: `第${index}轮闲聊与近况分享，内容足够长用于触发整理。${'日常细节补充。'.repeat(30)}`,
    files: [], createdAt: 1_700_000_000_000 + index * 10_000,
  },
  {
    id: `a-${index}`, role: 'assistant', model: 'fixture', status: 'done', stopReason: 'end_turn',
    blocks: [{ type: 'text', text: `第${index}轮回应。${'温柔回应的细节。'.repeat(30)}` }],
    // Simulate historical replies persisted with an older memory snapshot.
    requestContext: `旧轮次固化记忆快照-${index}：用户希望被叫过时称呼OLD_${index}`,
    createdAt: 1_700_000_000_005 + index * 10_000,
  },
]).flat()
// Keep parent pointers linked so the visible path is linear.
const linked = turns.map((message, index) => ({
  ...message,
  parentId: index === 0 ? null : turns[index - 1].id,
}))
await db.saveSession({ id, title: id, createdAt: 1, updatedAt: 2, messages: linked, contextMemory: { fixed: '固定规则：说话简洁' } })
store.useChatStore.setState((state) => ({ sessions: [...state.sessions, { id, title: id, createdAt: 1, updatedAt: 2 }] }))
store.selectSession(id)
await wait(() => store.useChatStore.getState().sessionCache[id])

async function wait(predicate) {
  const deadline = Date.now() + 10_000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('timeout in latest-only store test')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

drafts.setDraftText(id, '先手动整理一次历史。')
assert.equal(await store.compactSession(id), 'saved')
assert.ok(extractionCalls > 0, 'manual compaction ran through the extraction stub')

const snapshot = await db.loadMemorySnapshot(id)
assert.ok(snapshot && snapshot.segments.some((segment) => segment.checkpoint), 'checkpoint segment saved')

chatRequests.length = 0
drafts.setDraftText(id, '整理后继续聊。')
assert.equal(store.sendMessage(id), true)
await wait(() => !store.useChatStore.getState().streaming[id])

assert.equal(chatRequests.length, 1, 'one chat request sent')
const sentText = JSON.stringify(chatRequests[0].messages)
assert.ok(!sentText.includes('过时称呼OLD_'), 'no stale per-turn snapshot text is replayed in the real request')
const fixedInSystem = (chatRequests[0].system ?? chatRequests[0].messages[0]?.content ?? '').includes('说话简洁')
assert.ok(fixedInSystem, 'fixed memory remains in system')

const storedAfter = await db.loadSession(id)
assert.ok(storedAfter.messages.filter((message) => message.role === 'assistant').length >= 12, 'stored messages and their snapshots remain intact')
checks.push('After real manual compaction, the next store request replays no stale turn snapshots and keeps fixed memory in system')

console.log(JSON.stringify({ passed: true, checks, scope: 'Pure toRequestMessages and real store with mock extraction network.' }, null, 2))
hooks.deregister()
