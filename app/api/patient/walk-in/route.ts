import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { db } from '../../../../lib/firebase'
import {
  collection,
  query,
  where,
  getDocs,
  getDoc,
  doc,
  setDoc,
  serverTimestamp,
  limit,
  runTransaction
} from 'firebase/firestore'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  formatTokenDisplay,
  suggestDepartmentFromReason
} from '../../../../lib/departments'
import { generateCancelSecret, registerCancelSecret, syncQueueMirror } from '../../../../lib/queueStatusSync'

// Rate Limiting: 15 walk-in check-ins per 5 minutes per IP
const rateLimitMap = new Map<string, { count: number; resetAt: number }>()
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000
const MAX_REQUESTS_PER_WINDOW = 15

function isRateLimited(ip: string): boolean {
  const now = Date.now()
  const record = rateLimitMap.get(ip) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS }
  if (now > record.resetAt) {
    record.count = 1
    record.resetAt = now + RATE_LIMIT_WINDOW_MS
    rateLimitMap.set(ip, record)
    return false
  }
  record.count++
  rateLimitMap.set(ip, record)
  if (rateLimitMap.size > 2000) {
    for (const [k, v] of rateLimitMap.entries()) {
      if (now > v.resetAt) rateLimitMap.delete(k)
    }
  }
  return record.count > MAX_REQUESTS_PER_WINDOW
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-api-key, Authorization'
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders })
}

const DEFAULT_CLINIC_TIMEZONE = process.env.CLINIC_TIMEZONE || 'Asia/Kolkata'

function getClinicTodayDateString(timeZone?: string): string {
  const tz = (typeof timeZone === 'string' && timeZone.trim()) ? timeZone.trim() : DEFAULT_CLINIC_TIMEZONE
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date())
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date())
  }
}

/**
 * Generates next sequential token for a clinic and department using an atomic Firestore counter transaction
 */
async function generateSequentialToken(
  clinicId: string,
  departmentId: string = 'general',
  todayStr: string = getClinicTodayDateString()
): Promise<number> {
  if (!db) throw new Error('Database service unavailable')
  const cleanDept = (departmentId || 'general').trim().toLowerCase().slice(0, 50)
  const counterKey = `${clinicId}_${cleanDept}_${todayStr}`
  const counterRef = doc(db, 'clinic_counters', counterKey)
  return runTransaction(db, async transaction => {
    const counterDoc = await transaction.get(counterRef)
    const current = counterDoc.exists() ? (counterDoc.data().lastToken || counterDoc.data().currentToken || 0) : 0
    const next = current + 1
    transaction.set(counterRef, {
      clinicId,
      department: cleanDept,
      date: todayStr,
      lastToken: next,
      updatedAt: serverTimestamp()
    }, { merge: true })
    return next
  })
}

/**
 * POST /api/patient/walk-in
 * Securely creates a walk-in queue entry with multi-specialty department routing,
 * input validation, atomic token sequencing, and DPDP Act 2023 consent records.
 */
