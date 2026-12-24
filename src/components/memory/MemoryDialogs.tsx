import { useCallback } from 'react'
import { CompactionPreviewDialog } from './CompactionPreviewDialog.js'
import { SessionMemoryDialog } from './SessionMemoryDialog.js'
import { useMemoryDialogs } from './memoryDialogsState.js'

/** 全局挂载的「本会话记忆」与「压缩预览」弹窗，入口在会话菜单与手动压缩。 */
export const MemoryDialogs = () => {
  const memorySessionId = useMemoryDialogs((state) => state.memorySessionId)
  const previewSessionId = useMemoryDialogs((state) => state.previewSessionId)
  const closeMemory = useCallback(() => useMemoryDialogs.getState().closeMemory(), [])
  const closePreview = useCallback(() => useMemoryDialogs.getState().closePreview(), [])
  return (
    <>
      {memorySessionId ? <SessionMemoryDialog sessionId={memorySessionId} onClose={closeMemory} /> : null}
      {previewSessionId ? <CompactionPreviewDialog sessionId={previewSessionId} onClose={closePreview} /> : null}
    </>
  )
}
