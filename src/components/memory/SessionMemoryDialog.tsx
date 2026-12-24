import { useCallback, useEffect, useState } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setSessionContextMemory } from '../../services/chat/store.js'
import {
  deleteSessionMemoryRecords,
  loadEffectiveSessionMemory,
  updateSessionMemoryRecordText,
} from '../../services/chat/memoryControl.js'
import type { MemoryRecord } from '../../services/chat/memoryTypes.js'
import styles from './memoryDialogs.module.css'

const KIND_KEYS: Record<MemoryRecord['kind'], TranslationKey> = {
  setting: 'memoryKindSetting',
  preference: 'memoryKindPreference',
  boundary: 'memoryKindBoundary',
  event: 'memoryKindEvent',
  promise: 'memoryKindPromise',
  correction: 'memoryKindCorrection',
}

export const SessionMemoryDialog = ({ sessionId, onClose }: { sessionId: string; onClose: () => void }) => {
  const t = useTranslate()
  const [loading, setLoading] = useState(true)
  const [fixedDraft, setFixedDraft] = useState('')
  const [records, setRecords] = useState<MemoryRecord[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    const view = await loadEffectiveSessionMemory(sessionId)
    setFixedDraft(view.fixed)
    setRecords(view.records)
    setLoading(false)
  }, [sessionId])

  useEffect(() => {
    void reload().catch(() => setLoading(false))
  }, [reload])

  const saveFixed = async () => {
    setBusy(true)
    try {
      setSessionContextMemory(sessionId, fixedDraft)
      showToast({ key: 'sessionMemorySavedToast' })
    } finally {
      setBusy(false)
    }
  }

  const saveRecord = async (id: string) => {
    setBusy(true)
    try {
      const ok = await updateSessionMemoryRecordText(sessionId, id, editDraft)
      if (ok) {
        setEditingId(null)
        await reload()
        showToast({ key: 'sessionMemoryRecordUpdated' })
      }
    } finally {
      setBusy(false)
    }
  }

  const removeRecord = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id)
      return
    }
    setBusy(true)
    try {
      await deleteSessionMemoryRecords(sessionId, [id])
      setConfirmDeleteId(null)
      await reload()
      showToast({ key: 'sessionMemoryRecordDeleted' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      className={styles.dialog}
      closable
      title={t('sessionMemoryTitle')}
      onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>{t('close')}</Button>}
    >
      <div className={styles.section}>
        <div className={styles.sectionTitle}>{t('sessionMemoryFixedLabel')}</div>
        <div className={styles.hint}>{t('sessionMemoryFixedHint')}</div>
        <textarea
          className={styles.textarea}
          rows={4}
          value={fixedDraft}
          onChange={(event) => setFixedDraft(event.target.value)}
        />
        <div className={styles.rowActions}>
          <Button size="s" disabled={busy} onClick={() => void saveFixed()}>
            {t('sessionMemorySave')}
          </Button>
        </div>
      </div>
      <div className={styles.section}>
        <div className={styles.sectionTitle}>{t('sessionMemoryAutoLabel', { count: records.length })}</div>
        <div className={styles.hint}>{t('sessionMemoryAutoHint')}</div>
        {!loading && records.length === 0 ? <div className={styles.hint}>{t('sessionMemoryEmpty')}</div> : null}
        <div className={styles.recordList}>
          {records.map((record) => (
            <div className={styles.recordItem} key={record.id}>
              <div className={styles.recordMeta}>
                <span>{t(KIND_KEYS[record.kind])} · {new Date(record.extractedAt).toLocaleDateString()}</span>
              </div>
              {editingId === record.id ? (
                <>
                  <textarea
                    className={styles.textarea}
                    rows={3}
                    value={editDraft}
                    onChange={(event) => setEditDraft(event.target.value)}
                  />
                  <div className={styles.rowActions}>
                    <Button size="s" disabled={busy || !editDraft.trim()} onClick={() => void saveRecord(record.id)}>
                      {t('save')}
                    </Button>
                    <Button size="s" variant="outlined" onClick={() => setEditingId(null)}>
                      {t('cancel')}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p className={styles.recordText}>{record.text}</p>
                  <div className={styles.rowActions}>
                    <Button
                      size="s"
                      variant="outlined"
                      disabled={busy}
                      onClick={() => {
                        setConfirmDeleteId(null)
                        setEditingId(record.id)
                        setEditDraft(record.text)
                      }}
                    >
                      {t('sessionMemoryEdit')}
                    </Button>
                    <Button
                      size="s"
                      variant={confirmDeleteId === record.id ? 'danger' : 'outlined'}
                      disabled={busy}
                      onClick={() => void removeRecord(record.id)}
                    >
                      {confirmDeleteId === record.id ? t('sessionMemoryConfirmDelete') : t('delete')}
                    </Button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}
