import { doc, getDoc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore'

/**
 * Normalizes a clinic staff access code into a single-segment Firestore doc ID.
 * Rejects path separators and invalid lengths (< 4 or > 50).
 */
export function normalizeAccessCode(rawCode) {
  if (!rawCode || typeof rawCode !== 'string') return ''
  const cleaned = rawCode.trim().toUpperCase().replace(/\//g, '-')
  if (cleaned.length < 4 || cleaned.length > 50) return ''
  return cleaned
}

/**
 * Resolves a clinicId deterministically via `clinic_code_lookups/{code}` without
 * listing or querying `clinic_secrets` across clinics.
 */
export async function resolveClinicIdByAccessCode(db, rawCode) {
  if (!db) return null
  const cleanCode = normalizeAccessCode(rawCode)
  if (!cleanCode) return null
  const snap = await getDoc(doc(db, 'clinic_code_lookups', cleanCode))
  if (!snap.exists()) return null
  return snap.data()?.clinicId || null
}

/**
 * Syncs the deterministic `clinic_code_lookups/{code}` index for an existing clinic secret.
 */
export async function syncClinicCodeLookupOnly(db, clinicId, code) {
  if (!db || !clinicId) return
  const cleanCode = normalizeAccessCode(code)
  if (!cleanCode) return
  try {
    await setDoc(
      doc(db, 'clinic_code_lookups', cleanCode),
      {
        clinicId,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    )
  } catch (err) {
    console.warn('clinic_code_lookups sync notice:', err?.message)
  }
}

/**
 * Persists `clinic_secrets/{clinicId}` and keeps the zero-enumeration
 * `clinic_code_lookups/{code}` pairing index in sync (removing any stale code).
 */
export async function syncClinicSecretAndLookup(db, clinicId, newCode, previousCode = null) {
  if (!db || !clinicId) return ''
  const cleanCode = normalizeAccessCode(newCode)
  const prevClean = normalizeAccessCode(previousCode)

  await setDoc(
    doc(db, 'clinic_secrets', clinicId),
    {
      clinicId,
      staffAccessCode: cleanCode || null,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  )

  if (prevClean && prevClean !== cleanCode) {
    try {
      await deleteDoc(doc(db, 'clinic_code_lookups', prevClean))
    } catch {}
  }

  if (cleanCode) {
    await setDoc(
      doc(db, 'clinic_code_lookups', cleanCode),
      {
        clinicId,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    )
  }

  return cleanCode
}
