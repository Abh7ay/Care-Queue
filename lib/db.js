import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  Timestamp,
  runTransaction
} from 'firebase/firestore'
import { db } from './firebase'

export function getTodayDateString() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function getStartOfToday() {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  return Timestamp.fromDate(start)
}

// ==========================================
// TOKENS & QUEUE
// ==========================================

export async function generateNextToken(clinicId, departmentId = 'general') {
  if (!db || !clinicId) return 1
  const todayStr = getTodayDateString()
  const cleanDept = (departmentId || 'general').trim().toLowerCase().slice(0, 50)
  const counterRef = doc(db, 'clinic_counters', `${clinicId}_${cleanDept}_${todayStr}`)

  // Find any existing highest token today in this department using zero-PII queue_status mirror
  let baseToken = 0
  try {
    const q = query(
      collection(db, 'queue_status'),
      where('clinicId', '==', clinicId),
      where('department', '==', cleanDept),
      where('entryDate', '==', todayStr),
      orderBy('tokenNumber', 'desc'),
      limit(1)
    )
    const snapshot = await getDocs(q)
    if (!snapshot.empty) {
      baseToken = snapshot.docs[0].data().tokenNumber || 0
    }
  } catch {
    // If composite index is pending, fallback scan on zero-PII queue_status
    try {
      const qFallback = query(
        collection(db, 'queue_status'),
        where('clinicId', '==', clinicId)
      )
      const snap = await getDocs(qFallback)
      snap.forEach(d => {
        const data = d.data()
        if (data.entryDate && data.entryDate !== todayStr) return
        const entryDept = (data.department || 'general').trim().toLowerCase()
        if (entryDept === cleanDept) {
          const num = data.tokenNumber || 0
          if (num > baseToken) baseToken = num
        }
      })
    } catch {
      baseToken = 0
    }
  }

  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(counterRef)
      if (!snap.exists()) {
        const first = Math.max(baseToken + 1, 1)
        tx.set(counterRef, {
          clinicId,
          department: cleanDept,
          date: todayStr,
          lastToken: first,
          updatedAt: serverTimestamp()
        })
        return first
      }
      const current = snap.data().lastToken || baseToken
      const next = Math.max(current + 1, baseToken + 1)
      tx.update(counterRef, {
        lastToken: next,
        updatedAt: serverTimestamp()
      })
      return next
    })
  } catch (err) {
    console.warn('Atomic counter transaction failed, falling back to baseToken:', err)
    return baseToken + 1
  }
}

export async function lookupGuestToken(clinicSlug, phone, tokenNumber) {
  if (!db || !clinicSlug || !phone || !tokenNumber) return null
  const cleanPhoneDigits = phone.replace(/[^0-9]/g, '')
  if (cleanPhoneDigits.length < 7) return null
  const clean10Phone = cleanPhoneDigits.slice(-10)
  const num = Number(tokenNumber)

  // Find clinic by slug
  const clinicsQ = query(collection(db, 'clinics'), where('slug', '==', clinicSlug.toLowerCase().trim()), limit(1))
  const clinicSnap = await getDocs(clinicsQ)
  if (clinicSnap.empty) return null
  const clinicDoc = clinicSnap.docs[0]
  const clinicId = clinicDoc.id

  // Deterministic lookup via zero-enumeration queue_lookups index (allow list: if false)
  const todayStr = getTodayDateString()
  const lookupKey = `${clinicId}_${clean10Phone}_${num}_${todayStr}`
  const lookupSnap = await getDoc(doc(db, 'queue_lookups', lookupKey))
  if (!lookupSnap.exists()) return null

  const queueEntryId = lookupSnap.data()?.queueEntryId
  if (!queueEntryId) return null

  const entryDoc = await getDoc(doc(db, 'queue_entries', queueEntryId))
  if (!entryDoc.exists()) return null
  const entry = { id: entryDoc.id, ...entryDoc.data() }

  // Extra phone verification against entry
  const entryPhone = (entry.patientPhone || '').replace(/[^0-9]/g, '')
  if (entryPhone && clean10Phone && entryPhone.slice(-10) !== clean10Phone) {
    return null
  }

  // Count people ahead in this department from zero-PII queue_status mirror
  const aheadQ = query(
    collection(db, 'queue_status'),
    where('clinicId', '==', clinicId)
  )
  const aheadSnap = await getDocs(aheadQ)
  let peopleAhead = 0
  aheadSnap.forEach(d => {
    const data = d.data()
    if (data.entryDate && data.entryDate !== todayStr) return
    const isSameDept = !entry.department || !data.department || data.department === entry.department
    if (
      ['waiting', 'called', 'in_consultation'].includes(data.status) &&
      (data.tokenNumber || 0) < num &&
      isSameDept
    ) {
      peopleAhead++
    }
  })

  return {
    token_number: entry.tokenNumber,
    visit_reason: entry.visitReason,
    status: entry.status,
    checked_in_at: entry.checkedInAt?.toDate?.() ? entry.checkedInAt.toDate().toISOString() : new Date().toISOString(),
    people_ahead: peopleAhead,
    estimated_wait_minutes: peopleAhead * 10
  }
}

// ==========================================
// PROFILES
// ==========================================

export async function getProfile(userId) {
  if (!db || !userId) return null
  const docRef = doc(db, 'profiles', userId)
  const snap = await getDoc(docRef)
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function setProfile(userId, data) {
  if (!db || !userId) return
  const docRef = doc(db, 'profiles', userId)
  await setDoc(docRef, { ...data, updatedAt: serverTimestamp() }, { merge: true })
}

// ==========================================
// CLINICS
// ==========================================

export async function getClinicBySlug(slug) {
  if (!db || !slug) return null
  const q = query(collection(db, 'clinics'), where('slug', '==', slug.toLowerCase().trim()), limit(1))
  const snap = await getDocs(q)
  if (snap.empty) return null
  return { id: snap.docs[0].id, ...snap.docs[0].data() }
}

export async function getDoctorClinic(doctorId) {
  if (!db || !doctorId) return null
  const q = query(collection(db, 'clinics'), where('doctorId', '==', doctorId), limit(1))
  const snap = await getDocs(q)
  if (snap.empty) return null
  return { id: snap.docs[0].id, ...snap.docs[0].data() }
}
