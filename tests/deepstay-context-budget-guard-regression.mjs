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
const { getContextLengthError } = await import(new URL('services/api/errors.ts', root))
const { ApiError } = await import(new URL('services/api/http.ts', root))
const { getWindowInputBudget, fitRequestHistory } = await import(new URL('services/chat/contextLimit.ts', root))
const { estimateRequestTokens } = await import(new URL('services/chat/contextMemory.ts', root))
const { describeReply } = await import(new URL('services/chat/describe.ts', root))

settings.setLocale('zh-CN')
const checks = []

// 1. Pure window budget math: window minus completion reserve and tokenizer headroom.
{
  const exact = getWindowInputBudget(1_048_576, 66_036)
  assert.ok(exact < 1_048_576 - 66_036, 'completion reserve is subtracted from the window')
  assert.ok(exact + 66_036 < 1_048_576 - 8_000, 'headroom leaves room for tokenizer drift')
  assert.ok(getWindowInputBudget(1_048_576, undefined) <= 1_048_576 - 65_536, 'unset max_tokens still reserves output')
  assert.ok(getWindowInputBudget(8_192, 100_000) > 2_000, 'an extreme max_tokens cannot starve a small window below half')
  assert.ok(getWindowInputBudget(1_024, 5_000) > 0, 'tiny windows keep a positive budget')

  const bigBody = {
    system: 'sys',
    tools: [],
    messages: Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `第${i}段${'内容'.repeat(800)}`,
    })),
  }
  const budget = getWindowInputBudget(20_000, 6_000)
  const fitted = fitRequestHistory(bigBody, budget)
  assert.ok(estimateRequestTokens(fitted) <= budget, 'fitRequestHistory fits within the net input budget')
  assert.ok(estimateRequestTokens(fitted) + 6_000 < 20_000, 'fitted input plus completion fits the model window')
  assert.deepEqual(fitted.messages.at(-1), bigBody.messages.at(-1), 'current question is preserved')
  assert.deepEqual(bigBody.messages.length, 20, 'original array is not mutated')
  checks.push('getWindowInputBudget subtracts max_tokens/default reserve plus headroom, and fitRequestHistory fits net input without touching history or current question')
}

// 2. Error parsing extracts exact input/completion split while keeping old contracts.
const screenshotMessage =
  "This model's maximum context length is 1048576 tokens. However, you requested 1048840 tokens (982804 in the messages, 66036 in the completion). Please reduce the length of the messages. (request_id: c95ea2db-7c53-471d-89cc-d0a98c9f11e3)"
assert.deepEqual(getContextLengthError(new ApiError('http', screenshotMessage, 400)), {
  inputTokens: 982804,
  maxInputTokens: 1_048_576 - 66_036,
})
assert.deepEqual(
  getContextLengthError(new ApiError('http', "This model's maximum context length is 8,192 tokens. However, you requested 9,216 tokens (9,000 in the messages, 216 in the completion).", 400)),
  { inputTokens: 9000, maxInputTokens: 8192 - 216 }
)
assert.deepEqual(
  getContextLengthError(new ApiError('http', "This model's maximum context length is 8,192 tokens. However, you requested 9,216 tokens.", 400)),
  {},
  'breakdown-less wording keeps the existing unquantified fallback'
)
assert.deepEqual(
  getContextLengthError(new ApiError('http', "This model's maximum context length is 100 tokens. However, you requested 200 tokens (150 in the messages, 150 in the completion).", 400)),
  {},
  'completion larger than window never yields a negative input ceiling'
)
assert.equal(getContextLengthError(new ApiError('http', 'Unsupported image', 400)), null)
checks.push('getContextLengthError parses exact message/completion split into an input ceiling and preserves legacy fallbacks')

// 3. Unquantified raw overflow text never reaches the user as English + request_id.
{
  const notice = describeReply({
    id: 'r1',
    role: 'assistant',
    model: 'fixture',
    status: 'error',
    createdAt: 1,
    blocks: [],
    error: { kind: 'http', status: 400, message: screenshotMessage },
  })
  assert.ok(notice && notice.presentation !== 'response')
  assert.ok(!notice.text.includes('maximum context length') && !notice.text.includes('request_id'), 'no raw English leak')
  assert.ok(notice.text.includes('1048840') && notice.text.includes('1048576'), 'shows requested and limit numbers')
  checks.push('raw window-overflow text is localized with requested/limit figures when localMessage is absent')
}

