import { doc, setDoc, serverTimestamp } from 'firebase/firestore'
import { getTodayDateString } from './db'

export function generateCancelSecret() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`
}

export async function registerCancelSecret(db, entryId, clinicId, secret) {
  if (!db || !entryId || !clinicId || !secret) return
  try {
    await setDoc(doc(db, 'queue_cancel_tokens', entryId), {
      clinicId: String(clinicId).slice(0, 100),
      secret: String(secret).slice(0, 128),
      createdAt: serverTimestamp()
    })
  } catch (err) {
    console.warn('Cancel token registration notice:', err?.message)
  }
}

export function buildQueueLookupId(clinicId, phone, tokenNumber, entryDate) {
  if (!clinicId || !phone || !tokenNumber) return null
  const digits = String(phone).replace(/[^0-9]/g, '')
  if (digits.length < 7) return null
  const clean10 = digits.slice(-10)
  const dateStr = entryDate || getTodayDateString()
  return `${clinicId}_${clean10}_${Number(tokenNumber)}_${dateStr}`
}

/**
 * Syncs non-PII live queue telemetry to `queue_status/{entryId}` and creates
 * a deterministic zero-PII lookup index in `queue_lookups/{lookupKey}` when a phone exists.
 * Never throws so mirror failures never disrupt clinical check-ins.
 */
export async function syncQueueMirror(db, entryId, data = {}) {
  if (!db || !entryId || !data.clinicId || !data.tokenNumber) return

  const dateStr = data.entryDate || getTodayDateString()

  try {
    await setDoc(
      doc(db, 'queue_status', entryId),
      {
        clinicId: String(data.clinicId).slice(0, 100),
        tokenNumber: Number(data.tokenNumber),
        status: data.status || 'waiting',
        department: data.department ? String(data.department).slice(0, 50) : null,
        departmentName: data.departmentName ? String(data.departmentName).slice(0, 100) : null,
        departmentPrefix: data.departmentPrefix ? String(data.departmentPrefix).slice(0, 10) : null,
        departmentIcon: data.departmentIcon ? String(data.departmentIcon).slice(0, 20) : null,
        departmentColor: data.departmentColor ? String(data.departmentColor).slice(0, 30) : null,
        departmentBg: data.departmentBg ? String(data.departmentBg).slice(0, 30) : null,
        departmentBorder: data.departmentBorder ? String(data.departmentBorder).slice(0, 30) : null,
        calledChamber: data.calledChamber ? String(data.calledChamber).slice(0, 50) : null,
        assignedChamber: data.assignedChamber ? String(data.assignedChamber).slice(0, 50) : null,
        calledByDoctorName: data.calledByDoctorName ? String(data.calledByDoctorName).slice(0, 100) : null,
        entryDate: String(dateStr).slice(0, 20),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    )
  } catch (err) {
    console.warn('Queue status mirror sync notice:', err?.message)
  }

  const lookupId = buildQueueLookupId(data.clinicId, data.patientPhone || data.patient_phone, data.tokenNumber, dateStr)
  if (lookupId) {
    try {
      await setDoc(
        doc(db, 'queue_lookups', lookupId),
        {
          clinicId: String(data.clinicId).slice(0, 100),
          queueEntryId: String(entryId).slice(0, 100),
          tokenNumber: Number(data.tokenNumber),
          department: data.department ? String(data.department).slice(0, 50) : null,
          departmentPrefix: data.departmentPrefix ? String(data.departmentPrefix).slice(0, 10) : null,
          entryDate: String(dateStr).slice(0, 20),
          createdAt: serverTimestamp()
        }
      )
    } catch (err) {
      console.warn('Queue lookup index sync notice:', err?.message)
    }
  }
}

/**
 * Updates status/chamber fields on `queue_status/{entryId}` cleanly after transitions.
 */
export async function syncQueueStatusUpdate(db, entry, extraFields = {}) {
  if (!db || !entry?.id || !entry?.clinicId) return
  const tokenNumber = Number(entry.tokenNumber || entry.token_number || 1)
  const dateStr = entry.entryDate || getTodayDateString()
  const isCancelOnly = extraFields.status === 'cancelled'

  try {
    await setDoc(
      doc(db, 'queue_status', entry.id),
      {
        clinicId: String(entry.clinicId).slice(0, 100),
        tokenNumber,
        status: extraFields.status || entry.status || 'waiting',
        ...(!isCancelOnly && entry.department !== undefined ? { department: entry.department ? String(entry.department).slice(0, 50) : null } : {}),
        ...(!isCancelOnly && entry.departmentPrefix !== undefined ? { departmentPrefix: entry.departmentPrefix ? String(entry.departmentPrefix).slice(0, 10) : null } : {}),
        ...(extraFields.calledChamber !== undefined ? { calledChamber: extraFields.calledChamber ? String(extraFields.calledChamber).slice(0, 50) : null } : {}),
        ...(extraFields.assignedChamber !== undefined ? { assignedChamber: extraFields.assignedChamber ? String(extraFields.assignedChamber).slice(0, 50) : null } : {}),
        ...(extraFields.calledByDoctorName !== undefined ? { calledByDoctorName: extraFields.calledByDoctorName ? String(extraFields.calledByDoctorName).slice(0, 100) : null } : {}),
        entryDate: String(dateStr).slice(0, 20),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    )
  } catch (err) {
    console.warn('Queue status mirror update notice:', err?.message)
  }
}
