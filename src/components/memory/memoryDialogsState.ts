import { create } from 'zustand'

type MemoryDialogsState = {
  memorySessionId: string | null
  previewSessionId: string | null
  openMemory: (sessionId: string) => void
  closeMemory: () => void
  openPreview: (sessionId: string) => void
  closePreview: () => void
}

export const useMemoryDialogs = create<MemoryDialogsState>((set) => ({
  memorySessionId: null,
  previewSessionId: null,
  openMemory: (sessionId) => set({ memorySessionId: sessionId }),
  closeMemory: () => set({ memorySessionId: null }),
  openPreview: (sessionId) => set({ previewSessionId: sessionId }),
  closePreview: () => set({ previewSessionId: null }),
}))