export async function POST(req: Request) {
  try {
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1'
    if (isRateLimited(clientIp)) {
      return NextResponse.json(
        { error: 'Rate limit exceeded: Too many walk-in attempts. Please try again shortly.' },
        { status: 429, headers: corsHeaders }
      )
    }

    if (!db) {
      return NextResponse.json(
        { error: 'Database service is currently unavailable.' },
        { status: 503, headers: corsHeaders }
      )
    }

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Invalid payload: JSON body is required.' },
        { status: 400, headers: corsHeaders }
      )
    }

    const {
      clinicSlug,
      clinicId,
      patientName,
      patientPhone,
      visitReason,
      department,
      isMinor = false,
      whatsappOptIn = true,
      source = 'api_walk_in'
    } = body

    // Validate Clinic identifier
    const targetSlug = (clinicSlug || '').trim().toLowerCase()
    const targetClinicId = (clinicId || '').trim()

    if (!targetSlug && !targetClinicId) {
      return NextResponse.json(
        { error: 'Missing clinic identifier: Provide clinicSlug or clinicId.' },
        { status: 400, headers: corsHeaders }
      )
    }

    // Input sanitization
    const cleanName = (patientName || '').trim().replace(/[<>]/g, '')
    if (!cleanName || cleanName.length < 2 || cleanName.length > 80) {
      return NextResponse.json(
        { error: 'Invalid patient name: Must be between 2 and 80 characters.' },
        { status: 400, headers: corsHeaders }
      )
    }

    const trimmedPhone = typeof patientPhone === 'string' ? patientPhone.trim() : ''
    const digitsOnly = trimmedPhone.replace(/[^0-9]/g, '')
    if (trimmedPhone && (digitsOnly.length < 7 || digitsOnly.length > 15 || /^(\d)\1+$/.test(digitsOnly))) {
      return NextResponse.json(
        { error: 'Invalid phone number format.' },
        { status: 400, headers: corsHeaders }
      )
    }
    const cleanPhone = digitsOnly
      ? (digitsOnly.length === 12 && digitsOnly.startsWith('91')
        ? digitsOnly.slice(-10)
        : (digitsOnly.length === 11 && digitsOnly.startsWith('0') ? digitsOnly.slice(1) : digitsOnly))
      : ''

    const cleanReason = (visitReason || 'General Consultation').replace(/[<>]/g, '').trim().slice(0, 300) || 'General Consultation'

    // Resolve Clinic in Firestore
    let matchedClinicId = targetClinicId
    let clinicData: any = null

    if (matchedClinicId) {
      const clinicSnap = await getDoc(doc(db, 'clinics', matchedClinicId))
      if (clinicSnap.exists()) {
        clinicData = { id: clinicSnap.id, ...clinicSnap.data() }
      }
    }

    if (!clinicData && targetSlug) {
      const q = query(collection(db, 'clinics'), where('slug', '==', targetSlug), limit(1))
      const snap = await getDocs(q)
      if (!snap.empty) {
        matchedClinicId = snap.docs[0].id
        clinicData = { id: matchedClinicId, ...snap.docs[0].data() }
      }
    }

    if (!clinicData) {
      return NextResponse.json(
        { error: 'Clinic not found. Please verify the clinic link or ID.' },
        { status: 404, headers: corsHeaders }
      )
    }

    if (clinicData.emergencyPaused === true || clinicData.acceptingWalkIns === false) {
      return NextResponse.json(
        { error: 'Walk-in check-ins are currently paused by this clinic.' },
        { status: 409, headers: corsHeaders }
      )
    }

    // Determine Clinical Department
    const deptId = department || suggestDepartmentFromReason(cleanReason)
    const deptObj = getDepartmentById(deptId) || DEFAULT_DEPARTMENTS[0]

    // Determine clinic's local date once so counter key and entryDate match across midnight/UTC boundaries
    const todayDate = getClinicTodayDateString(clinicData.timezone)

    // Generate atomic sequential token for department
    const tokenNumber = await generateSequentialToken(matchedClinicId, deptObj.id, todayDate)
    const formattedToken = formatTokenDisplay(tokenNumber, deptObj.prefix)

    // Queue Entry Payload
    const queuePayload = {
      clinicId: matchedClinicId,
      patientName: cleanName,
      patientPhone: cleanPhone || null,
      patientId: null,
      visitReason: cleanReason,
      department: deptObj.id,
      departmentName: deptObj.shortName,
      departmentPrefix: deptObj.prefix,
      departmentIcon: deptObj.icon,
      departmentColor: deptObj.color,
      departmentBg: deptObj.bg,
      departmentBorder: deptObj.border,
      assignedChamber: deptObj.defaultChamber,
      tokenNumber,
      status: 'waiting',
      entryDate: todayDate,
      checkedInAt: serverTimestamp(),
      source: String(source).slice(0, 50),
      clientIpHash: crypto.createHash('sha256').update(clientIp + (process.env.JWT_SECRET || 'carequeue-ip-salt')).digest('hex').slice(0, 16),
      consentRecord: {
        dpdpAgreed: true,
        consentedAt: new Date().toISOString(),
        whatsappOptIn: Boolean(whatsappOptIn),
        isMinor: Boolean(isMinor),
        noticeVersion: 'DPDP-2026.1',
        dataFiduciary: clinicData.name || 'Clinic',
        dataProcessor: 'CareQueue'
      }
    }

    const docRef = doc(collection(db, 'queue_entries'))
    const cancelSecret = generateCancelSecret()
    await registerCancelSecret(db, docRef.id, matchedClinicId, cancelSecret)
    await setDoc(docRef, queuePayload)
    await syncQueueMirror(db, docRef.id, queuePayload)

    return NextResponse.json(
      {
        success: true,
        queueEntryId: docRef.id,
        cancelSecret,
        tokenNumber,
        formattedToken,
        department: deptObj.id,
        departmentName: deptObj.shortName,
        departmentPrefix: deptObj.prefix,
        assignedChamber: deptObj.defaultChamber,
        clinicName: clinicData.name || 'Clinic',
        status: 'waiting',
        message: `Token ${formattedToken} generated and queued for ${deptObj.shortName}.`
      },
      { status: 201, headers: corsHeaders }
    )
  } catch (err: any) {
    console.error('Walk-in check-in API error:', err)
    return NextResponse.json(
      { error: err?.message || 'Internal server error while processing walk-in.' },
      { status: 500, headers: corsHeaders }
    )
  }
}
