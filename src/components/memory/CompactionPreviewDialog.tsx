import { useEffect, useState } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'
import {
  applyCompactionPreview,
  discardCompactionPreview,
  getCompactionPreview,
} from '../../services/chat/store.js'
import type { MemoryRecord } from '../../services/chat/memoryTypes.js'
import styles from './memoryDialogs.module.css'

type DraftRow = { record: MemoryRecord; selected: boolean }

export const CompactionPreviewDialog = ({ sessionId, onClose }: { sessionId: string; onClose: () => void }) => {
  const t = useTranslate()
  const [rows, setRows] = useState<DraftRow[]>([])
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [segmentCount, setSegmentCount] = useState(0)

  useEffect(() => {
    const preview = getCompactionPreview(sessionId)
    if (preview) {
      setRows(preview.update.records.map((record) => ({ record: { ...record }, selected: true })))
      setSegmentCount(preview.update.segments.length)
      setReady(true)
    } else {
      onClose()
    }
  }, [sessionId, onClose])

  const apply = async () => {
    const selected = rows.filter((row) => row.selected).map((row) => row.record)
    if (selected.length === 0 && rows.length > 0) {
      return
    }
    setBusy(true)
    try {
      const ok = await applyCompactionPreview(sessionId, selected)
      if (ok) {
        showToast({ key: 'compactionPreviewSaved' })
        onClose()
      } else {
        showToast({ key: 'compactionPreviewConflict', type: 'error' })
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }

  const discard = () => {
    discardCompactionPreview(sessionId)
    showToast({ key: 'compactionPreviewDiscarded' })
    onClose()
  }

  const toggle = (index: number) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, selected: !row.selected } : row)))
  const editText = (index: number, text: string) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, record: { ...row.record, text } } : row)))

  const selectedCount = rows.filter((row) => row.selected).length

  return (
    <Modal
      className={styles.dialog}
      closable
      title={t('compactionPreviewTitle')}
      onClose={onClose}
      footer={(
        <div className={styles.rowActions}>
          <Button size="s" disabled={busy || !ready || (rows.length > 0 && selectedCount === 0)} onClick={() => void apply()}>
            {t('compactionPreviewApply', { count: selectedCount })}
          </Button>
          <Button size="s" variant="outlined" onClick={onClose}>{t('compactionPreviewLater')}</Button>
          <Button size="s" variant="dangerOutlined" disabled={busy} onClick={discard}>{t('compactionPreviewDiscard')}</Button>
        </div>
      )}
    >
      <div className={styles.section}>
        <div className={styles.hint}>{t('compactionPreviewHint', { segments: segmentCount })}</div>
        {ready && rows.length === 0 ? <div className={styles.hint}>{t('compactionPreviewEmpty')}</div> : null}
        <div className={styles.recordList}>
          {rows.map((row, index) => (
            <div className={styles.recordItem} key={row.record.id}>
              <label className={styles.checkboxLabel}>
                <input type="checkbox" checked={row.selected} onChange={() => toggle(index)} />
                <span>{row.record.key ? `${row.record.key}：` : ''}{t('compactionPreviewEntryLabel', { index: index + 1 })}</span>
              </label>
              <textarea
                className={styles.textarea}
                rows={2}
                value={row.record.text}
                onChange={(event) => editText(index, event.target.value)}
              />
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}
