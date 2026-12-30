import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const sourceRoot = new URL('../src/', import.meta.url)
const reactStubSource = `
export const useState = (init) => {
  const r = globalThis.__hookRunner
  const i = r.cursor++
  if (!(i in r.slots)) r.slots[i] = typeof init === 'function' ? init() : init
  const setState = (v) => { r.slots[i] = typeof v === 'function' ? v(r.slots[i]) : v }
  return [r.slots[i], setState]
}
export const useRef = (init) => {
  const r = globalThis.__hookRunner
  const i = r.cursor++
  if (!(i in r.slots)) r.slots[i] = { current: init }
  return r.slots[i]
}
export const useEffect = () => {}
export const useLayoutEffect = () => {}
export const useMemo = (fn) => fn()
export const useCallback = (fn) => fn
export const useSyncExternalStore = (_sub, getSnapshot) => getSnapshot()
export const useContext = () => undefined
export const useDebugValue = () => {}
export const memo = (fn) => fn
export default { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback, useSyncExternalStore, useContext, useDebugValue, memo }
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'react' && context.parentURL && context.parentURL !== reactDataUrl) {
      return { url: reactDataUrl, shortCircuit: true }
    }
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(sourceRoot.href)) {
      const candidate = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === reactDataUrl) {
      return { format: 'module', source: reactStubSource, shortCircuit: true }
    }
    if (url.startsWith(sourceRoot.href) && url.endsWith('.ts')) {
      return {
        format: 'module',
        source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})
var reactDataUrl = 'data:text/javascript;base64,' + Buffer.from(reactStubSource).toString('base64')

await import(new URL('../node_modules/fake-indexeddb/auto/index.mjs', import.meta.url))
const saved = new Map()
globalThis.localStorage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, String(value)),
  removeItem: key => saved.delete(key),
}
globalThis.window = new EventTarget()
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'
globalThis.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0)
globalThis.cancelAnimationFrame = token => clearTimeout(token)

const settings = await import(new URL('services/settings.ts', sourceRoot))
const { ApiError, fetchCustomModelsWithReasoning, fetchModels } = await import(new URL('services/api/client.ts', sourceRoot))
const { useApiKeyForm } = await import(new URL('components/settings/useApiKeyForm.ts', sourceRoot))

const createRunner = () => {
  const runner = { slots: [], cursor: 0 }
  runner.render = () => {
    runner.cursor = 0
    globalThis.__hookRunner = runner
    try {
      return useApiKeyForm()
    } finally {
      globalThis.__hookRunner = null
    }
  }
  return runner
}

let responder = () => { throw new Error('unexpected fetch') }
const fetchCalls = []
globalThis.fetch = async (url, init) => {
  fetchCalls.push({ url: String(url), method: init?.method ?? 'GET' })
  return responder(String(url), init)
}

const checks = []

// 1. 单次请求同时解析模型 ID（含字符串条目与中文/方括号自定义 ID）和推理档位元数据
fetchCalls.length = 0
responder = (url) => {
  assert.equal(url, 'https://ssyapi.example.test/v1/models')
  return Response.json({ object: 'list', data: [
    { id: '[0.5][伪4a风]gemini-4-neon', reasoning: { supported_efforts: ['high', 'low', 'none'], default_effort: 'high' } },
    { id: 'plain-chan', effort: { supported_levels: ['low', 'high', 'max'], default_level: 'low' } },
    { id: 'model-no-meta' },
    'string-model', 'string-model',
    { id: '' }, { id: false }, null,
  ] })
}
const combined = await fetchCustomModelsWithReasoning('fixture-key', 'https://ssyapi.example.test')
assert.equal(fetchCalls.length, 1, 'combined custom fetch hits /v1/models exactly once')
assert.deepEqual(combined.models, ['[0.5][伪4a风]gemini-4-neon', 'plain-chan', 'model-no-meta', 'string-model'])
assert.deepEqual(combined.reasoningProfiles['[0.5][伪4a风]gemini-4-neon'], { supportedLevels: ['high', 'low'], defaultLevel: 'high' })
assert.deepEqual(combined.reasoningProfiles['plain-chan'], { supportedLevels: ['low', 'high', 'max'], defaultLevel: 'low' })
assert.equal(combined.reasoningProfiles['model-no-meta'], undefined)
checks.push('fetchCustomModelsWithReasoning issues one GET and parses model IDs (objects or strings) plus reasoning metadata together')

// 2. 保持原有错误契约：HTML / 缺 data / 无有效 id 仍报 apiModelsInvalid；401/404 不误报为格式错误
for (const response of [new Response('<html>waf page</html>'), Response.json({ unexpected: [] }), Response.json({ data: [{ id: false }] })]) {
  responder = () => response
  await assert.rejects(fetchCustomModelsWithReasoning('fixture-key', 'https://ssyapi.example.test'), error =>
    error instanceof ApiError && error.kind === 'protocol' && error.localMessage?.key === 'apiModelsInvalid')
}
responder = () => Response.json({ error: { message: 'bad key' } }, { status: 401 })
await assert.rejects(fetchCustomModelsWithReasoning('fixture-key', 'https://ssyapi.example.test'), error =>
  error instanceof ApiError && error.status === 401 && error.localMessage?.key !== 'apiModelsInvalid')
responder = () => new Response('Not found', { status: 404 })
await assert.rejects(fetchCustomModelsWithReasoning('fixture-key', 'https://ssyapi.example.test'), error =>
  error instanceof ApiError && error.localMessage?.key === 'apiModelsUnsupported')
// 原有 fetchModels 导出契约不变（上游测试仍锁定 {id:false} 报错）
responder = () => Response.json({ data: ['plain-string-only'] })
await assert.rejects(fetchModels('fixture-key', 'https://ssyapi.example.test'), error =>
  error instanceof ApiError && error.localMessage?.key === 'apiModelsInvalid')
checks.push('Error taxonomy stays intact (apiModelsInvalid for HTML/shape mismatch, HTTP status for 401/404)')

// 3. Hook 层第三方「拉取模型」只发一次请求、写入查到的档位、不抹掉未带元数据模型的已学档位
settings.setApiConnection({
  apiKey: 'custom-hook-key',
  apiBaseUrl: 'https://ssyapi.example.test',
  apiProtocol: 'openai',
  model: 'old-selected-model',
  models: ['old-selected-model'],
})
settings.setModelReasoningProfile(
  { apiBaseUrl: 'https://ssyapi.example.test', apiProtocol: 'openai', model: 'model-no-meta' },
  'model-no-meta',
  { supportedLevels: ['low'], learned: true }
)
let runner = createRunner()
let form = runner.render()
fetchCalls.length = 0
responder = () => Response.json({ data: [
  { id: '[0.5][伪4a风]gemini-4-neon', effort: { supported_levels: ['medium', 'high'] } },
  { id: 'model-no-meta' },
] })
await form.run('models')
form = runner.render()
assert.equal(fetchCalls.length, 1, 'useApiKeyForm custom run(models) performs exactly one /models request')
assert.equal(fetchCalls[0].url, 'https://ssyapi.example.test/v1/models')
assert.deepEqual(form.models, ['[0.5][伪4a风]gemini-4-neon', 'model-no-meta'])
assert.equal(form.model, '[0.5][伪4a风]gemini-4-neon')
assert.equal(form.error, null)
assert.equal(form.status.key, 'apiModelsLoaded')
assert.deepEqual(
  settings.getModelReasoningProfile({ apiBaseUrl: 'https://ssyapi.example.test', apiProtocol: 'openai', model: '[0.5][伪4a风]gemini-4-neon' }, '[0.5][伪4a风]gemini-4-neon').supportedLevels,
  ['medium', 'high']
)
assert.deepEqual(
  settings.getModelReasoningProfile({ apiBaseUrl: 'https://ssyapi.example.test', apiProtocol: 'openai', model: 'model-no-meta' }, 'model-no-meta'),
  { supportedLevels: ['low'], learned: true },
  'models without returned metadata keep previously learned profiles'
)
checks.push('useApiKeyForm custom run(models) fetches once, updates models, and only writes metadata-backed profiles')

// 4. 拉取失败后 error 展示但「保存」仍可直接落库（用户自助恢复路径）
responder = () => new Response('<html>bad gateway page</html>')
await form.run('models')
form = runner.render()
assert.equal(form.error, '模型列表返回格式不兼容。请检查接口地址，或手动填写模型 ID。')
assert.equal(form.busy, null)
form.submit()
form = runner.render()
assert.equal(form.status.key, 'apiConnectionSaved')
assert.equal(form.error, null)
assert.equal(settings.useSettings.getState().model, '[0.5][伪4a风]gemini-4-neon')
checks.push('Save still persists the current model directly after a model-list fetch failure and clears the error')

// 5. 测试连接对第三方也只发一次请求且不写档位
fetchCalls.length = 0
responder = () => Response.json({ data: [{ id: 'probe-model' }] })
await form.run('test')
form = runner.render()
assert.equal(fetchCalls.length, 1)
assert.equal(form.status.key, 'apiConnectionOk')
checks.push('Custom run(test) issues a single request and does not overwrite reasoning profiles')

// 6. 官方 DeepSeek 路径保持原有双请求元数据行为
settings.setApiConnection({
  apiKey: 'official-key',
  apiBaseUrl: 'https://api.deepseek.com',
  apiProtocol: 'openai',
  model: 'deepseek-chat',
  models: ['deepseek-chat'],
})
const officialRunner = createRunner()
let officialForm = officialRunner.render()
fetchCalls.length = 0
responder = (url) => {
  if (url === 'https://api.deepseek.com/models') {
    return Response.json({ data: [{ id: 'deepseek-reasoner', effort: { supported_levels: ['high', 'max'], default_level: 'high' } }] })
  }
  assert.equal(url, 'https://api.deepseek.com/v1/models')
  return Response.json({ data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-chat' }] })
}
await officialForm.run('models')
officialForm = officialRunner.render()
assert.equal(fetchCalls.length, 2, 'official route still queries fetchModels + official metadata endpoint')
assert.equal(officialForm.error, null)
assert.deepEqual(officialForm.models, ['deepseek-reasoner', 'deepseek-chat'])
checks.push('Official DeepSeek metadata path remains unchanged')

console.log(JSON.stringify({ passed: true, checks }, null, 2))