// 4. Real store: auto-on retries once with the exact provider ceiling; auto-off still sends once.
const history = Array.from({ length: 16 }, (_, index) => [
  { id: `u-${index}`, role: 'user', content: `第${index}轮设定。${'小镇上的钟楼在傍晚敲响。'.repeat(120)}`, files: [], createdAt: 1_700_000_000_000 + index * 2000 },
  { id: `a-${index}`, role: 'assistant', prefix: false, model: 'fixture', status: 'done', stopReason: 'end_turn', blocks: [{ type: 'text', text: `第${index}轮正文。${'她沿着河岸慢慢走。'.repeat(120)}`, createdAt: 1_700_000_000_001 + index * 2000 }], createdAt: 1_700_000_000_001 + index * 2000 },
]).flat()
const sse = (text) => new Response(
  `data: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'm1', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  { headers: { 'content-type': 'text/event-stream' } }
)
const extraction = () => sse(JSON.stringify({ summary: '小镇日常的脉络。', records: [] }))
const isExtraction = (body) => JSON.stringify(body).includes('你只负责整理已有聊天记录')
const requests = []
let chatAttempts = 0
let overflowMode = 'reject-once'
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  requests.push(body)
  if (isExtraction(body)) return extraction()
  chatAttempts += 1
  if (overflowMode === 'reject-once' && chatAttempts === 1) {
    return Response.json({ error: { message: screenshotMessage } }, { status: 400 })
  }
  return sse('重试后的回复已完成。')
}
const wait = async (predicate) => {
  const deadline = Date.now() + 10_000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('context budget guard test timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
const sendAndWait = async (id, text) => {
  drafts.setDraftText(id, text)
  assert.equal(store.sendMessage(id), true)
  await wait(() => !store.useChatStore.getState().streaming[id])
}

await store.initChat()
settings.setApiConnection({
  apiKey: 'budget-guard-key',
  apiBaseUrl: 'https://budget-guard.example.test/v1',
  apiProtocol: 'openai',
  model: 'fixture-model',
  models: ['fixture-model'],
})

// Auto on: borderline provider rejection recovers in one precise retry without touching stored history.
{
  settings.setContextMemoryEnabled(true)
  settings.setGeneration({ contextTokens: 1_048_576, maxTokens: 66_036 })
  const id = 'budget-auto-on'
  await db.saveSession({ id, title: id, createdAt: 1, updatedAt: 2, messages: structuredClone(history) })
  store.useChatStore.setState((state) => ({ sessions: [...state.sessions, { id, title: id, createdAt: 1, updatedAt: 2 }] }))
  store.selectSession(id)
  await wait(() => store.useChatStore.getState().sessionCache[id])
  const chatBefore = chatAttempts
  const startIndex = requests.length
  await sendAndWait(id, '继续写下一段，保留当前提问原文。')
  const chatBodies = requests.slice(startIndex).filter((body) => !isExtraction(body))
  assert.equal(chatBodies.length, 2, `auto-on should retry once on a quantified overflow, got ${chatBodies.length}`)
  assert.equal(chatAttempts - chatBefore, 2)
  const normalize = (body) => ({ system: body.system ?? body.messages[0]?.content ?? '', messages: body.messages, tools: body.tools ?? [] })
  const firstSize = estimateRequestTokens(normalize(chatBodies[0]))
  const retrySize = estimateRequestTokens(normalize(chatBodies[1]))
  assert.ok(retrySize < firstSize, `retry request is smaller (${retrySize} < ${firstSize})`)
  assert.ok(retrySize <= (1_048_576 - 66_036) * 0.85, 'retry fits within the reported net input ceiling with margin')
  assert.ok(JSON.stringify(chatBodies[1]).includes('继续写下一段，保留当前提问原文。'), 'retry keeps the current question')
  const savedSession = await db.loadSession(id)
  for (const original of history) {
    assert.ok(savedSession.messages.some((message) => message.id === original.id), `stored history keeps ${original.id}`)
  }
  assert.equal(savedSession.messages.at(-1).status, 'done')
  checks.push('With auto on, a quantified 1M-window overflow retries once within the exact net input ceiling, keeping current question and full stored history')
}

// Auto off: explicit opt-out still sends one full request without retrying.
{
  settings.setContextMemoryEnabled(false)
  settings.setGeneration({ contextTokens: 1_048_576, maxTokens: 66_036 })
  const id = 'budget-auto-off'
  await db.saveSession({ id, title: id, createdAt: 1, updatedAt: 2, messages: structuredClone(history) })
  store.useChatStore.setState((state) => ({ sessions: [...state.sessions, { id, title: id, createdAt: 1, updatedAt: 2 }] }))
  store.selectSession(id)
  await wait(() => store.useChatStore.getState().sessionCache[id])
  overflowMode = 'always-reject'
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    return Response.json({ error: { message: screenshotMessage } }, { status: 400 })
  }
  const before = requests.length
  await sendAndWait(id, '关闭压缩时不自动重试')
  assert.equal(requests.length - before, 1, 'opt-out still sends only one request on overflow')
  const failed = await db.loadSession(id)
  const last = failed.messages.at(-1)
  assert.equal(last.status, 'error')
  assert.equal(last.error.localMessage.key, 'replyContextLimitAutoDisabled')
  for (const original of history) {
    assert.ok(failed.messages.some((message) => message.id === original.id), 'opt-out preserves local history')
  }
  checks.push('With auto off, quantified overflow still sends exactly once, never auto-trims or retries, and keeps the opt-out guidance')
}

console.log(JSON.stringify({ passed: true, checks, scope: 'Pure budget/error functions and real store with fake IndexedDB and mock fetch; no network calls.' }, null, 2))
hooks.deregister()
