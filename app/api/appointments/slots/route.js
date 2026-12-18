import { NextResponse } from 'next/server'
import { db } from '../../../../lib/firebase'
import {
  collection,
  query,
  where,
  getDocs,
  limit
} from 'firebase/firestore'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders })
}

/**
 * GET /api/appointments/slots?clinicSlug=...&date=YYYY-MM-DD
 * Returns real-time slot availability for a clinic on a given date.
 * Queries privacy-safe clinic_slots collection.
 * Zero PII leakage: only returns whether a slot is available (true/false).
 */
export async function GET(req) {
  try {
    if (!db) {
      return NextResponse.json({ error: 'Database service unavailable.' }, { status: 503, headers: corsHeaders })
    }

    const { searchParams } = new URL(req.url)
    const clinicSlug = searchParams.get('clinicSlug')?.trim().toLowerCase()
    const clinicId = searchParams.get('clinicId')?.trim()
    const date = searchParams.get('date')?.trim() // YYYY-MM-DD

    if (!clinicSlug && !clinicId) {
      return NextResponse.json({ error: 'Missing clinicSlug or clinicId query parameter.' }, { status: 400, headers: corsHeaders })
    }

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: 'Valid date parameter required in YYYY-MM-DD format.' }, { status: 400, headers: corsHeaders })
    }

    // 1. Resolve Clinic Record
    let clinicDoc = null
    if (clinicId) {
      const snap = await getDocs(query(collection(db, 'clinics'), where('__name__', '==', clinicId), limit(1)))
      if (!snap.empty) clinicDoc = snap.docs[0]
    } else if (clinicSlug) {
      const snap = await getDocs(query(collection(db, 'clinics'), where('slug', '==', clinicSlug), limit(1)))
      if (!snap.empty) clinicDoc = snap.docs[0]
    }

    if (!clinicDoc) {
      return NextResponse.json({ error: 'Clinic not found.' }, { status: 404, headers: corsHeaders })
    }

    const clinic = clinicDoc.data()
    const matchedClinicId = clinicDoc.id

    // 2. Check if Date is Off Day / Holiday
    const checkDate = new Date(`${date}T00:00:00Z`)
    const dayOfWeek = checkDate.getUTCDay()
    const isWeeklyOff = Array.isArray(clinic.weeklyOffDays) && clinic.weeklyOffDays.includes(dayOfWeek)
    const isSpecialOff = Array.isArray(clinic.offDates) && clinic.offDates.includes(date)

    if (isWeeklyOff || isSpecialOff) {
      return NextResponse.json({
        clinicName: clinic.name || 'Clinic',
        date,
        isOffDay: true,
        offReason: isWeeklyOff ? 'Weekly off-duty schedule' : 'Special holiday / doctor leave',
        slots: []
      }, { headers: corsHeaders })
    }

    // 3. Generate Day Time Slots from Operating Hours
    const opening = clinic.openingTime || '09:00'
    const closing = clinic.closingTime || '17:00'
    const duration = Number(clinic.slotDurationMinutes) || 30

    const [openH, openM] = opening.slice(0, 5).split(':').map(Number)
    const [closeH, closeM] = closing.slice(0, 5).split(':').map(Number)

    const generatedSlots = []
    let currentMin = openH * 60 + openM
    const endMin = closeH * 60 + closeM

    while (currentMin + duration <= endMin) {
      const startHour = String(Math.floor(currentMin / 60)).padStart(2, '0')
      const startMinute = String(currentMin % 60).padStart(2, '0')
      currentMin += duration
      const endHour = String(Math.floor(currentMin / 60)).padStart(2, '0')
      const endMinute = String(currentMin % 60).padStart(2, '0')

      const time = `${startHour}:${startMinute}`
      const label = `${startHour}:${startMinute} - ${endHour}:${endMinute}`
      const isoTimestamp = `${date}T${startHour}:${startMinute}:00.000Z`

      generatedSlots.push({ time, label, isoTimestamp })
    }

    // 4. Query Booked Slots from Privacy-Safe clinic_slots Collection
    const qSlots = query(
      collection(db, 'clinic_slots'),
      where('clinicId', '==', matchedClinicId)
    )
    const snapSlots = await getDocs(qSlots)
    const bookedIsoSet = new Set()

    snapSlots.forEach(d => {
      const slotData = d.data()
      if (['scheduled', 'confirmed', 'arrived', 'in_consultation'].includes(slotData.status)) {
        if (slotData.appointmentAt && slotData.appointmentAt.startsWith(date)) {
          bookedIsoSet.add(slotData.appointmentAt)
        }
      }
    })

    // 5. Build Availability List (Privacy-Safe: Zero PII Exposed)
    const slots = generatedSlots.map(s => ({
      time: s.time,
      label: s.label,
      isoTimestamp: s.isoTimestamp,
      available: !bookedIsoSet.has(s.isoTimestamp)
    }))

    const availableCount = slots.filter(s => s.available).length

    return NextResponse.json({
      clinicName: clinic.name || 'Clinic',
      date,
      isOffDay: false,
      slotDurationMinutes: duration,
      operatingHours: `${opening} - ${closing}`,
      totalSlots: slots.length,
      availableSlots: availableCount,
      slots
    }, { headers: corsHeaders })
  } catch (err) {
    console.error('API slots query error:', err)
    return NextResponse.json({ error: 'Internal server error while querying slots.' }, { status: 500, headers: corsHeaders })
  }
}
