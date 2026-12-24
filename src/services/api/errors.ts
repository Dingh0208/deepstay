import { ApiError } from './client.js'

/**
 * 接口失败的统一分类。各调用方按自己的场景给同一种情况配不同文案，
 * 例如余额不足在回答、上传、朗读里措辞不同，所以这里只归类，不生成文案。
 */
export type ApiErrorCondition =
  | 'unauthorized'
  | 'insufficientBalance'
  | 'tooLarge'
  | 'rateLimited'
  | 'serverBusy'
  | 'network'
  | 'other'

/** 按 HTTP 状态码归类；没有状态码（请求没到达服务端）时按网络问题处理 */
export const classifyStatus = (status: number | undefined): ApiErrorCondition => {
  if (status === 401) {
    return 'unauthorized'
  }
  if (status === 402) {
    return 'insufficientBalance'
  }
  if (status === 413) {
    return 'tooLarge'
  }
  if (status === 429) {
    return 'rateLimited'
  }
  if ((status ?? 0) >= 500) {
    return 'serverBusy'
  }
  return 'other'
}

export const classifyApiError = (error: unknown): ApiErrorCondition => {
  if (!(error instanceof ApiError)) {
    return 'other'
  }
  if (error.status === undefined) {
    return error.kind === 'network' ? 'network' : 'other'
  }
  return classifyStatus(error.status)
}

/** 重试可能成功的情况：网络、限流、服务端繁忙；参数或鉴权类错误重试无用 */
export const isRetryableApiError = (error: unknown): boolean => {
  const condition = classifyApiError(error)
  return (
    !(error instanceof ApiError) ||
    condition === 'network' ||
    condition === 'rateLimited' ||
    condition === 'serverBusy'
  )
}

/** 只有明确的 token 超限才适合缩短上下文后重试。 */
export const getContextLengthError = (
  error: unknown
): { maxInputTokens?: number; inputTokens?: number } | null => {
  if (!(error instanceof ApiError)) {
    return null
  }
  const { status, kind, providerCode } = error
  if (
    kind !== 'stream' &&
    !(kind === 'http' && (status === 400 || status === 413 || status === 422)) &&
    !(kind === 'protocol' && status === 200)
  ) {
    return null
  }
  const message = error.message.trim()
  const explicitLimit =
    /^user input too long,\s*([\d,]+) tokens? exceeds? max ([\d,]+) tokens?\b/i.exec(message) ??
    /^prompt is too long:\s*([\d,]+) tokens?\s*>\s*([\d,]+) maximum\b/i.exec(message)
  if (explicitLimit) {
    const inputTokens = Number(explicitLimit[1].replace(/,/g, ''))
    const maxInputTokens = Number(explicitLimit[2].replace(/,/g, ''))
    return Number.isSafeInteger(inputTokens) &&
      Number.isSafeInteger(maxInputTokens) &&
      maxInputTokens > 0 &&
      inputTokens > maxInputTokens
      ? { inputTokens, maxInputTokens }
      : {}
  }
  // "This model's maximum context length is M tokens. However, you requested R tokens
  // (I in the messages, O in the completion)." 给出了输入与输出拆分：窗口减去 completion
  // 才是消息真正可用的输入上限，优先于按比例盲猜。
  const windowBreakdown =
    /^this model's maximum context length is ([\d,]+) tokens?[.\s]+however,\s*you requested [\d,]+ tokens?\s*\(([\d,]+) in the messages,\s*([\d,]+) in the completion\)/i.exec(
      message
    )
  if (windowBreakdown) {
    const maxContext = Number(windowBreakdown[1].replace(/,/g, ''))
    const messageTokens = Number(windowBreakdown[2].replace(/,/g, ''))
    const completionTokens = Number(windowBreakdown[3].replace(/,/g, ''))
    const maxInputTokens = maxContext - completionTokens
    if (
      Number.isSafeInteger(maxContext) &&
      Number.isSafeInteger(messageTokens) &&
      Number.isSafeInteger(completionTokens) &&
      messageTokens > 0 &&
      maxInputTokens > 0
    ) {
      return { inputTokens: messageTokens, maxInputTokens }
    }
  }
  // OpenAI 报出的上下文窗口也包含输出预算，不能直接作为输入上限。
  return providerCode === 'context_length_exceeded' ||
    /^(?:maximum )?context[ _]length[ _]exceeded\b/i.test(message) ||
    /^this model's maximum context length is [\d,]+ tokens?[.\s]+however,\s*you requested\b/i.test(message) ||
    /\b(?:prompt|input)\b.{0,100}\b(?:too long|too large|exceed\w*|limit|maximum|max(?:imum)?\b)/i.test(message) ||
    /\b(?:context|tokens?|token count)\b.{0,100}\b(?:too long|too large|exceed\w*|over|limit|maximum|max)\b/i.test(message)
    ? {}
    : null
}

