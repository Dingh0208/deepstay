import type { Message, Session } from './types.js'

export type MemorySource = {
  messageId: string
  fingerprint: string
  start: number
  end: number
}

export type MemoryRecord = {
  id: string
  sessionId: string
  kind: 'setting' | 'preference' | 'boundary' | 'event' | 'promise' | 'correction'
  actor: 'user' | 'assistant'
  realm: 'self_report' | 'roleplay' | 'hypothetical' | 'unspecified'
  key: string
  text: string
  sources: MemorySource[]
  supersedes: string[]
  eventTime?: string
  eventTimeText?: string
  extractedAt: number
  extractorVersion: number
  /** AI 或用户置顶的长期固定记忆：进入每轮优先保留区，不占普通核心记忆预算。 */
  pinned?: boolean
  /** 开启固定审批后，AI 建议固定的条目先处于待确认状态，批准前按普通记忆参与。 */
  pinPending?: boolean
}

export type MemorySegment = {
  id: string
  sessionId: string
  sources: MemorySource[]
  summary: string
  provider: string
  model: string
  createdAt: number
  extractorVersion: number
  /** The protected tail and last complete turn when this branch was compacted. */
  checkpoint?: { retainedFromId: string | null; lastReplyId: string; complete: boolean }
}

export type MemoryState = {
  sessionId: string
  sourceRevision: number
  memoryRevision: number
  hasCheckpoint?: boolean
}

export type MemorySnapshot = {
  state: MemoryState
  session: Session
  records: MemoryRecord[]
  segments: MemorySegment[]
}

export type ContextMemoryRetention = 'economy' | 'balanced' | 'fidelity'

export type MemoryUpdate = { records: MemoryRecord[]; segments: MemorySegment[] }
export type MemoryMessage = { message: Message; fingerprint: string }
export type MemorySlice = MemoryMessage & { start: number; end: number }
