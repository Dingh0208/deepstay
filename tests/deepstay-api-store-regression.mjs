import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const sourceRoot = new URL('../src/', import.meta.url)
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(sourceRoot.href)) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(sourceRoot.href) && url.endsWith('.ts')) return {
      format: 'module', source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }), shortCircuit: true,
    }
    return nextLoad(url, context)
  },
})
await import(new URL('../node_modules/fake-indexeddb/auto/index.mjs', import.meta.url))
const saved = new Map()
globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) }
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'
globalThis.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0)
globalThis.cancelAnimationFrame = token => clearTimeout(token)
const originalA = { apiKey: 'provider-a-fixture', apiBaseUrl: 'https://provider-a.example.test/v1', apiProtocol: 'openai', model: 'model-a-selected', models: ['model-a-selected'] }
const changedB = { apiKey: 'provider-b-fixture', apiBaseUrl: 'https://provider-b.example.test/v1', apiProtocol: 'openai', model: 'model-b-selected', models: ['model-b-selected'] }
const settings = await import(new URL('services/settings.ts', sourceRoot))
const store = await import(new URL('services/chat/store.ts', sourceRoot))
const drafts = await import(new URL('services/chat/drafts.ts', sourceRoot))
const db = await import(new URL('services/chat/db.ts', sourceRoot))
const { getReplyMetrics, getTokenRate } = await import(new URL('services/chat/replyMetrics.ts', sourceRoot))
const { estimateRequestParts, estimateRequestTokens } = await import(new URL('services/chat/contextMemory.ts', sourceRoot))
const checks = [], requests = []
for (const model of ['deepseek-v4-pro', 'deepseek-v4-pro-20261120', 'deepseek-flash', 'deepseek-v4-flash']) {
  assert.deepEqual(store.serverTools(true, model), [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
    { type: 'deepseek_web_search', name: 'deepseek_web_search' },
  ], `${model} must use the official DeepSeek extension tools`)
  assert.deepEqual(store.serverTools(false, model), [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ], `${model} keeps link reading when smart search is off`)
}
const encoder = new TextEncoder()
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  requests.push({ url: String(url), key: new Headers(init.headers).get('Authorization'), body })
  const expected = requests.length === 1 ? originalA : changedB
  assert.equal(url, `${expected.apiBaseUrl}/chat/completions`)
  assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${expected.apiKey}`)
  assert.equal(body.model, expected.model)
  const content = requests.length === 1 ? '第一个供应商完整回答' : '第二个供应商完整回答'
  return new Response(new ReadableStream({ start(controller) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'store-reply', model: body.model, choices: [{ index: 0, delta: { reasoning_content: '认真思考' }, finish_reason: null }] })}\n\n`))
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'store-reply', choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
    controller.close()
  } }), { headers: { 'Content-Type': 'text/event-stream' } })
}
const waitIdle = () => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => { unsubscribe(); reject(new Error('Store request failed to settle')) }, 5000)
  const inspect = state => {
    if (Object.keys(state.streaming).length === 0) {
      clearTimeout(timeout)
      unsubscribe()
      resolve()
    }
  }
  const unsubscribe = store.useChatStore.subscribe(inspect)
  inspect(store.useChatStore.getState())
})
await store.initChat()
settings.setApiConnection(originalA)
settings.setThinking(true)
drafts.setDraftText(null, '第一条问题')
assert.equal(store.sendMessage(null), true)
const firstId = store.useChatStore.getState().activeId
assert.ok(store.useChatStore.getState().streaming[firstId])
assert.equal(requests.length, 0)
const visibleReasoning = []
const unsubscribeReasoning = store.useChatStore.subscribe((state) => {
  const reply = state.sessionCache[firstId]?.messages[1]
  if (state.streaming[firstId] && reply?.status === 'streaming') {
    visibleReasoning.push({
      thinking: reply.blocks.find(block => block.type === 'thinking')?.thinking,
      answer: reply.blocks.find(block => block.type === 'text')?.text,
    })
  }
})
// This change occurs before prepareFiles' awaited work settles. The first turn
// must remain a coherent URL/key/model snapshot; the next turn uses the new one.
settings.setApiConnection(changedB)
const longSystemPrompt = '\n  \t' + '设'.repeat(50_000) + '\r\n  '
settings.setGeneration({
  system: longSystemPrompt,
  temperature: 0.7,
  topP: 0.9,
  maxTokens: 640,
  contextTokens: 1_000_000,
  frequencyPenalty: 0,
  presencePenalty: -0.3,
  stop: ['结束标记', '结束标记'],
})
await waitIdle()
unsubscribeReasoning()
if (requests.length === 0) console.log(store.useChatStore.getState().sessionCache[firstId].messages[1])
assert.equal(requests.length, 1)
assert.equal(requests[0].body.max_tokens, undefined)
assert.notEqual(requests[0].body.messages[0].content, longSystemPrompt)
const first = store.useChatStore.getState().sessionCache[firstId]
assert.equal(first.messages[1].model, originalA.model)
assert.equal(first.messages[1].status, 'done')
assert.equal(first.messages[1].blocks.filter(block => block.type === 'text').map(block => block.text).join(''), '第一个供应商完整回答')
assert.ok(visibleReasoning.some(({ thinking, answer }) => thinking === '认真思考' && answer === undefined))
checks.push('A real sendMessage snapshots selected URL, key and model before async preparation; changing provider settings during that await never mixes old model with a new destination/key')
checks.push('The first send is accepted before network preparation and shows reasoning before the answer even when both stream fragments are already buffered')

drafts.setDraftText(firstId, '继续对话')
assert.equal(store.sendMessage(firstId), true)
await waitIdle()
assert.equal(requests.length, 2)
assert.equal(requests[1].body.messages.some(message => message.content === '第一条问题'), true)
assert.equal(requests[1].body.messages.some(message => message.content === '第一个供应商完整回答'), true)
assert.equal(requests[1].body.messages[requests[1].body.messages.length - 1].content, '继续对话')
assert.deepEqual(requests[1].body.messages[0], { role: 'system', content: longSystemPrompt })
const { temperature, top_p, max_tokens, frequency_penalty, presence_penalty, stop, stream } = requests[1].body
assert.deepEqual(
  { temperature, top_p, max_tokens, frequency_penalty, presence_penalty, stop, stream },
  { temperature: 0.7, top_p: 0.9, max_tokens: 640, frequency_penalty: 0, presence_penalty: -0.3, stop: ['结束标记'], stream: true }
)
assert.equal(requests[1].body.contextTokens, undefined)
const { useSettings: reloadedSettings } = await import(new URL('services/settings.ts?generation-reload', sourceRoot))
assert.equal(reloadedSettings.getState().generation.contextTokens, 1_000_000)
assert.equal(reloadedSettings.getState().generation.system, longSystemPrompt)
settings.setGeneration({})
assert.equal(saved.has('deepstay:generation'), false)
checks.push('A 50,000-character Chinese global prompt with surrounding whitespace persists without truncation and is sent intact on the next request')
checks.push('Generation settings are snapshotted per send; OpenAI receives only the configured request fields and streaming stays enabled')
const second = store.useChatStore.getState().sessionCache[firstId]
assert.equal(second.messages[3].model, changedB.model)
assert.equal(second.messages[3].status, 'done')
assert.equal(second.messages[3].blocks.filter(block => block.type === 'thinking').map(block => block.thinking).join(''), '认真思考')
assert.equal(second.messages[3].blocks.filter(block => block.type === 'text').map(block => block.text).join(''), '第二个供应商完整回答')
const stored = await db.loadSession(firstId)
assert.equal(stored.messages.length, 4)
assert.equal(stored.messages[3].model, changedB.model)
checks.push('The next real turn uses the new selected provider/model, includes the full prior text history, renders thinking plus answer and persists both turns in IndexedDB')

