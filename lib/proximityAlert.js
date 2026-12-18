import { doc, runTransaction, serverTimestamp } from 'firebase/firestore'
import { getTodayDateString } from './db'
import { formatTokenDisplay } from './departments'
import { sendWebPushNotification } from './webpush'
import { buildProximityReminderMessage, dispatchAutomatedWhatsApp } from './whatsapp'

const TRIGGER_STATUSES = new Set(['called', 'in_consultation', 'completed', 'on_hold', 'cancelled'])
const BLOCKING_STATUSES = new Set(['waiting', 'called', 'in_consultation'])

/**
 * Atomically checks and dispatches 1-to-2-patients-away alerts within a patient's
 * isolated clinical department whenever the queue advances.
 *
 * Security & Safety Guarantees:
 * - Idempotent: Uses a Firestore runTransaction checking `!data.proximityAlertSent`
 *   so concurrent Doctor/Staff tabs cannot double-notify the same patient.
 * - Department-isolated: Only counts patients ahead in the exact same department.
 * - DPDP Act 2023 compliant: Never sends WhatsApp if `consentRecord?.whatsappOptIn === false`.
 */
export async function triggerProactiveQueueAlerts({
  db,
  clinic,
  queueEntries = [],
  updatedEntry,
  newStatus,
  actorChamber = null
}) {
  if (!db || !clinic?.id || !updatedEntry?.id || !TRIGGER_STATUSES.has(newStatus)) {
    return []
  }

  const todayStr = getTodayDateString()
  const targetDept = (updatedEntry.department || 'general').trim().toLowerCase()

  // Simulate post-transition state for the target department today
  const deptEntries = queueEntries
    .filter(item => {
      if (item.entryDate && item.entryDate !== todayStr) return false
      const itemDept = (item.department || 'general').trim().toLowerCase()
      return itemDept === targetDept
    })
    .map(item => (item.id === updatedEntry.id ? { ...item, status: newStatus } : item))

  const activeBlocking = deptEntries
    .filter(item => BLOCKING_STATUSES.has(item.status))
    .sort((a, b) => (a.tokenNumber || a.token_number || 0) - (b.tokenNumber || b.token_number || 0))

  const waitingCandidates = activeBlocking.filter(item => item.status === 'waiting')
  const avgConsultMins = Number(clinic.averageConsultationMinutes) || 10
  const activeDelayMins = clinic.delayActive ? (Number(clinic.delayMinutes) || 0) : 0
  const notifiedResults = []

  for (const candidate of waitingCandidates) {
    if (candidate.proximityAlertSent || candidate.proximityAlertSentAt) continue

    const candidateToken = candidate.tokenNumber || candidate.token_number || 0
    const aheadCount = activeBlocking.filter(item => {
      if (item.id === candidate.id) return false
      const t = item.tokenNumber || item.token_number || 0
      return t < candidateToken
    }).length

    // Trigger strictly when 1 or 2 active patients remain ahead
    if (aheadCount < 1 || aheadCount > 2) continue

    const entryRef = doc(db, 'queue_entries', candidate.id)
    let claimed = false
    let freshData = candidate

    try {
      claimed = await runTransaction(db, async tx => {
        const snap = await tx.get(entryRef)
        if (!snap.exists()) return false
        const data = snap.data()
        if (data.status !== 'waiting' || data.proximityAlertSent) {
          return false
        }
        freshData = { id: snap.id, ...data }
        tx.update(entryRef, {
          proximityAlertSent: true,
          proximityAlertSentAt: serverTimestamp(),
          proximityAlertAheadCount: aheadCount,
          updatedAt: serverTimestamp()
        })
        return true
      })
    } catch (err) {
      console.warn('Proximity alert claim transaction skipped:', err?.message)
      claimed = false
    }

    if (!claimed) continue

    const tokenNum = freshData.tokenNumber || freshData.token_number || 1
    const tokenDisplay = formatTokenDisplay(tokenNum, freshData.departmentPrefix)
    const patientName = freshData.patientName || freshData.patient_name || freshData.patient?.full_name || 'Patient'
    const patientPhone = freshData.patientPhone || freshData.patient_phone || freshData.phone || freshData.patient?.phone || ''
    const roomNumber = freshData.assignedChamber || updatedEntry.calledChamber || actorChamber || null
    const estimatedWaitMinutes = aheadCount * avgConsultMins + activeDelayMins
    const whatsappAllowed = freshData.consentRecord?.whatsappOptIn !== false

    // 1. Dispatch Web Push lock-screen notification
    sendWebPushNotification({
      clinicId: clinic.id,
      queueEntryId: freshData.id,
      tokenNumber: tokenNum,
      patientId: freshData.patientId || freshData.patient_id || null,
      title: `⏳ Almost Your Turn · Token ${tokenDisplay}`,
      body: `${aheadCount === 1 ? 'Only 1 patient ahead' : `Only ${aheadCount} patients ahead`}${freshData.departmentName ? ` in ${freshData.departmentName}` : ''}. Please head toward ${roomNumber || 'the waiting area'}.`,
      url: `/queue/${clinic.slug || 'clinic'}`,
      tag: `proximity-${freshData.id}`
    }).catch(err => console.warn('Proximity push notice:', err?.message))

    // 2. Dispatch silent WhatsApp notification if phone exists and DPDP opt-in holds
    let whatsappAutomated = false
    if (patientPhone && whatsappAllowed) {
      const msg = buildProximityReminderMessage({
        patientName,
        tokenNumber: tokenNum,
        departmentPrefix: freshData.departmentPrefix,
        departmentName: freshData.departmentName,
        peopleAhead: aheadCount,
        estimatedWaitMinutes,
        roomNumber,
        clinicName: clinic.name || 'CareQueue Clinic',
        clinicSlug: clinic.slug,
        patientPhone
      })

      try {
        const res = await dispatchAutomatedWhatsApp({ phone: patientPhone, message: msg })
        whatsappAutomated = Boolean(res?.automated)
      } catch {
        whatsappAutomated = false
      }
    }

    notifiedResults.push({
      id: freshData.id,
      patientName,
      tokenDisplay,
      aheadCount,
      whatsappAutomated
    })
  }

  return notifiedResults
}
