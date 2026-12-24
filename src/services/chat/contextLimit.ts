import type { CreateMessageRequest } from '../api/types.js'
import { CONTEXT_INPUT_BUDGET, estimateRequestTokens } from './contextMemory.js'

type LengthError = { inputTokens?: number; maxInputTokens?: number }

/**
 * The model window also holds the completion. Reserve max_tokens (or a conservative
 * default when the provider picks its own default) plus tokenizer headroom so a
 * borderline request does not exceed the window once output is accounted for.
 */
export const getWindowInputBudget = (contextWindow: number, maxTokens?: number): number => {
  const fallbackReserve = contextWindow >= 524_288 ? 65_536 : Math.min(32_768, Math.floor(contextWindow * 0.2))
  const outputReserve = Math.min(maxTokens ?? fallbackReserve, Math.floor(contextWindow * 0.5))
  const headroom = Math.max(512, Math.min(65_536, Math.floor(contextWindow * 0.01)))
  return Math.max(1, contextWindow - outputReserve - headroom)
}

export const getRetryInputBudget = (estimate: number, error: LengthError, cap = CONTEXT_INPUT_BUDGET): number => {
  const { inputTokens, maxInputTokens } = error
  const ratio = inputTokens && maxInputTokens ? Math.min(1, maxInputTokens / inputTokens) : 0.75
  // The estimator and provider tokenizer can disagree, especially for attachments.
  return Math.floor(Math.min(cap, maxInputTokens ?? Infinity, estimate * ratio) * 0.85)
}

/** Remove oldest complete turns from the outbound copy; retain the current question, prefix and system. */
export const fitRequestHistory = (
  body: CreateMessageRequest,
  budget: number,
  requiredSystem = body.system
): CreateMessageRequest => {
  if (estimateRequestTokens(body) <= budget) {
    return body
  }
  const fitted = trimHistory(body, budget)
  if (estimateRequestTokens(fitted) <= budget) {
    return fitted
  }
  let reduced = fitted
  if (body.system !== requiredSystem && estimateRequestTokens(fitted) > budget) {
    reduced = trimHistory({ ...fitted, system: requiredSystem }, budget)
  }
  if (estimateRequestTokens(reduced) <= budget) {
    return reduced
  }
  if (reduced.messages.some((message) => message.role === 'search_context')) {
    reduced = { ...reduced, messages: reduced.messages.filter((message) => message.role !== 'search_context') }
  }
  if (estimateRequestTokens(reduced) <= budget) {
    return reduced
  }
  return withoutCurrentRequestContext(reduced)
}

const withoutCurrentRequestContext = (body: CreateMessageRequest): CreateMessageRequest => {
  const messages = body.messages.slice()
  const questionIndex = messages.length - (messages[messages.length - 1]?.role === 'assistant' ? 2 : 1)
  let index = questionIndex - 1
  while (index >= 0 && isContextMessage(messages[index])) {
    if (messages[index].role === 'request_context') {
      messages.splice(index, 1)
    }
    index -= 1
  }
  return messages.length === body.messages.length ? body : { ...body, messages }
}

const trimHistory = (body: CreateMessageRequest, budget: number): CreateMessageRequest => {
  const { messages } = body
  const estimateBase = estimateRequestTokens({ ...body, messages: [] })
  const weights = messages.map((message) =>
    estimateRequestTokens({ ...body, messages: [message], system: '', tools: [] }) -
    estimateRequestTokens({ messages: [], system: '', tools: [] })
  )
  let estimate = weights.reduce((sum, weight) => sum + weight, estimateBase)
  let questionIndex = messages.length - (messages[messages.length - 1]?.role === 'assistant' ? 2 : 1)
  while (questionIndex > 0 && isContextMessage(messages[questionIndex - 1])) {
    questionIndex -= 1
  }
  let start = 0
  let reminderIndex = -1
  const carry = () => reminderIndex >= 0 && messages[start]?.role !== 'latest_reminder'
  while (start < questionIndex && estimate + (carry() ? weights[reminderIndex] : 0) > budget) {
    const hasReminder = messages[start]?.role === 'latest_reminder'
    let userIndex = start + (hasReminder ? 1 : 0)
    while (isContextMessage(messages[userIndex])) {
      userIndex += 1
    }
    if (
      userIndex + 1 >= questionIndex ||
      messages[userIndex]?.role !== 'user' ||
      messages[userIndex + 1]?.role !== 'assistant'
    ) {
      break
    }
    if (hasReminder) {
      reminderIndex = start
      estimate -= weights[start]
    }
    for (let index = start + (hasReminder ? 1 : 0); index < userIndex; index += 1) {
      estimate -= weights[index]
    }
    estimate -= weights[userIndex] + weights[userIndex + 1]
    start = userIndex + 2
  }
  if (!start) {
    return body
  }
  const remaining = messages.slice(start)
  if (carry()) {
    remaining.unshift(messages[reminderIndex])
  }
  return { ...body, messages: remaining }
}

const isContextMessage = (message: CreateMessageRequest['messages'][number] | undefined) =>
  message?.role === 'request_context' || message?.role === 'search_context'