/** 服务端判定附件失效的情况：本地有原件时重新上传即可自愈 */
export type FileErrorCode = 'fileIdMissing' | 'fileDataMissing' | 'invalidFileId'

/** 400 只带 message 文本，按文案前缀区分；顺序无关，互不重叠 */
const FILE_ERROR_PATTERNS: ReadonlyArray<readonly [FileErrorCode, RegExp]> = [
  ['fileIdMissing', /file_ids do not exist or are not created under your account/i],
  ['fileDataMissing', /file data not found for file_id/i],
  ['invalidFileId', /\.source\.file_id: invalid file_id/i],
]

/**
 * 只识别「附件 file_id 失效」这一类 400：服务端查不到文件、文件数据丢失、file_id 格式非法。
 * 其余错误（限流、余额、purpose 不合规等）不在这里处理，保持原有失败提示。
 */
export const getFileErrorCode = (error: unknown): FileErrorCode | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  return FILE_ERROR_PATTERNS.find(([, pattern]) => pattern.test(error.message))?.[0] ?? null
}

/** 从报错文案里取出服务端 file_id，用于只重置真正失效的附件 */
export const extractFileIds = (message: string): string[] => [
  ...new Set(message.match(/file-api-[\w-]+/g) ?? []),
]

/** 图片内容不受支持与 file_id 失效不同，重新上传原件不会修复内容。 */
export const getUnsupportedImageError = (
  error: unknown
): { location?: { messageIndex: number; blockIndex: number } } | null => {
  if (
    !(error instanceof ApiError) ||
    (error.kind !== 'stream' &&
      !(error.kind === 'http' && (error.status === 400 || error.status === 422)) &&
      !(error.kind === 'protocol' && error.status === 200))
  ) {
    return null
  }
  const match = /^(?:messages(?:\.(\d+)|\[(\d+)\])\.content(?:\.(\d+)|\[(\d+)\]):\s*)?(?:You have uploaded an )?(?:unsupported|invalid) image(?:[.:]\s|\.?$)/i.exec(
    error.message.trim()
  )
  if (!match) {
    return null
  }
  const messageIndex = match[1] ?? match[2]
  return messageIndex === undefined
    ? {}
    : { location: { messageIndex: Number(messageIndex), blockIndex: Number(match[3] ?? match[4]) } }
}

/** An old uploaded image may predate the outbound pixel limit; re-upload a resized local copy. */
export const getImageSizeError = (
  error: unknown
): { messageIndex: number; blockIndex: number } | null => {
  if (
    !(error instanceof ApiError) ||
    (error.kind !== 'stream' &&
      !(error.kind === 'http' && (error.status === 400 || error.status === 422)) &&
      !(error.kind === 'protocol' && error.status === 200))
  ) {
    return null
  }
  const match = /^messages(?:\.(\d+)|\[(\d+)\])\.content(?:\.(\d+)|\[(\d+)\]):\s*The image is too large to process\b/i.exec(error.message.trim())
  return match ? { messageIndex: Number(match[1] ?? match[2]), blockIndex: Number(match[3] ?? match[4]) } : null
}

/** Aggregate image limits apply to the entire request, including historical images. */
export const isTotalImageSizeError = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.kind === 'stream' || (error.kind === 'http' && [400, 413, 422].includes(error.status ?? 0)) ||
    (error.kind === 'protocol' && error.status === 200)) &&
  /(?:total|combined) image size exceeds (?:the )?limit/i.test(error.message)

/** 上传失败里能识别出具体原因的情况；其余统一按「上传失败」处理 */
export type UploadErrorCode = 'fileCountLimit' | 'storageLimit' | 'parseFailed'

export type UploadErrorInfo = { code: UploadErrorCode; limit?: string }

/** 服务端无法解析文件内容：图片损坏或尺寸过大、格式不受支持、加密、文档解析失败 */
const PARSE_FAILED_PATTERNS = [
  /You have uploaded an (unsupported|invalid) (file|image)/i,
  /The image is too large to process/i,
  /password-protected/i,
  /Failed to recognize the file/i,
]

/**
 * 识别 Files API 上传的 400。配额类文案带上限数值，单个 Key 与账号合计（across all sub keys）共用同一提示。
 */
export const getUploadErrorInfo = (error: unknown): UploadErrorInfo | null => {
  if (!(error instanceof ApiError) || error.status !== 400) {
    return null
  }
  const { message } = error
  const count = /User file count limit exceeded.*?limit (\d+)/i.exec(message)
  if (count) {
    return { code: 'fileCountLimit', limit: count[1] }
  }
  const storage = /User storage quota exceeded.*?limit ([\d.]+) GB/i.exec(message)
  if (storage) {
    return { code: 'storageLimit', limit: storage[1] }
  }
  if (PARSE_FAILED_PATTERNS.some((pattern) => pattern.test(message))) {
    return { code: 'parseFailed' }
  }
  return null
}