// Cancel while the UI has accepted the input but the next task has not started preflight.
drafts.setDraftText(firstId, '立即停止')
assert.equal(store.sendMessage(firstId), true)
assert.equal(store.sendMessage(firstId), false)
store.stopReply(firstId)
await waitIdle()
assert.equal(requests.length, 2)
const stopped = await db.loadSession(firstId)
assert.equal(stopped.messages.at(-2).content, '立即停止')
assert.equal(stopped.messages.at(-1).status, 'stopped')
checks.push('An immediate stop prevents starting a request and preserves the accepted question')

const longId = 'long-deepseek-history'
const title = '长历史验收'
const rounds = 1200
const messages = Array.from({ length: rounds * 2 }, (_, index) => {
  const common = {
    id: String(index),
    createdAt: index,
    parentId: index > 0 ? String(index - 1) : null,
    selectedChildId: index + 1 < rounds * 2 ? String(index + 1) : undefined,
  }
  return index % 2
    ? { ...common, role: 'assistant', status: 'done', blocks: [{ type: 'text', text: '旧回答' }] }
    : {
        ...common,
        role: 'user',
        content: '旧问题',
        files: index === 0
          ? [{ id: 'image', serverId: 'fixture-image', name: 'example.png', size: 128, isImage: true, mimeType: 'image/png' }]
          : [],
      }
})
const summary = { id: longId, title, createdAt: 0, updatedAt: rounds * 2 }
await db.saveSession({ ...summary, messages, rootMessageId: '0' })
store.useChatStore.setState(state => ({ sessions: [...state.sessions, summary] }))
await store.openHistoryMatch(longId, null)
const originalRevision = (await db.loadMemorySnapshot(longId)).state.sourceRevision
settings.setApiConnection({
  apiKey: 'deepseek-fixture',
  apiBaseUrl: 'https://api.deepseek.com',
  apiProtocol: 'deepseek',
  model: 'deepseek-v4-pro',
  models: ['deepseek-v4-pro'],
})
const officialReply = (body) => {
  const frames = [
    { type: 'message_start', message: { id: 'fixture', model: body.model } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '新回答' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    { type: 'message_stop' },
  ]
  return new Response(frames.map(payload => `data: ${JSON.stringify(payload)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } })
}
const officialRequests = []
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  officialRequests.push({ url: String(url), body })
  return officialReply(body)
}
drafts.setDraftText(longId, '续聊')
assert.equal(store.sendMessage(longId), true)
assert.equal(officialRequests.length, 0)
await waitIdle()
store.regenerateReply(longId)
await waitIdle()
assert.equal(officialRequests.length, 2)
for (const request of officialRequests) {
  assert.equal(request.url, 'https://api.deepseek.com/anthropic/v1/messages')
  assert.equal(request.body.messages.filter(message => message.role !== 'latest_reminder').length, rounds * 2 + 1)
  assert.ok(request.body.messages.some(message => message.role === 'latest_reminder'), 'Official Pro retains the latest reminder')
  assert.equal(request.body.messages[0].content[0].source.file_id, 'fixture-image')
  assert.equal(request.body.messages.at(-1).content, '续聊')
}
const longSaved = await db.loadMemorySnapshot(longId)
assert.equal(longSaved.state.sourceRevision - originalRevision, 4) // One acceptance and one completion save per turn.
assert.equal(longSaved.session.messages.length, rounds * 2 + 3) // The first reply and the regenerated version are retained.
checks.push('A 1200-turn official history keeps its attachment reference and full protocol context on send and regenerate, with one acceptance and one completion save each')

const image = id => ({ id, serverId: `file-api-${id}`, name: `${id}.png`, size: 4, isImage: true, mimeType: 'image/png' })
const badImage = image('unsupported')
const goodImage = image('supported')
const badOnly = image('unsupported-only')
const unclassifiedImage = image('unsupported-unclassified')
const openImageHistory = async (id, questions) => {
  const summary = { id, title: id, createdAt: 1, updatedAt: questions.length * 2 }
  const messages = questions.flatMap(({ content, files }, i) => [
    { id: `q${i}`, parentId: i ? `a${i - 1}` : null, selectedChildId: `a${i}`, createdAt: i * 2 + 1,
      role: 'user', content, files },
    { id: `a${i}`, parentId: `q${i}`, selectedChildId: i + 1 < questions.length ? `q${i + 1}` : undefined,
      createdAt: i * 2 + 2, role: 'assistant', status: 'done',
      latestReminder: '旧提醒', blocks: [{ type: 'text', text: `旧回答${i}` }] },
  ])
  await db.saveSession({ ...summary, messages, rootMessageId: 'q0' },
    questions.flatMap(({ files }) => files.map(({ id }) => ({ id, blob: new Blob(['test'], { type: 'image/png' }) }))))
  store.useChatStore.setState(state => ({ sessions: [...state.sessions, summary] }))
  await store.openHistoryMatch(id, null)
}
const imageRequests = []
const rejected = [badImage.serverId, badOnly.serverId, unclassifiedImage.serverId]
let invalidIndex = false
let errorAfterContent = false
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  imageRequests.push(body.messages.filter(message => message.role !== 'latest_reminder'))
  for (const [i, message] of body.messages.entries()) {
    if (message.role !== 'user' || !Array.isArray(message.content)) continue
    const block = message.content.findIndex(item => item.type === 'image' && rejected.includes(item.source.file_id))
    if (block !== -1) {
      const error = {
        message: `messages.${i}.content.${invalidIndex ? message.content.length - 1 : block}: You have uploaded an unsupported image. ` +
          'Please make sure your image is valid and in a supported image format.',
      }
      if (errorAfterContent) {
        const frames = [
          { type: 'message_start', message: { id: 'partial-reply', model: body.model } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '已收到的部分' } },
          { type: 'error', error },
        ]
        return new Response(frames.map(payload => `data: ${JSON.stringify(payload)}\n\n`).join(''),
          { headers: { 'Content-Type': 'text/event-stream' } })
      }
      return Response.json({ error }, { status: 400 })
    }
  }
  return officialReply(body)
}
const imageHistory = 'image-errors-in-history'
await openImageHistory(imageHistory, [
  { content: '旧问题', files: [badImage, goodImage] },
  { content: '', files: [badOnly] },
])
drafts.setDraftText(imageHistory, '好')
assert.equal(store.sendMessage(imageHistory), true)
await waitIdle()
assert.equal(imageRequests.length, 3)
assert.equal(imageRequests[0][0].role, 'user')
assert.equal(imageRequests[0][0].content[0].source.file_id, badImage.serverId)
assert.equal(imageRequests[1][0].content[0].source.file_id, goodImage.serverId)
assert.equal(imageRequests[1].some(message => message.content[0]?.source?.file_id === badOnly.serverId), true)
assert.deepEqual(imageRequests[2][0].content,
  [{ type: 'image', source: { type: 'file', file_id: goodImage.serverId } }, { type: 'text', text: '旧问题' }])
assert.equal(imageRequests[2].some(message => message.content[0]?.text === '旧回答1'), false)
assert.equal(imageRequests[2].at(-1).content, '好')
const repaired = await db.loadSession(imageHistory)
assert.deepEqual(repaired.messages[0].files, [badImage, goodImage])
assert.deepEqual(repaired.messages[2].files, [badOnly])
assert.equal((await db.loadFile(badImage.id)).size, 4)
assert.equal(repaired.messages.at(-1).status, 'done')
assert.equal(repaired.messages.at(-1).blocks[0].text, '新回答')
checks.push('A text-only send with rejected historical images retries only the offending references and preserves the original files, valid image and question in IndexedDB')

const beforeFollowUp = imageRequests.length
drafts.setDraftText(imageHistory, '继续刚才的对话')
assert.equal(store.sendMessage(imageHistory), true)
await waitIdle()
assert.equal(imageRequests.length, beforeFollowUp + 1)
assert.deepEqual(imageRequests.at(-1)[0].content, imageRequests[2][0].content)
checks.push('Later sends do not resubmit confirmed rejected historical image references on the same connection')

const currentImage = 'image-error-in-current-turn'
await openImageHistory(currentImage, [{ content: '当前问题', files: [badImage] }])
store.regenerateReply(currentImage)
await waitIdle()
assert.equal(imageRequests.length, beforeFollowUp + 2)
const currentRejected = (await db.loadSession(currentImage)).messages.at(-1)
assert.equal(currentRejected.status, 'error')
assert.equal(currentRejected.error.localMessage.key, 'replyUnsupportedImage')
checks.push('An image attached to the current question is never retried without the attachment')

invalidIndex = true
const unknownSource = 'image-error-with-nonimage-index'
await openImageHistory(unknownSource, [{ content: '这是真实的文字块索引', files: [unclassifiedImage] }])
drafts.setDraftText(unknownSource, '好')
assert.equal(store.sendMessage(unknownSource), true)
await waitIdle()
assert.equal(imageRequests.length, beforeFollowUp + 3)
assert.equal((await db.loadSession(unknownSource)).messages.at(-1).error.localMessage.key, 'replyUnsupportedImage')
checks.push('A validation path pointing at a text block cannot remove an image from the request')

invalidIndex = false
errorAfterContent = true
drafts.setDraftText(unknownSource, '继续')
assert.equal(store.sendMessage(unknownSource), true)
await waitIdle()
assert.equal(imageRequests.length, beforeFollowUp + 4)
const partial = (await db.loadSession(unknownSource)).messages.at(-1)
assert.equal(partial.status, 'error')
assert.equal(partial.blocks[0].text, '已收到的部分')
assert.equal(partial.error.localMessage.key, 'replyUnsupportedImage')
checks.push('An image error after the response begins preserves the partial reply and cannot start a new request')

const pureText = 'no-image-request'
await openImageHistory(pureText, [{ content: '这里整段聊天从未发过图', files: [] }])
let pureTextRequests = 0
globalThis.fetch = async (_url, init) => {
  pureTextRequests += 1
  const body = JSON.parse(init.body)
  assert.ok(body.messages.every(message => typeof message.content === 'string' ||
    message.content.every(block => block.type !== 'image')))
  return Response.json({ error: { message: 'messages[0].content[0]: You have uploaded an invalid image.' } }, { status: 422 })
}
drafts.setDraftText(pureText, '好')
assert.equal(store.sendMessage(pureText), true)
await waitIdle()
assert.equal(pureTextRequests, 1)
const noImageError = (await db.loadSession(pureText)).messages.at(-1).error
assert.equal(noImageError.localMessage.key, 'replyImageErrorWithoutAttachment')
checks.push('A provider image rejection on an actual text-only request does not accuse users of attaching an image or secretly repeat the same request')

// A provider may count decoded/server-side image bytes differently from local metadata.
const totalImagesId = 'aggregate-image-limit'
await openImageHistory(totalImagesId, [{ content: '历史照片说明', files: [goodImage] }])
let totalImageRequests = 0
let lastTotalBody
globalThis.fetch = async (_url, init) => {
  totalImageRequests++
  lastTotalBody = JSON.parse(init.body)
  if (totalImageRequests === 1) return Response.json({ error: { message: 'messages: Total image size exceeds the limit:max 200 MB per request, got 209 MB' } }, { status: 400 })
  assert.ok(lastTotalBody.messages.every(message => typeof message.content === 'string' || message.content.every(block => block.type !== 'image')))
  return officialReply(lastTotalBody)
}
drafts.setDraftText(totalImagesId, '继续')
assert.equal(store.sendMessage(totalImagesId), true)
await waitIdle()
assert.equal(totalImageRequests, 2)
assert.ok(lastTotalBody.messages.some(message => typeof message.content === 'string' && message.content.includes('历史照片说明')))
assert.equal((await db.loadSession(totalImagesId)).messages[0].files[0].serverId, goodImage.serverId)
assert.equal((await db.loadSession(totalImagesId)).messages.at(-1).status, 'done')
checks.push('An aggregate image-size rejection retries at most once without historical image payloads and preserves the historical photo, text and final answer')

const savedOfficialConnection = settings.useSettings.getState()
settings.setApiConnection(changedB)
const relayPhoto = image('relay-history-photo')
await openImageHistory('relay-total-image-limit', [{ content: '第三方历史照片', files: [relayPhoto] }])
const relayPng = new Uint8Array(24)
const relayView = new DataView(relayPng.buffer)
relayView.setUint32(0, 0x89504e47); relayView.setUint32(4, 0x0d0a1a0a)
relayView.setUint32(16, 32); relayView.setUint32(20, 32)
await db.saveFiles([{ id: relayPhoto.id, blob: new Blob([relayPng], { type: 'image/png' }) }])
let relayTotalRequests = 0
globalThis.fetch = async (_url, init) => {
  relayTotalRequests++
  const body = JSON.parse(init.body)
  if (relayTotalRequests === 1) {
    assert.ok(body.messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === 'image_url')))
    return Response.json({ error: { message: 'messages: Total image size exceeds the limit:max 200 MB per request, got 209 MB' } }, { status: 400 })
  }
  assert.ok(body.messages.every(message => !Array.isArray(message.content) || message.content.every(block => block.type !== 'image_url')))
  return new Response('data: ' + JSON.stringify({ id: 'relay-retry', choices: [{ index: 0, delta: { content: '第三方继续成功' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
}
drafts.setDraftText('relay-total-image-limit', '继续')
assert.equal(store.sendMessage('relay-total-image-limit'), true)
await waitIdle()
assert.equal(relayTotalRequests, 2)
assert.equal((await db.loadSession('relay-total-image-limit')).messages.at(-1).status, 'done')
assert.equal((await db.loadFile(relayPhoto.id)).size, 24)
settings.setApiConnection(savedOfficialConnection)
checks.push('A third-party OpenAI-compatible inline image request also recovers from the aggregate limit once, retaining the local original and final streamed answer')

settings.setApiConnection(changedB)
const selectedImage = new Uint8Array(24)
const selectedImageView = new DataView(selectedImage.buffer)
selectedImageView.setUint32(0, 0x89504e47)
selectedImageView.setUint32(4, 0x0d0a1a0a)
selectedImageView.setUint32(16, 1)
selectedImageView.setUint32(20, 1)
const selectedImageRequests = []
globalThis.fetch = async (url, init) => {
  selectedImageRequests.push(String(url))
  assert.equal(url, `${changedB.apiBaseUrl}/chat/completions`, 'Third-party attachments must not call the DeepSeek Files API')
  assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${changedB.apiKey}`)
  const body = JSON.parse(init.body)
  const imageMessage = body.messages.find(message => Array.isArray(message.content) &&
    message.content.some(block => block.type === 'image_url'))
  assert.ok(imageMessage)
  assert.match(imageMessage.content.find(block => block.type === 'image_url').image_url.url, /^data:image\/png;base64,/)
  return new Response(`data: ${JSON.stringify({ id: 'third-party-local-image', choices: [{ index: 0, delta: { content: '已收到图片' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } })
}
assert.equal(drafts.addDraftFiles(null, [new File([selectedImage], 'third-party.png', { type: 'image/png' })], changedB.apiKey), null)
assert.equal(store.sendMessage(null), true)
const selectedImageSession = store.useChatStore.getState().activeId
await waitIdle()
assert.deepEqual(selectedImageRequests, [`${changedB.apiBaseUrl}/chat/completions`])
assert.equal((await db.loadSession(selectedImageSession)).messages.at(-1).status, 'done')
settings.setApiConnection(savedOfficialConnection)
checks.push('A newly selected third-party image travels through the real draft and chat store as an inline OpenAI data URL, with no Files API upload')

const { exportArchive } = await import(new URL('services/chat/history/exportArchive.ts', sourceRoot))
const { importHistory } = await import(new URL('services/chat/backup.ts', sourceRoot))
const importedImageSource = 'imported-image-source'
const importedImage = image('bad-import')
await openImageHistory(importedImageSource, [{ content: '归档里有文字还有历史图片', files: [importedImage] }])
await db.saveFiles([{ id: importedImage.id, blob: new Blob([
  Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
], { type: 'image/png' }) }])
const archive = await exportArchive([{ ...await db.loadSession(importedImageSource), id: 'external-import-image-source', createdAt: 123456 }])
assert.equal(await importHistory(new File([archive], 'image-history.zip', { type: 'application/zip' })), 1)
const importedId = store.useChatStore.getState().activeId
assert.notEqual(importedId, importedImageSource)
const originalImportedAttachment = (await db.loadSession(importedId)).messages[0].files[0]
assert.equal(originalImportedAttachment.serverId, null)
let uploads = 0
const importedRequests = []
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/files')) {
    uploads += 1
    assert.equal(init.body.get('file').type, 'image/png')
    return Response.json({ id: 'file-api-imported-history' })
  }
  const body = JSON.parse(init.body)
  importedRequests.push(body)
  const images = body.messages.flatMap(message => typeof message.content === 'string' ? [] :
    message.content.filter(block => block.type === 'image'))
  if (images.length) {
    assert.deepEqual(images.map(block => block.source.file_id), ['file-api-imported-history'])
    return Response.json({ error: { message: 'You have uploaded an unsupported image.' } }, { status: 400 })
  }
  return officialReply(body)
}
drafts.setDraftText(importedId, '继续导入的聊天')
assert.equal(store.sendMessage(importedId), true)
await waitIdle()
assert.equal(uploads, 1)
assert.equal(importedRequests.length, 2)
assert.ok(importedRequests[1].messages.some(message => message.content === '归档里有文字还有历史图片'))
assert.equal(importedRequests[1].messages.at(-1).content, '继续导入的聊天')
const afterImportReply = await db.loadSession(importedId)
assert.equal(afterImportReply.messages.at(-1).status, 'done')
assert.equal(afterImportReply.messages[0].files[0].id, originalImportedAttachment.id)
assert.equal((await db.loadFile(originalImportedAttachment.id)).size, 8)
checks.push('A real import with an unindexed historical image rejection can continue without compression, while retaining its original image and text')

settings.setApiConnection({ ...changedB, model: 'window-budget-fixture' })
settings.setContextMemoryEnabled(false)
const windowId = 'one-million-token-window'
const oldest = '往'.repeat(680_000)
const recent = '近'.repeat(20_000)
const windowHistory = [
  { role: 'user', id: 'old-q', content: '最早的提问', files: [], createdAt: 1 },
  { role: 'assistant', id: 'old-a', status: 'done', blocks: [{ type: 'text', text: oldest }], createdAt: 2 },
  { role: 'user', id: 'recent-q', content: '近期提问', files: [], createdAt: 3 },
  { role: 'assistant', id: 'recent-a', status: 'done', blocks: [{ type: 'text', text: recent }], createdAt: 4 },
]
await db.saveSession({ id: windowId, title: '窗口验收', createdAt: 1, updatedAt: 4, messages: windowHistory })
store.useChatStore.setState(state => ({ sessions: [...state.sessions, { id: windowId, title: '窗口验收', createdAt: 1, updatedAt: 4 }] }))
await store.openHistoryMatch(windowId, null)
const windowRequests = []
globalThis.fetch = async (_url, init) => {
  windowRequests.push(JSON.parse(init.body))
  return new Response('data: {"choices":[{"index":0,"delta":{"content":"已收到"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })
}
drafts.setDraftText(windowId, '在默认窗口继续')
assert.equal(store.sendMessage(windowId), true)
await waitIdle()
assert.equal(windowRequests.length, 1)
assert.ok(windowRequests[0].messages.some(({content}) => content === oldest), 'Auto off retains history above the default request budget')
assert.ok(windowRequests[0].messages.some(({content}) => content === recent))
assert.equal(windowRequests[0].messages.at(-1).content, '在默认窗口继续')
settings.setGeneration({ contextTokens: 4096 })
drafts.setDraftText(windowId, '在自定义窗口继续')
assert.equal(store.sendMessage(windowId), true)
await waitIdle()
assert.equal(windowRequests.length, 2)
assert.ok(windowRequests[1].messages.some(({content}) => content === recent), 'A smaller route window must not silently trim history with auto off')
assert.equal(store.getEffectiveContextInputBudget(), 4096)
assert.equal(windowRequests[1].messages.at(-1).content, '在自定义窗口继续')
assert.equal((await db.loadSession(windowId)).messages[1].blocks[0].text.length, oldest.length)
settings.setModel('window-budget-other-model')
drafts.setDraftText(windowId, '切换到默认窗口的模型')
assert.equal(store.sendMessage(windowId), true)
await waitIdle()
assert.equal(windowRequests.length, 3)
assert.ok(windowRequests[2].messages.some(({content}) => content === recent), 'A newly selected model uses its own default request budget')
settings.setModel('window-budget-fixture')
drafts.setDraftText(windowId, '切回自定义窗口的模型')
assert.equal(store.sendMessage(windowId), true)
await waitIdle()
assert.equal(windowRequests.length, 4)
assert.ok(windowRequests[3].messages.some(({content}) => content === recent), 'Restoring a model window must not override the disabled compression setting')
assert.equal(store.getEffectiveContextInputBudget(), 4096)
settings.setGeneration({})
checks.push('With auto compression off, requests retain all history above the default budget or a smaller custom model window')
checks.push('Switching models restores the saved route capacity without silently trimming outbound or local history when auto is off')

// A real request can be rejected even when the local tokenizer estimate differs from the provider.
settings.setApiConnection({ ...changedB, model: 'length-limit-fixture' })
settings.setContextMemoryEnabled(true)
const limitId = 'context-length-overflow'
const limitHistory = Array.from({ length: 32 }, (_, index) => [
  { role: 'user', id: 'limit-user-' + index, content: '旧问题 ' + index, files: [], createdAt: index },
  { role: 'assistant', id: 'limit-answer-' + index, model: 'length-limit-fixture', status: 'done',
    prefix: false, stopReason: 'end_turn', blocks: [{type:'text',text:'长回复。'.repeat(350)}], createdAt: index },
]).flat()
await db.saveSession({ id: limitId, title: '长度回归', createdAt: 0, updatedAt: 1, messages: limitHistory })
store.useChatStore.setState(state => ({ sessions: [...state.sessions, { id: limitId, title: '长度回归', createdAt: 0, updatedAt: 1 }] }))
await store.openHistoryMatch(limitId, null)
const limitedRequests = []
const rejectLength = () => Response.json({error:{message:'user input too long, 70668 tokens exceeds max 32768 tokens (request_id: fixture)'}},{status:400})
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  limitedRequests.push(body)
  if (body.messages.length > 25) return rejectLength()
  return new Response('data: ' + JSON.stringify({choices:[{index:0, delta:{content:'成功续聊'}, finish_reason:'stop'}]}) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })
}
drafts.setDraftText(limitId, '1')
const initialPredictionBudget = store.getEffectiveContextInputBudget()
assert.equal(store.sendMessage(limitId), true)
await waitIdle()
assert.equal(limitedRequests.length, 2)
assert.ok(limitedRequests[1].messages.length < limitedRequests[0].messages.length)
assert.equal(limitedRequests[1].messages.at(-1).content, '1')
assert.ok(limitedRequests[1].messages.some(({content})=>content==='旧问题 31'))
assert.ok(!limitedRequests[1].messages.some(({content})=>content==='旧问题 0'))
const [limitedSystem, ...fitMessages] = limitedRequests[1].messages
assert.deepEqual((await db.loadSession(limitId)).messages.at(-1).metrics, estimateRequestParts({
  system: limitedSystem.content,
  tools: [],
  messages: fitMessages.map(({ role, content }) => ({
    role: role === 'system' ? 'latest_reminder' : role,
    content: role === 'assistant' ? [{ type: 'text', text: content }] : content,
  })),
}))
assert.equal((await db.loadSession(limitId)).messages.at(-1).status, 'done')
assert.deepEqual((await db.loadSession(limitId)).messages.slice(0, limitHistory.length).map(({id})=>id), limitHistory.map(({id})=>id))
const learnedPredictionBudget = store.getEffectiveContextInputBudget()
assert.ok(learnedPredictionBudget < initialPredictionBudget, 'The next-request preview shares the provider-confirmed budget')
const originalThinking = settings.useSettings.getState().thinking
settings.setThinking(!originalThinking)
assert.equal(store.getEffectiveContextInputBudget(), initialPredictionBudget, 'Learned limits stay on their thinking route')
settings.setThinking(originalThinking)
settings.setApiConnection({ ...changedB, model: 'length-limit-fixture', apiKey: 'different-fixture-key' })
assert.equal(store.getEffectiveContextInputBudget(), initialPredictionBudget, 'A changed credential cannot inherit another account\'s learned limit')
settings.setApiConnection({ ...changedB, model: 'length-limit-fixture' })
assert.equal(store.getEffectiveContextInputBudget(), learnedPredictionBudget)
const predictionModule = await import(new URL('services/chat/contextPrediction.ts', sourceRoot))
const nextPrediction = await predictionModule.predictNextContext({
  session: store.useChatStore.getState().sessionCache[limitId], text: '再继续', files: [],
  system: settings.useSettings.getState().generation.system ?? store.SYSTEM_PROMPT,
  tools: [], model: 'length-limit-fixture', thinking: originalThinking,
  connection: { baseUrl: changedB.apiBaseUrl, protocol: changedB.apiProtocol },
  inputBudget: learnedPredictionBudget, automaticCompaction: true, signal: new AbortController().signal,
})
assert.ok(nextPrediction.system + nextPrediction.tools + nextPrediction.messages <= learnedPredictionBudget)
settings.setContextMemoryEnabled(false)
drafts.setDraftText(limitId, '再继续')
assert.equal(store.sendMessage(limitId), true)
await waitIdle()
assert.equal(limitedRequests.length, 3, 'Disabling auto must send one normal request without using the learned limit to trim history')
assert.equal(limitedRequests[2].messages.at(-1).content, '再继续')
assert.ok(limitedRequests[2].messages.some(({content}) => content === '旧问题 0'))
assert.equal((await db.loadSession(limitId)).messages.at(-1).error.localMessage.key, 'replyContextLimitAutoDisabled')
checks.push('With auto on a provider length rejection retries within a learned route budget; turning auto off stops fitting that budget and preserves the full history')

settings.setApiConnection({ ...changedB, model: 'always-reject-length' })
let repeatedRejections = 0
const repeatedRequestSizes = []
globalThis.fetch = async (_url, init) => {
  repeatedRejections += 1
  repeatedRequestSizes.push(JSON.parse(init.body).messages.length)
  return rejectLength()
}
drafts.setDraftText(limitId, '不能一直重试')
assert.equal(store.sendMessage(limitId), true)
await waitIdle()
assert.equal(repeatedRejections, 1)
assert.equal((await db.loadSession(limitId)).messages.at(-1).error.localMessage.key, 'replyContextLimitAutoDisabled')
const firstRejectedRequestSize = repeatedRequestSizes[0]
repeatedRequestSizes.length = 0
drafts.setDraftText(limitId, '继续对话')
assert.equal(store.sendMessage(limitId), true)
await waitIdle()
assert.ok(repeatedRequestSizes[0] >= firstRejectedRequestSize, 'Auto off keeps the original history on every turn rather than shrinking after rejections')
checks.push('With auto off, repeated provider length rejections never trim history or issue a smaller retry')
repeatedRejections = 0
store.newChat()
drafts.setDraftText(null, '唯一的新消息')
assert.equal(store.sendMessage(null), true)
const newSessionId = store.useChatStore.getState().activeId
assert.equal(store.useChatStore.getState().sessionCache[newSessionId]?.linearMessagePath, true)
await waitIdle()
assert.equal(repeatedRejections, 1, 'no shorter retry is possible with only the current question')
checks.push('With auto off, both long conversations and a lone current question are sent only once on overflow')

settings.setContextMemoryEnabled(true)
const oversizedText = '这是要完整保留的本轮原文。'.repeat(1600)
const oversizedId = 'overestimated-current-turn'
const fixedMemory = '会话固定设定：住在有蓝色窗户的房子。'
const oversizedSummary = { id: oversizedId, title: oversizedId, createdAt: 1, updatedAt: 2 }
await db.saveSession({
  ...oversizedSummary, messages: limitHistory.slice(0, 2), contextMemory: { fixed: fixedMemory },
})
store.useChatStore.setState(state => ({ sessions: [...state.sessions, oversizedSummary] }))
await store.openHistoryMatch(oversizedId, null)
const oversizedRequests = []
globalThis.fetch = async (_url, init) => {
  const body = JSON.parse(init.body)
  oversizedRequests.push(body)
  return officialReply(body)
}
settings.setApiConnection({
  apiKey: 'fixture-only', apiBaseUrl: 'https://api.deepseek.com', apiProtocol: 'deepseek',
  model: 'deepseek-v4-pro', models: ['deepseek-v4-pro'],
})
settings.setGeneration({ contextTokens: 24_000 })
drafts.setDraftText(oversizedId, oversizedText)
assert.equal(store.sendMessage(oversizedId), true)
await waitIdle()
assert.equal(oversizedRequests.length, 1, 'large current message goes directly to the provider without summary')
assert.ok(oversizedRequests[0].system.includes(fixedMemory))
assert.deepEqual(oversizedRequests[0].messages.filter(({role}) => role !== 'latest_reminder'),
  [{ role: 'user', content: oversizedText }])
const oversizedSaved = (await db.loadSession(oversizedId)).messages
assert.equal(oversizedSaved.at(-1).status, 'done')
assert.equal(oversizedSaved.at(-2).content, oversizedText)
assert.deepEqual(oversizedSaved.slice(0, 2).map(({id}) => id), limitHistory.slice(0, 2).map(({id}) => id))
settings.setGeneration({})

store.newChat()
globalThis.fetch = async (_url, init) => {
  oversizedRequests.push(JSON.parse(init.body))
  return rejectLength()
}
drafts.setDraftText(null, oversizedText)
assert.equal(store.sendMessage(null), true)
const rejectedOversizedId = store.useChatStore.getState().activeId
await waitIdle()
assert.equal(oversizedRequests.length, 2, 'the provider rejected the minimum possible request; do not retry')
assert.equal(oversizedRequests[1].messages.at(-1).content, oversizedText)
const rejectedOversized = (await db.loadSession(rejectedOversizedId)).messages
assert.equal(rejectedOversized.at(-2).content, oversizedText)
assert.equal(rejectedOversized.at(-1).error.localMessage.key, 'replyContextLimit')
checks.push('A conservative estimate never blocks the current text or removes fixed memory; an irreducible request is sent once and preserves its full text even after provider rejection')

const continuationId = 'large-continuation-with-current-document'
const continuationSummary = { id: continuationId, title: continuationId, createdAt: 1, updatedAt: 4 }
const document = { id: 'current-document', serverId: null, name: 'test.txt', isImage: false, size: 4, mimeType: 'text/plain' }
settings.setGeneration({ contextTokens: 24_000 })
await db.saveSession({
  ...continuationSummary,
  contextMemory: { fixed: fixedMemory },
  messages: [
    ...limitHistory.slice(0, 2),
    { role: 'user', id: 'document-question', content: '接着说', files: [document], createdAt: 3 },
    { role: 'assistant', id: 'partial-prefix', status: 'done', prefix: true, stopReason: 'max_tokens',
      latestReminder: '本轮提醒', blocks: [{type:'text',text:oversizedText}], createdAt: 4 },
  ],
}, [{ id: document.id, blob: new Blob(['test'], { type: document.mimeType }) }])
store.useChatStore.setState(state => ({ sessions: [...state.sessions, continuationSummary] }))
await store.openHistoryMatch(continuationId, null)
let docUploads = 0
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/files')) {
    docUploads += 1
    assert.equal(await init.body.get('file').text(), 'test')
    return Response.json({ id: 'uploaded-document' })
  }
  const body = JSON.parse(init.body)
  oversizedRequests.push(body)
  return officialReply(body)
}
store.continueReply(continuationId, 'partial-prefix')
await waitIdle()
assert.equal(docUploads, 1)
assert.equal(oversizedRequests.length, 3)
assert.ok(oversizedRequests[2].system.includes(fixedMemory))
assert.deepEqual(oversizedRequests[2].messages.filter(message => message.role !== 'latest_reminder'), [
  { role: 'user', content: [
    { type: 'document', source: { type: 'file', file_id: 'uploaded-document' } },
    { type: 'text', text: '接着说' },
  ] },
  { role: 'assistant', content: [{type:'text',text:oversizedText}] },
])
const continued = (await db.loadSession(continuationId)).messages.at(-1)
assert.equal(continued.status, 'done')
assert.equal(continued.blocks.filter(block => block.type === 'text').map(block => block.text).join(''), oversizedText + '新回答')
checks.push('Continuing an oversized prefix uploads and preserves the current document and whole prefix; V4 Pro retains its official reminder and only optional old history is trimmed')
settings.setGeneration({})

const { describeReply } = await import(new URL('services/chat/describe.ts', sourceRoot))
const { canContinueReply, getContextRounds } = await import(new URL('services/chat/reply.ts', sourceRoot))
const { buildReplyView } = await import(new URL('services/chat/view.ts', sourceRoot))
settings.setContextMemoryEnabled(false)
const blankStart = { type: 'message_start', message: { id: 'blank-fixture', model: 'deepseek-v4-pro', usage: { input_tokens: 10 } } }
const blankStop = { type: 'message_stop' }
const blankDelta = (stop_reason = 'end_turn') => ({ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } })
const textFrame = text => ({ type: 'content_block_start', index: 0, content_block: { type: 'text', text } })
const thinkingFrame = { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '继续推理' } }
const sseReply = frames => new Response(frames.map(payload => `data: ${JSON.stringify(payload)}\n\n`).join(''),
  { headers: { 'Content-Type': 'text/event-stream' } })
for (const [content, delta, withStop] of [
  [[], blankDelta(), true],
  [[textFrame('')], blankDelta(), true],
  [[textFrame(' \n\t\u200b')], blankDelta(), true],
  [[thinkingFrame], blankDelta(), false],
]) {
  store.newChat()
  let attempts = 0
  globalThis.fetch = async () => {
    attempts++
    return attempts === 1
      ? sseReply([blankStart, ...content, delta, ...(withStop ? [blankStop] : [])])
      : sseReply([blankStart, textFrame('一次重新生成就看到了。'), blankDelta(), blankStop])
  }
  drafts.setDraftText(null, '往下翻剩下的回复')
  assert.equal(store.sendMessage(null), true)
  const id = store.useChatStore.getState().activeId
  await waitIdle()
  const failed = (await db.loadSession(id)).messages.at(-1)
  assert.equal(failed.status, 'error')
  assert.equal(failed.error.localMessage.key, 'replyEmpty')
  assert.equal(describeReply(failed).action, 'regenerate')
  assert.equal(buildReplyView(failed, false).answer, null)
  assert.equal(attempts, 1)
  assert.equal(describeReply({ ...failed, status: 'done', error: undefined }).action, 'regenerate')
  store.regenerateReply(id, failed.id)
  store.regenerateReply(id, failed.id)
  await waitIdle()
  const recovered = (await db.loadSession(id)).messages
  assert.equal(attempts, 2)
  assert.equal(recovered.filter(({ role }) => role === 'user').length, 1)
  assert.equal(recovered.at(-1).status, 'done')
  assert.equal(recovered.at(-1).blocks[0].text, '一次重新生成就看到了。')
  assert.deepEqual(getContextRounds(recovered.slice(0, 2)), [])
}
for (const [content, reason, notice, resumable] of [
  [[textFrame('不能显示的内容'), thinkingFrame], 'refusal', { presentation: 'response' }, false],
  [[thinkingFrame], 'max_tokens', { action: 'regenerate' }, true],
  [[textFrame('已经生成的部分正文')], 'max_tokens', null, true],
]) {
  store.newChat()
  globalThis.fetch = async () => sseReply([blankStart, ...content, blankDelta(reason), blankStop])
  drafts.setDraftText(null, '检查终止原因')
  assert.equal(store.sendMessage(null), true)
  const id = store.useChatStore.getState().activeId
  await waitIdle()
  const reply = (await db.loadSession(id)).messages.at(-1)
  assert.equal(reply.status, 'done')
  assert.equal(reply.stopReason, reason)
  assert.equal(canContinueReply(reply), resumable)
  const actual = describeReply(reply)
  if (notice === null) assert.equal(actual, null)
  else for (const [key, value] of Object.entries(notice)) assert.equal(actual[key], value)
  if (reason === 'refusal') assert.deepEqual(reply.blocks, [])
}
assert.equal(describeReply(stopped.messages.at(-1)).text, '已停止生成，尚未收到正文。')
checks.push('Usage-only, empty, whitespace/invisible and reasoning-only replies show an explicit recovery action; one user action issues one request, and refusal/limited replies retain their stop semantics')

assert.equal(getTokenRate({ output_tokens: 30 }, 1500), 20)
assert.equal(getTokenRate({ output_tokens: 30 }, 0), undefined)
assert.equal(getTokenRate({ output_tokens: 0 }, 1500), undefined)
assert.equal(getTokenRate({ total_tokens: 30 }, 1500), undefined)
const actualUsage = getReplyMetrics({ usage: { total_tokens: 42 } })
assert.equal(actualUsage.context.occupied, 42)
assert.equal(actualUsage.context.input, undefined)
assert.equal(actualUsage.context.reported, true)
assert.equal(getReplyMetrics({ status: 'done', usage: { input_tokens: 80, cache_read_input_tokens: 20, output_tokens: 0 } }).cacheHitPercentage, 0.2)
assert.equal(getReplyMetrics({ status: 'done', usage: { input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 0 } }).cacheHitPercentage, 0)
assert.equal(getReplyMetrics({ usage: { input_tokens: 100 } }), undefined,
  'Incomplete usage without a saved request snapshot stays unknown')
store.newChat()
let metricRequest
let sendText
const streamMetricResponse = () => {
  const start = { ...blankStart, message: { ...blankStart.message, usage: { input_tokens: 15, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 } } }
  const delta = { ...blankDelta(), usage: { output_tokens: 12 } }
  return new Response(new ReadableStream({
    start(controller) {
      const send = (...frames) => controller.enqueue(encoder.encode(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')))
      sendText = () => {
        send({ ...textFrame('实际正文'), index: 1 }, delta, blankStop)
        controller.close()
      }
      send(start, thinkingFrame)
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
}
globalThis.fetch = async (_url, init) => {
  metricRequest = JSON.parse(init.body)
  return streamMetricResponse()
}
const sawReasoning = new Promise((resolve) => {
  const unsubscribe = store.useChatStore.subscribe((state) => {
    const reply = state.sessionCache[state.activeId]?.messages.at(-1)
    if (reply?.blocks?.some(block => block.type === 'thinking')) {
      unsubscribe()
      resolve()
    }
  })
})
drafts.setDraftText(null, '记录流式速度')
assert.equal(store.sendMessage(null), true)
const metricId = store.useChatStore.getState().activeId
await sawReasoning
assert.equal(getReplyMetrics(store.useChatStore.getState().sessionCache[metricId].messages.at(-1)).tokensPerSecond, undefined)
await new Promise(resolve => setTimeout(resolve, 160))
sendText()
await waitIdle()
const metricReply = (await db.loadSession(metricId)).messages.at(-1)
const metrics = getReplyMetrics(metricReply)
assert.ok(metrics.tokensPerSecond > 0 && metrics.tokensPerSecond <= 100)
assert.deepEqual(metrics.context, {
  ...estimateRequestParts(metricRequest), input: 20, output: 12, occupied: 32, reported: true,
})
const estimateOnly = getReplyMetrics({ ...metricReply, usage: undefined })
assert.equal(estimateOnly.context.occupied, estimateRequestTokens(metricRequest))
assert.equal(estimateOnly.context.reported, false)
checks.push('Stream rate waits for measured provider output and separated content frames; stored request metrics count cache once and describe the actual payload after a history-limit retry')

settings.setApiConnection(changedB)
settings.setThinking(false)
store.newChat()
globalThis.fetch = async () => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'disabled-thinking', choices: [{ delta: { reasoning_content: '不应展示或保存的思考' }, finish_reason: null }] })}\n\n`))
    controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: 'disabled-thinking', choices: [{ delta: { content: '正常回答' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
    controller.close()
  },
}), { headers: { 'Content-Type': 'text/event-stream' } })
drafts.setDraftText(null, '关闭深度思考')
assert.equal(store.sendMessage(null), true)
const disabledThinkingId = store.useChatStore.getState().activeId
await waitIdle()
const disabledThinkingReply = (await db.loadSession(disabledThinkingId)).messages.at(-1)
assert.equal(disabledThinkingReply.thinking, false)
assert.equal(disabledThinkingReply.blocks.some(block => block.type === 'thinking'), false)
assert.equal(disabledThinkingReply.blocks.filter(block => block.type === 'text').map(block => block.text).join(''), '正常回答')
checks.push('A model-provided reasoning stream is discarded from the reply when the request has deep thinking disabled')

// Official chat-demo protocol fixture: built-in DeepSeek tools cannot mix with other tools.
const readLink = { type: 'deepseek_read_url', name: 'deepseek_read_url' }
const webSearch = { type: 'deepseek_web_search', name: 'deepseek_web_search' }
const searchRequests = []
for (const model of ['deepseek-v4-pro', 'deepseek-flash']) {
  for (const search of [false, true]) {
    for (const thinking of [false, true]) {
      settings.setApiConnection({ apiKey: 'official-search-fixture', apiBaseUrl: 'https://api.deepseek.com', apiProtocol: 'deepseek', model, models: [model] })
      settings.setSearch(search)
      settings.setThinking(thinking)
      store.newChat()
      globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body)
        searchRequests.push(body)
        assert.equal(url, 'https://api.deepseek.com/anthropic/v1/messages')
        if (body.tools.some(tool => !['deepseek_read_url', 'deepseek_web_search'].includes(tool.type))) {
          return Response.json({ error: { message: 'tools: other tools cannot be used together with `deepseek_web_search`, `deepseek_read_url`, `safety_check` or `title` yet' } }, { status: 400 })
        }
        assert.deepEqual(body.tools, search ? [readLink, webSearch] : [readLink])
        assert.deepEqual(body.safety_check, { level: 'high' })
        assert.deepEqual(body.thinking, { type: thinking ? 'enabled' : 'disabled' })
        assert.equal(body.model, model)
        const frames = [
          { type: 'message_start', message: { id: 'official-search-fixture', model } },
          { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'read-link', name: 'deepseek_read_url', kind: 'read_link', input: { action: 'read_link', url: 'https://example.test/source' } } },
          { type: 'content_block_start', index: 1, content_block: { type: 'web_fetch_tool_result', tool_use_id: 'read-link', kind: 'read_link', signature: 'fixture-page-signature', content: { type: 'web_fetch_result', url: 'https://example.test/source', content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '' }, title: '网页来源' }, published_at: null } } },
          ...(search ? [
            { type: 'content_block_start', index: 2, content_block: { type: 'server_tool_use', id: 'search', name: 'deepseek_web_search', kind: 'search', input: { action: 'search', queries: ['最新消息'] } } },
            { type: 'content_block_start', index: 3, content_block: { type: 'web_search_tool_result', tool_use_id: 'search', kind: 'search', content: [{ type: 'web_search_result', title: '搜索来源', url: 'https://example.test/search', snippet: '资料摘要', encrypted_content: 'fixture', site_icon: null, site_name: null, page_age: null }] } },
          ] : []),
          { type: 'content_block_start', index: 4, content_block: { type: 'text', text: '联网结果已展示。', citations: [{ type: 'web_search_result_location', url: 'https://example.test/source', title: '网页来源', cited_text: '联网结果', encrypted_index: '' }] } },
          { type: 'content_block_stop', index: 4 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null, title: '联网测试' } },
          { type: 'message_stop' },
        ]
        return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      const before = searchRequests.length
      drafts.setDraftText(null, '请读取 https://example.test/source 并查询最新消息')
      assert.equal(store.sendMessage(null), true)
      const id = store.useChatStore.getState().activeId
      await waitIdle()
      const session = await db.loadSession(id)
      const reply = session.messages.at(-1)
      assert.equal(searchRequests.length, before + 1, 'A normal search does not require a protocol repair retry')
      assert.equal(reply.status, 'done')
      assert.equal(reply.blocks.some(block => block.name === 'deepseek_web_search'), search)
      assert.equal(reply.blocks.find(block => block.type === 'web_fetch_tool_result').signature, 'fixture-page-signature')
      assert.equal(reply.blocks.find(block => block.type === 'text').citations[0].url, 'https://example.test/source')
      assert.equal(session.title, '联网测试')
      assert.deepEqual(searchRequests.at(-1).title, { enabled: true })
      if (model === 'deepseek-v4-pro' && search && thinking) {
        drafts.setDraftText(id, '继续刚才的网页内容')
        assert.equal(store.sendMessage(id), true)
        await waitIdle()
        const history = searchRequests.at(-1).messages.filter(message => message.role === 'assistant').flatMap(message => message.content)
        assert.ok(history.some(block => block.type === 'web_fetch_tool_result' && block.signature === 'fixture-page-signature'))
        assert.ok(history.some(block => block.type === 'server_tool_use' && block.name === 'deepseek_read_url'))
        assert.equal((await db.loadSession(id)).messages.at(-1).status, 'done')
      }
    }
  }
}
checks.push('Official Pro/Flash search on/off and thinking on/off use only DeepSeek tools; titles, citations, signed link history and follow-up replies survive the actual store/client/SSE/persistence path without protocol retries')

const evidence = { passed: true, runtime: process.version, checks,
  requests: requests.map(({ url, body }) => ({ url, model: body.model, messages: body.messages.length })),
  scope: 'Actual chat store, drafts, API clients, SSE, reply reducer and IndexedDB code using an isolated IndexedDB emulator and deterministic responses. No real keys, network or user records.' }
await writeFile(new URL('./deepstay-api-store-evidence.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify(evidence, null, 2))
hooks.deregister()
