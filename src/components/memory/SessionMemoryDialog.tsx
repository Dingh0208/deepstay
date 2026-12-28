import { useCallback, useEffect, useState } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setMemoryPinApproval, useSettings } from '../../services/settings.js'
import { setSessionContextMemory } from '../../services/chat/store.js'
import {
  deleteSessionMemoryRecords,
  loadEffectiveSessionMemory,
  setSessionMemoryRecordsPinned,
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

type RecordVariant = 'pinned' | 'pending' | 'normal'

export const SessionMemoryDialog = ({ sessionId, onClose }: { sessionId: string; onClose: () => void }) => {
  const t = useTranslate()
  const pinApproval = useSettings((state) => state.memoryPinApproval)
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

  const changePin = async (ids: string[], mode: 'pin' | 'unpin') => {
    setBusy(true)
    try {
      await setSessionMemoryRecordsPinned(sessionId, ids, mode)
      await reload()
      showToast({ key: 'sessionMemoryPinChangedToast' })
    } finally {
      setBusy(false)
    }
  }

  const renderRecord = (record: MemoryRecord, variant: RecordVariant) => (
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
            {variant === 'pending' ? (
              <>
                <Button size="s" variant="primary" disabled={busy} onClick={() => void changePin([record.id], 'pin')}>
                  {t('sessionMemoryApprovePin')}
                </Button>
                <Button size="s" variant="outlined" disabled={busy} onClick={() => void changePin([record.id], 'unpin')}>
                  {t('sessionMemoryRejectPin')}
                </Button>
              </>
            ) : variant === 'pinned' ? (
              <Button size="s" variant="outlined" disabled={busy} onClick={() => void changePin([record.id], 'unpin')}>
                {t('sessionMemoryUnpinAction')}
              </Button>
            ) : (
              <Button size="s" variant="outlined" disabled={busy} onClick={() => void changePin([record.id], 'pin')}>
                {t('sessionMemoryPinAction')}
              </Button>
            )}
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
  )

  const pinnedRecords = records.filter((record) => record.pinned && !record.pinPending)
  const pendingRecords = records.filter((record) => record.pinned && record.pinPending)
  const normalRecords = records.filter((record) => !record.pinned)

  return (
    <Modal
      className={styles.dialog}
      closable
      title={t('sessionMemoryTitle')}
      onClose={onClose}
      footer={<Button variant="primary" onClick={onClose}>{t('close')}</Button>}
    >
      <div className={styles.section}>
        <div className={styles.sectionTitle}>
          {t('sessionMemoryPinnedTitle')}（{pinnedRecords.length}）
        </div>
        <div className={styles.hint}>{t('sessionMemoryPinnedHint')}</div>
        <label className={styles.checkboxLabel}>
          <input
            type="checkbox"
            checked={pinApproval}
            onChange={(event) => setMemoryPinApproval(event.target.checked)}
          />
          {t('memoryPinApprovalLabel')}
        </label>
        {!loading && pinnedRecords.length === 0 ? (
          <div className={styles.hint}>{t('sessionMemoryPinnedEmpty')}</div>
        ) : null}
        <div className={styles.recordList}>
          {pinnedRecords.map((record) => renderRecord(record, 'pinned'))}
        </div>
        {pendingRecords.length > 0 ? (
          <div className={styles.pendingBox}>
            <div className={styles.sectionTitle}>
              {t('sessionMemoryPendingTitle', { count: pendingRecords.length })}
            </div>
            <div className={styles.hint}>{t('sessionMemoryPendingHint')}</div>
            {pendingRecords.length > 1 ? (
              <div className={styles.rowActions}>
                <Button size="s" disabled={busy} onClick={() => void changePin(pendingRecords.map((r) => r.id), 'pin')}>
                  {t('sessionMemoryApproveAll')}
                </Button>
                <Button size="s" variant="outlined" disabled={busy} onClick={() => void changePin(pendingRecords.map((r) => r.id), 'unpin')}>
                  {t('sessionMemoryRejectAll')}
                </Button>
              </div>
            ) : null}
            <div className={styles.recordList}>
              {pendingRecords.map((record) => renderRecord(record, 'pending'))}
            </div>
          </div>
        ) : null}
      </div>
      <div className={styles.section}>
        <div className={styles.sectionTitle}>{t('sessionMemoryAutoLabel', { count: normalRecords.length })}</div>
        <div className={styles.hint}>{t('sessionMemoryAutoHint')}</div>
        {!loading && normalRecords.length === 0 ? <div className={styles.hint}>{t('sessionMemoryEmpty')}</div> : null}
        <div className={styles.recordList}>
          {normalRecords.map((record) => renderRecord(record, 'normal'))}
        </div>
      </div>
      <div className={styles.section}>
        <div className={styles.sectionTitle}>{t('sessionMemoryManualFixedLabel')}</div>
        <div className={styles.hint}>{t('sessionMemoryManualFixedHint')}</div>
        <textarea
          className={styles.textarea}
          rows={3}
          value={fixedDraft}
          onChange={(event) => setFixedDraft(event.target.value)}
        />
        <div className={styles.rowActions}>
          <Button size="s" disabled={busy} onClick={() => void saveFixed()}>
            {t('sessionMemorySave')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
