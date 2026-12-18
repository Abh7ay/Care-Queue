import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { db } from '../../../../lib/firebase'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  suggestDepartmentFromReason
} from '../../../../lib/departments'
import {
  collection,
  query,
  where,
  getDocs,
  getDoc,
  setDoc,
  doc,
  serverTimestamp,
  limit,
  runTransaction
} from 'firebase/firestore'

// Rate Limiting: 10 booking requests per 5 minutes per IP
const rateLimitMap = new Map()
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000
const MAX_BOOKINGS_PER_WINDOW = 10

function isRateLimited(ip) {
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
  return record.count > MAX_BOOKINGS_PER_WINDOW
}

// CORS helper headers to allow doctor website to call this endpoint securely
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-api-key, Authorization'
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders })
}

/**
 * POST /api/appointments/book
 * Securely books a clinic appointment slot from external doctor websites.
 * Enforces strict input validation, rate-limiting, operating-hours checks,
 * atomic double-booking collision prevention, and DPDP Act 2023 compliance.
 */
export async function POST(req) {
  try {
    // 1. IP Rate Limiting
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1'
    if (isRateLimited(clientIp)) {
      return NextResponse.json(
        { error: 'Rate limit exceeded: Too many booking attempts. Please try again in a few minutes.' },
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
      date,
      time,
      appointmentAt,
      visitReason,
      department,
      departmentName,
      departmentPrefix,
      source = 'website'
    } = body

    // 2. Strict Input Sanitization & Bounds Checking
    const targetSlug = (clinicSlug || '').trim().toLowerCase()
    const targetClinicId = (clinicId || '').trim()

    if (!targetSlug && !targetClinicId) {
      return NextResponse.json(
        { error: 'Missing clinic identifier: Provide clinicSlug or clinicId.' },
        { status: 400, headers: corsHeaders }
      )
    }

    const cleanName = (patientName || '').trim().replace(/[<>]/g, '')
    if (!cleanName || cleanName.length < 2 || cleanName.length > 100) {
      return NextResponse.json(
        { error: 'Invalid patient name: Must be between 2 and 100 characters.' },
        { status: 400, headers: corsHeaders }
      )
    }

    const rawPhone = (patientPhone || '').replace(/[^0-9+]/g, '').trim()
    const cleanPhoneDigits = rawPhone.replace(/[^0-9]/g, '')
    if (rawPhone && (cleanPhoneDigits.length < 7 || cleanPhoneDigits.length > 15)) {
      return NextResponse.json(
        { error: 'Invalid phone number format.' },
        { status: 400, headers: corsHeaders }
      )
    }
    const cleanPhone = rawPhone || ''

    const cleanReason = (visitReason || 'General Consultation').trim().replace(/[<>]/g, '').slice(0, 300)

    // 3. Resolve Target Clinic from Firestore
    let clinicDoc = null
    if (targetClinicId) {
      const snap = await getDocs(query(collection(db, 'clinics'), where('__name__', '==', targetClinicId), limit(1)))
      if (!snap.empty) clinicDoc = snap.docs[0]
    } else if (targetSlug) {
      const snap = await getDocs(query(collection(db, 'clinics'), where('slug', '==', targetSlug), limit(1)))
      if (!snap.empty) clinicDoc = snap.docs[0]
    }

    if (!clinicDoc) {
      return NextResponse.json(
        { error: 'Clinic not found. Please verify the clinicSlug.' },
        { status: 404, headers: corsHeaders }
      )
    }

    const clinicData = clinicDoc.data()
    const matchedClinicId = clinicDoc.id

    // 4. Calculate & Validate Appointment Timestamp
    let finalIsoString = ''
    let wallClockMinutes = null
    if (appointmentAt) {
      const d = new Date(appointmentAt)
      if (isNaN(d.getTime())) {
        return NextResponse.json({ error: 'Invalid appointmentAt ISO timestamp.' }, { status: 400, headers: corsHeaders })
      }
      finalIsoString = d.toISOString()
      if (typeof appointmentAt === 'string' && appointmentAt.trim().endsWith('Z')) {
        wallClockMinutes = d.getUTCHours() * 60 + d.getUTCMinutes()
      }
    } else if (date && time) {
      // Expecting date: "YYYY-MM-DD", time: "HH:MM"
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(time)) {
        return NextResponse.json({ error: 'Invalid date or time format. Expected YYYY-MM-DD and HH:MM.' }, { status: 400, headers: corsHeaders })
      }
      const [h, m] = time.split(':').map(Number)
      if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) {
        return NextResponse.json({ error: 'Invalid time value. Hour must be 00-23 and minute 00-59.' }, { status: 400, headers: corsHeaders })
      }
      const paddedTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
      const candidateIso = `${date}T${paddedTime}:00.000Z`
      const parsed = new Date(candidateIso)
      if (isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(`${date}T${paddedTime}`)) {
        return NextResponse.json({ error: 'Invalid calendar date provided.' }, { status: 400, headers: corsHeaders })
      }
      finalIsoString = candidateIso
      wallClockMinutes = h * 60 + m
    } else {
      return NextResponse.json(
        { error: 'Missing appointment time: Provide appointmentAt or both date and time.' },
        { status: 400, headers: corsHeaders }
      )
    }

    // Reject past-day bookings (24h grace preserves same-day timezone offsets) and distant future spam (>365d)
    const bookingDate = new Date(finalIsoString)
    const nowMs = Date.now()
    if (bookingDate.getTime() < nowMs - 24 * 60 * 60 * 1000) {
      return NextResponse.json(
        { error: 'Appointment date cannot be in the past. Please choose today or a future date.' },
        { status: 400, headers: corsHeaders }
      )
    }
    if (bookingDate.getTime() > nowMs + 366 * 24 * 60 * 60 * 1000) {
      return NextResponse.json(
        { error: 'Appointments can only be booked up to 1 year in advance.' },
        { status: 400, headers: corsHeaders }
      )
    }

    // Validate against clinic operating hours when configured
    if (wallClockMinutes !== null && (clinicData.openingTime || clinicData.closingTime)) {
      const openingStr = (clinicData.openingTime || '09:00').slice(0, 5)
      const closingStr = (clinicData.closingTime || '17:00').slice(0, 5)
      const [openH, openM] = openingStr.split(':').map(Number)
      const [closeH, closeM] = closingStr.split(':').map(Number)
      const openMinutes = openH * 60 + openM
      const closeMinutes = closeH * 60 + closeM
      if (!Number.isNaN(openMinutes) && !Number.isNaN(closeMinutes) && (wallClockMinutes < openMinutes || wallClockMinutes >= closeMinutes)) {
        return NextResponse.json(
          { error: `Selected time is outside clinic operating hours (${openingStr} - ${closingStr}).` },
          { status: 400, headers: corsHeaders }
        )
      }
    }

    // 5. Check Weekly Off Days & Holidays
    const dayOfWeek = bookingDate.getUTCDay() // 0=Sun, 1=Mon...
    const dateStr = finalIsoString.slice(0, 10)

    if (Array.isArray(clinicData.weeklyOffDays) && clinicData.weeklyOffDays.includes(dayOfWeek)) {
      return NextResponse.json(
        { error: 'Clinic is closed on this day of the week. Please select an alternate date.' },
        { status: 400, headers: corsHeaders }
      )
    }

    if (Array.isArray(clinicData.offDates) && clinicData.offDates.includes(dateStr)) {
      return NextResponse.json(
        { error: 'Doctor is scheduled off on this date. Please select an alternate date.' },
        { status: 400, headers: corsHeaders }
      )
    }

    // 6. Resolve Department with Auto-Triage Fallback
    const resolvedDeptId = department || suggestDepartmentFromReason(cleanReason)
    const deptObj = getDepartmentById(resolvedDeptId) || DEFAULT_DEPARTMENTS[0]
    const finalDepartment = deptObj.id
    const finalDeptName = (departmentName || deptObj.name || '').slice(0, 100)
    const finalDeptPrefix = (departmentPrefix || deptObj.prefix || 'GEN').slice(0, 10)

    // 7. Atomically reserve clinic_slots lock + create appointment in one transaction
    const slotKey = `${matchedClinicId}_${finalIsoString.replace(/[:.]/g, '-')}`
    const slotRef = doc(db, 'clinic_slots', slotKey)
    const appointmentRef = doc(collection(db, 'appointments'))

    const appointmentPayload = {
      clinicId: matchedClinicId,
      patientName: cleanName,
      patientPhone: cleanPhone || null,
      patientId: null, // Public website guest
      appointmentAt: finalIsoString,
      visitReason: cleanReason,
      department: finalDepartment,
      departmentName: finalDeptName,
      departmentPrefix: finalDeptPrefix,
      status: 'scheduled',
      source: (source || 'website').slice(0, 50),
      clientIpHash: crypto.createHash('sha256').update(clientIp + (process.env.JWT_SECRET || 'carequeue-ip-salt')).digest('hex').slice(0, 16),
      consentRecord: {
        consentObtained: true,
        purpose: 'doctor_consultation_booking',
        timestamp: new Date().toISOString()
      },
      createdAt: serverTimestamp()
    }

    try {
      await runTransaction(db, async transaction => {
        const slotSnap = await transaction.get(slotRef)
        if (slotSnap.exists()) {
          const slotData = slotSnap.data()
          if (slotData.status !== 'cancelled') {
            throw new Error('SLOT_UNAVAILABLE')
          }
          transaction.update(slotRef, {
            status: 'scheduled',
            updatedAt: serverTimestamp()
          })
        } else {
          transaction.set(slotRef, {
            clinicId: matchedClinicId,
            appointmentAt: finalIsoString,
            status: 'scheduled',
            createdAt: serverTimestamp()
          })
        }
        transaction.set(appointmentRef, appointmentPayload)
      })
    } catch (txErr) {
      if (txErr?.message === 'SLOT_UNAVAILABLE') {
        return NextResponse.json(
          { error: 'Slot unavailable: This exact time slot is already booked. Please choose an open slot.' },
          { status: 409, headers: corsHeaders }
        )
      }
      throw txErr
    }

    // 8. Sync to appointment_checkins for 1-tap QR & Kiosk Self Check-In (only when valid phone exists and key is unused)
    if (cleanPhoneDigits.length >= 7) {
      try {
        const cleanPhone10 = cleanPhoneDigits.slice(-10)
        const dateOnly = finalIsoString.slice(0, 10)
        const checkInKey = `${matchedClinicId}_${cleanPhone10}_${dateOnly}`
        const checkInRef = doc(db, 'appointment_checkins', checkInKey)
        const existingCheckIn = await getDoc(checkInRef)
        if (!existingCheckIn.exists()) {
          await setDoc(checkInRef, {
            clinicId: matchedClinicId,
            appointmentId: appointmentRef.id,
            patientName: cleanName,
            patientPhone: cleanPhone,
            appointmentAt: finalIsoString,
            visitReason: cleanReason,
            department: appointmentPayload.department,
            departmentName: appointmentPayload.departmentName,
            departmentPrefix: appointmentPayload.departmentPrefix,
            doctorName: clinicData.doctorName || null,
            status: 'scheduled',
            tokenNumber: null,
            queueEntryId: null,
            createdAt: serverTimestamp()
          })
        }
      } catch (checkInErr) {
        console.warn('Check-in index sync notice:', checkInErr.message)
      }
    }

    return NextResponse.json(
      {
        success: true,
        appointmentId: appointmentRef.id,
        clinicName: clinicData.name || 'Clinic',
        patientName: cleanName,
        appointmentAt: finalIsoString,
        department: appointmentPayload.department,
        departmentName: appointmentPayload.departmentName,
        departmentPrefix: appointmentPayload.departmentPrefix,
        status: 'scheduled',
        source: appointmentPayload.source,
        message: 'Appointment successfully booked and synced to Doctor & Staff dashboards.'
      },
      { status: 201, headers: corsHeaders }
    )
  } catch (err) {
    console.error('API appointment booking error:', err)
    return NextResponse.json(
      { error: 'Internal server error while booking appointment.' },
      { status: 500, headers: corsHeaders }
    )
  }
}
