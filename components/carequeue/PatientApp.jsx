'use client'

import React, { useEffect, useRef, useState } from 'react'
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  addDoc,
  updateDoc,
  getDocs,
  serverTimestamp,
  limit
} from 'firebase/firestore'
import { db } from '../../lib/firebase'
import { generateNextToken, getTodayDateString } from '../../lib/db'
import { syncQueueMirror } from '../../lib/queueStatusSync'
import {
  getAppointmentConfirmationWhatsAppUrl,
  getLiveQueueTrackerWhatsAppUrl,
  buildAppointmentConfirmationMessage,
  dispatchAutomatedWhatsApp
} from '../../lib/whatsapp'
import { Icon } from './shared'
import PushNotificationPrompt from './PushNotificationPrompt'
import QueueJourneyStepper from './QueueJourneyStepper'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  formatTokenDisplay,
  suggestDepartmentFromReason
} from '../../lib/departments'

export default function PatientApp({ user, signOut, clinicSlug }) {
  const [reason, setReason] = useState('')
  const [patientName, setPatientName] = useState(user.full_name === 'New user' ? '' : user.full_name || '')
  const [selectedDepartmentId, setSelectedDepartmentId] = useState('general')
  const [entry, setEntry] = useState(null)
  const [queueMeta, setQueueMeta] = useState({ peopleAhead: 0, estimatedWait: 0 })
  const [visitHistory, setVisitHistory] = useState([])
  const [prescriptions, setPrescriptions] = useState([])
  const [selectedRx, setSelectedRx] = useState(null)
  const [message, setMessage] = useState('')
  const [notificationPermission, setNotificationPermission] = useState(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  )
  const [callAlert, setCallAlert] = useState('')
  const previousStatus = useRef(null)
  const [checkingQueue, setCheckingQueue] = useState(true)
  const [clinicSchedule, setClinicSchedule] = useState(null)
  const [appointmentDate, setAppointmentDate] = useState(() => new Date().toLocaleDateString('en-CA'))
  const [appointmentSlot, setAppointmentSlot] = useState('')
  const [appointmentReason, setAppointmentReason] = useState('')
  const [bookingAppointment, setBookingAppointment] = useState(false)
  const [patientAppointments, setPatientAppointments] = useState([])
  const [bookedAppointmentTimes, setBookedAppointmentTimes] = useState([])
  const [reschedulingAppointment, setReschedulingAppointment] = useState(null)

  const getDiagnosticGuideline = text => {
    const t = (text || '').toLowerCase()
    if (t.includes('usg') || t.includes('ultrasound') || t.includes('pelvic') || t.includes('anomaly')) {
      return {
        title: '💧 Hydration Guideline (Full Bladder Required)',
        text: 'For Pelvic/Obstetric USG, drink 4-5 glasses of water (approx 1 Litre) 1 hour prior to scan. Do not void urine before the scan.'
      }
    }
    if (t.includes('fasting') || t.includes('sugar') || t.includes('lipid') || t.includes('blood')) {
      return {
        title: '🥣 Fasting Guideline (Overnight Fasting)',
        text: '10 to 12 hours of strict fasting required. No food, tea, or milk in the morning. Plain water is permitted.'
      }
    }
    if (t.includes('ct') || t.includes('hsg') || t.includes('contrast')) {
      return {
        title: '☢️ Contrast & Procedure Guideline',
        text: '4 hours fasting mandatory. Please bring prior serum creatinine reports and wear comfortable clothing without metal zippers.'
      }
    }
    if (t.includes('ecg') || t.includes('tmt') || t.includes('echo') || t.includes('cardio')) {
      return {
        title: '❤️ Cardiology Test Preparation',
        text: 'Wear loose clothing and walking shoes. Avoid heavy oily meals 2 hours prior to testing.'
      }
    }
    return null
  }

  const triggerVibration = (type = 'called') => {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        if (type === 'called') {
          // Gentle triple pocket buzz (100% silent, no annoying chime)
          navigator.vibrate([350, 140, 350, 140, 500])
        } else {
          navigator.vibrate([180, 90, 180])
        }
      } catch {}
    }
  }

  // Realtime listeners for patient records
  useEffect(() => {
    if (!db || !user?.id) { setCheckingQueue(false); return }

    // 1. Listen to patient's queue entries
    const qQueue = query(
      collection(db, 'queue_entries'),
      where('patientId', '==', user.id)
    )

    const unsubQueue = onSnapshot(qQueue, async snapshot => {
      const all = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
      // Sort in-memory to avoid mandatory composite index errors
      all.sort((a, b) => {
        const timeA = a.checkedInAt?.toMillis ? a.checkedInAt.toMillis() : new Date(a.checkedInAt || 0).getTime()
        const timeB = b.checkedInAt?.toMillis ? b.checkedInAt.toMillis() : new Date(b.checkedInAt || 0).getTime()
        return timeB - timeA
      })

      const active = all.find(item => ['waiting', 'called', 'in_consultation'].includes(item.status)) || null
      setVisitHistory(all)
      setCheckingQueue(false)

      if (active?.status === 'called' && previousStatus.current && previousStatus.current !== 'called') {
        const targetRoom = active.calledChamber || active.assignedChamber || "the doctor's consultation room"
        const docName = active.calledByDoctorName ? ` with ${active.calledByDoctorName}` : ''
        const alert = `Your token has been called! Please proceed to ${targetRoom}${docName}.`
        setCallAlert(alert)
        triggerVibration('called')
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification('CareQueue: Your token is called', { body: alert, tag: `queue-${active.id}` })
        }
      }
      previousStatus.current = active?.status || null
      setEntry(active)

      // Fetch people ahead from zero-PII queue_status mirror
      if (active?.clinicId && active?.tokenNumber) {
        try {
          const todayStr = active.entryDate || getTodayDateString()
          const aheadQ = query(
            collection(db, 'queue_status'),
            where('clinicId', '==', active.clinicId)
          )
          const aheadSnap = await getDocs(aheadQ)
          const myDept = active.department
          let count = 0
          aheadSnap.forEach(docSnap => {
            const data = docSnap.data()
            if (data.entryDate && data.entryDate !== todayStr) return
            const isSameDept = !myDept || !data.department || data.department === myDept
            if (
              ['waiting', 'called', 'in_consultation'].includes(data.status) &&
              (data.tokenNumber || 0) < active.tokenNumber &&
              isSameDept
            ) {
              count++
            }
          })
          const delay = Number(clinicSchedule?.delayMinutes) || 0
          const waitMins = count * (clinicSchedule?.averageConsultationMinutes || 10) + delay
          setQueueMeta({ peopleAhead: count, estimatedWait: waitMins })
        } catch {}
      }
    }, err => {
      console.warn('Queue listener notice:', err.message)
      setCheckingQueue(false)
    })

    // 2. Listen to prescriptions
    const qRx = query(
      collection(db, 'prescriptions'),
      where('patientId', '==', user.id)
    )
    const unsubRx = onSnapshot(qRx, snapshot => {
      const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
      items.sort((a, b) => {
        const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime()
        const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime()
        return timeB - timeA
      })
      setPrescriptions(items)
    }, err => console.warn('Patient Rx listener notice:', err.message))

    // 3. Listen to appointments
    const qApts = query(
      collection(db, 'appointments'),
      where('patientId', '==', user.id)
    )
    const unsubApts = onSnapshot(qApts, snapshot => {
      const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
      items.sort((a, b) => new Date(a.appointmentAt || 0).getTime() - new Date(b.appointmentAt || 0).getTime())
      setPatientAppointments(items)
    }, err => console.warn('Patient Appointments listener notice:', err.message))

    return () => {
      unsubQueue()
      unsubRx()
      unsubApts()
    }
  }, [user.id])

  // Load clinic schedule for appointment booking
  useEffect(() => {
    if (!db) return
    const loadSchedule = async () => {
      try {
        let clinic = null
        if (clinicSlug) {
          const q = query(collection(db, 'clinics'), where('slug', '==', clinicSlug.toLowerCase().trim()), limit(1))
          const snap = await getDocs(q)
          if (!snap.empty) clinic = { id: snap.docs[0].id, ...snap.docs[0].data() }
        }
        if (!clinic) {
          const snap = await getDocs(query(collection(db, 'clinics'), limit(1)))
          if (!snap.empty) clinic = { id: snap.docs[0].id, ...snap.docs[0].data() }
        }
        setClinicSchedule(clinic)
      } catch (err) {
        setMessage(err.message)
      }
    }
    loadSchedule()
  }, [clinicSlug])

  // Load booked slots for selected appointment date
  useEffect(() => {
    if (!db || !clinicSchedule) return
    const loadBookedSlots = async () => {
      try {
        const start = `${appointmentDate}T00:00:00`
        const end = `${appointmentDate}T23:59:59`
        // Query privacy-safe clinic_slots collection (no patient names or phones)
        const q = query(
          collection(db, 'clinic_slots'),
          where('clinicId', '==', clinicSchedule.id)
        )
        const snap = await getDocs(q)
        const booked = []
        snap.forEach(d => {
          const data = d.data()
          if (['scheduled', 'confirmed'].includes(data.status) && data.appointmentAt >= start && data.appointmentAt <= end) {
            booked.push(new Date(data.appointmentAt).toTimeString().slice(0, 5))
          }
        })
        setBookedAppointmentTimes(booked)
      } catch (err) {
        console.warn('Booked slots fetch notice:', err.message)
      }
    }
    loadBookedSlots()
  }, [clinicSchedule, appointmentDate])

  const isSelectedDateOff = useMemo(() => {
    if (!clinicSchedule || !appointmentDate) return { isOff: false, reason: '' }
    const dateObj = new Date(`${appointmentDate}T00:00:00`)
    const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'long' })

    const weeklyOff = clinicSchedule.weeklyOffDays || []
    if (weeklyOff.includes(dayName)) {
      return { isOff: true, reason: `Weekly recurring off day (${dayName})` }
    }

    const offDates = clinicSchedule.offDates || []
    const match = offDates.find(d => (typeof d === 'string' ? d : d.date) === appointmentDate)
    if (match) {
      const reason = typeof match === 'object' && match.reason ? match.reason : 'Doctor scheduled leave'
      return { isOff: true, reason }
    }

    return { isOff: false, reason: '' }
  }, [clinicSchedule, appointmentDate])

  const availableSlots = (() => {
    if (isSelectedDateOff.isOff) return []
    const opening = clinicSchedule?.openingTime || clinicSchedule?.opening_time || '09:00'
    const closing = clinicSchedule?.closingTime || clinicSchedule?.closing_time || '17:00'
    const slots = []
    const [openHour, openMinute] = opening.slice(0, 5).split(':').map(Number)
    const [closeHour, closeMinute] = closing.slice(0, 5).split(':').map(Number)
    const duration = clinicSchedule?.slotDurationMinutes || clinicSchedule?.slot_duration_minutes || 30
    for (let minutes = openHour * 60 + openMinute; minutes + duration <= closeHour * 60 + closeMinute; minutes += duration) {
      slots.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`)
    }
    return slots.filter(slot => !bookedAppointmentTimes.includes(slot))
  })()

  const bookAppointment = async event => {
    event.preventDefault()
    if (!clinicSchedule || !appointmentSlot || !appointmentReason.trim()) {
      return setMessage('Choose an appointment slot and enter a reason.')
    }
    if (isSelectedDateOff.isOff) {
      return setMessage(`Cannot book on ${appointmentDate}: ${isSelectedDateOff.reason}. Please select an active clinic date.`)
    }
    const appointmentAt = `${appointmentDate}T${appointmentSlot}:00`
    if (new Date(appointmentAt) <= new Date()) return setMessage('Choose a future appointment time.')

    setBookingAppointment(true)
    try {
      const appointmentPayload = {
        clinicId: clinicSchedule.id,
        patientId: user.id,
        patientName: patientName.trim() || user.full_name || 'Patient',
        patientPhone: user.phone || null,
        appointmentAt,
        visitReason: appointmentReason.trim(),
        status: 'scheduled',
        createdBy: user.id,
        createdAt: serverTimestamp()
      }

      if (reschedulingAppointment) {
        await updateDoc(doc(db, 'appointments', reschedulingAppointment.id), {
          appointmentAt,
          visitReason: appointmentReason.trim()
        })
        setMessage(`Appointment rescheduled for ${new Date(appointmentAt).toLocaleString()}.`)
      } else {
        await addDoc(collection(db, 'appointments'), appointmentPayload)
        // Record slot time in privacy-safe clinic_slots without personal data
        try {
          const slotKey = `${clinicSchedule.id}_${appointmentAt.replace(/[:.]/g, '-')}`
          await setDoc(doc(db, 'clinic_slots', slotKey), {
            clinicId: clinicSchedule.id,
            appointmentAt,
            status: 'scheduled',
            createdAt: serverTimestamp()
          })
        } catch (e) {
          console.warn('Slot booking sync notice:', e.message)
        }
        setMessage(`Appointment requested for ${new Date(appointmentAt).toLocaleString()}.`)

        const patientPhone = appointmentPayload.patientPhone || user?.phone
        if (patientPhone) {
          const confMsg = buildAppointmentConfirmationMessage({
            patientName: appointmentPayload.patientName || user?.full_name || 'Patient',
            clinicName: clinicSchedule?.name || 'Clinic',
            appointmentTime: appointmentAt,
            visitReason: appointmentReason.trim(),
            clinicSlug: clinicSchedule?.slug || clinicSlug
          })
          dispatchAutomatedWhatsApp({ phone: patientPhone, message: confMsg }).catch(() => {})
        }
      }
      setAppointmentSlot('')
      setAppointmentReason('')
      setReschedulingAppointment(null)
    } catch (err) {
      setMessage(err?.message || 'Could not save appointment.')
    } finally {
      setBookingAppointment(false)
    }
  }

  const cancelAppointment = async appointment => {
    try {
      await updateDoc(doc(db, 'appointments', appointment.id), { status: 'cancelled' })
      setMessage('Appointment cancelled.')
    } catch (err) {
      setMessage(err?.message || 'Could not cancel appointment.')
    }
  }

  const startRescheduling = appointment => {
    const date = new Date(appointment.appointmentAt || appointment.appointment_at)
    setAppointmentDate(date.toISOString().slice(0, 10))
    setAppointmentSlot(date.toTimeString().slice(0, 5))
    setAppointmentReason(appointment.visitReason || appointment.visit_reason)
    setReschedulingAppointment(appointment)
    document.querySelector('.patient-booking')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const checkInFromAppointment = async appointment => {
    if (!db) return
    try {
      const clinicId = appointment.clinicId || appointment.clinic_id
      const aptDept = getDepartmentById(appointment.department || suggestDepartmentFromReason(appointment.visitReason || appointment.visit_reason)) || DEFAULT_DEPARTMENTS[0]
      const token = await generateNextToken(clinicId, aptDept.id)

      const entryPayload = {
        clinicId,
        patientId: user.id,
        patientName: appointment.patientName || appointment.patient_name || user.full_name,
        patientPhone: appointment.patientPhone || appointment.patient_phone || user.phone || null,
        visitReason: appointment.visitReason || appointment.visit_reason,
        department: aptDept.id,
        departmentName: aptDept.shortName,
        departmentPrefix: aptDept.prefix,
        departmentIcon: aptDept.icon,
        departmentColor: aptDept.color,
        departmentBg: aptDept.bg,
        departmentBorder: aptDept.border,
        tokenNumber: token,
        status: 'waiting',
        assignedDoctorId: appointment.doctorId || null,
        assignedDoctorName: appointment.doctorName || null,
        assignedChamber: appointment.chamber || aptDept.defaultChamber,
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp()
      }
      const newEntryRef = await addDoc(collection(db, 'queue_entries'), entryPayload)
      await syncQueueMirror(db, newEntryRef.id, entryPayload)

      await updateDoc(doc(db, 'appointments', appointment.id), {
        status: 'arrived',
        tokenNumber: token,
        queueEntryId: newEntryRef.id,
        arrivedAt: serverTimestamp()
      })

      setMessage(`Checked in successfully! You have received Token ${formatTokenDisplay(token, aptDept.prefix)}.`)
    } catch (err) {
      setMessage(err?.message || 'Check-in failed.')
    }
  }

  const enableNotifications = async () => {
    if (typeof Notification === 'undefined') return setMessage('Browser notifications are not supported on this device.')
    const permission = await Notification.requestPermission()
    setNotificationPermission(permission)
    setMessage(
      permission === 'granted'
        ? 'Notifications are enabled for your queue updates.'
        : 'Notifications were not enabled. You will still see alerts here.'
    )
  }

  const joinQueue = async e => {
    e.preventDefault()
    if (!reason.trim()) return
    if (!patientName.trim()) return setMessage('Enter your full name before joining the queue.')

    // Cooldown protection against spam clicking (30s)
    const lastCheckIn = typeof window !== 'undefined' ? localStorage.getItem('carequeue_patient_last_checkin_ts') : null
    if (lastCheckIn && Date.now() - Number(lastCheckIn) < 30000) {
      const waitSecs = Math.ceil((30000 - (Date.now() - Number(lastCheckIn))) / 1000)
      return setMessage(`Please wait ${waitSecs}s before requesting another token.`)
    }

    try {
      await setProfile(user.id, { full_name: patientName.trim() })

      let clinic = clinicSchedule
      if (!clinic) {
        const snap = await getDocs(query(collection(db, 'clinics'), limit(1)))
        if (!snap.empty) clinic = { id: snap.docs[0].id, ...snap.docs[0].data() }
      }
      if (!clinic) return setMessage('This clinic check-in link is not available.')

      const deptObj = getDepartmentById(selectedDepartmentId) || DEFAULT_DEPARTMENTS[0]
      const token = await generateNextToken(clinic.id, deptObj.id)

      const walkInPayload = {
        clinicId: clinic.id,
        patientId: user.id,
        patientName: patientName.trim() || user.full_name,
        patientPhone: user.phone || null,
        visitReason: reason.trim(),
        department: deptObj.id,
        departmentName: deptObj.shortName,
        departmentPrefix: deptObj.prefix,
        departmentIcon: deptObj.icon,
        departmentColor: deptObj.color,
        departmentBg: deptObj.bg,
        departmentBorder: deptObj.border,
        assignedChamber: deptObj.defaultChamber,
        tokenNumber: token,
        status: 'waiting',
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp(),
        source: 'patient_portal',
        consentRecord: {
          dpdpAgreed: true,
          consentedAt: new Date().toISOString(),
          noticeVersion: 'DPDP-2026.1',
          dataFiduciary: clinic?.name || 'Clinic',
          dataProcessor: 'CareQueue'
        }
      }
      const addedRef = await addDoc(collection(db, 'queue_entries'), walkInPayload)
      await syncQueueMirror(db, addedRef.id, walkInPayload)

      if (typeof window !== 'undefined') {
        localStorage.setItem('carequeue_patient_last_checkin_ts', Date.now().toString())
      }

      setMessage(`You are in the queue. Token A-${String(token).padStart(3, '0')} issued. We will notify you when called.`)
      setReason('')
    } catch (err) {
      setMessage(err?.message || 'Could not join queue.')
    }
  }

  // Today's appointment for quick check-in
  const todayDateStr = new Date().toDateString()
  const todayAppointment = patientAppointments.find(apt => {
    const aptTime = apt.appointmentAt || apt.appointment_at
    return ['scheduled', 'confirmed'].includes(apt.status) &&
      new Date(aptTime).toDateString() === todayDateStr
  })

  return (
    <div className="patient-page">
      <header className="patient-header">
        <div className="brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
        </div>
        <button className="back-button" onClick={signOut}>Sign out</button>
      </header>

      <main className="patient-main">
        <p className="eyebrow">{clinicSlug ? 'CLINIC CHECK-IN' : 'PATIENT PORTAL'}</p>
        <h1>Hello, {user.full_name || 'there'}</h1>
        <p className="patient-subtitle">Real-time queue tracking, appointments, and medical prescriptions.</p>

        {/* Doctor Live Status Notification Banner */}
        {clinicSchedule?.availabilityStatus && clinicSchedule.availabilityStatus !== 'available' && (
          <div style={{
            marginBottom: 20,
            padding: '12px 16px',
            borderRadius: 12,
            background: clinicSchedule.availabilityStatus === 'on_break' ? '#fffbeb' : '#fef2f2',
            border: `1px solid ${clinicSchedule.availabilityStatus === 'on_break' ? '#fde68a' : '#fecaca'}`,
            display: 'flex',
            alignItems: 'center',
            gap: 12
          }}>
            <span style={{ fontSize: 20 }}>{clinicSchedule.availabilityStatus === 'on_break' ? '☕' : '🚪'}</span>
            <div>
              <strong style={{ display: 'block', fontSize: 13, color: clinicSchedule.availabilityStatus === 'on_break' ? '#92400e' : '#991b1b' }}>
                {clinicSchedule.availabilityStatus === 'on_break' ? 'Doctor is currently on a short break' : 'Doctor is currently off-duty'}
              </strong>
              <span style={{ fontSize: 12, color: clinicSchedule.availabilityStatus === 'on_break' ? '#b45309' : '#b91c1c' }}>
                {clinicSchedule.availabilityNote ? `"${clinicSchedule.availabilityNote}". ` : ''}
                {clinicSchedule.availabilityStatus === 'on_break' ? 'Queue will resume shortly. Your queue position remains saved.' : 'Live consultations will resume during regular clinic hours.'}
              </span>
            </div>
          </div>
        )}

        {/* Live Doctor Delay Broadcast Banner */}
        {Number(clinicSchedule?.delayMinutes) > 0 && (
          <div style={{
            marginBottom: 20,
            padding: '14px 16px',
            borderRadius: 12,
            background: '#fffbeb',
            border: '1px solid #fde68a',
            color: '#78350f',
            display: 'flex',
            alignItems: 'flex-start',
            gap: 12
          }}>
            <span style={{ fontSize: 22 }}>⚠️</span>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <strong style={{ fontSize: 13, fontWeight: 700, textTransform: 'uppercase', color: '#92400e' }}>
                  Doctor Delayed by ~{clinicSchedule.delayMinutes} mins
                </strong>
                <span style={{ fontSize: 10, fontWeight: 700, background: '#fef3c7', color: '#b45309', padding: '2px 8px', borderRadius: 12, border: '1px solid #fde68a' }}>
                  Queue Active
                </span>
              </div>
              <p style={{ margin: '4px 0', fontSize: 12, fontWeight: 500, color: '#92400e' }}>
                "{clinicSchedule.delayReason || 'Doctor is attending to an urgent clinical situation. Thank you for your patience.'}"
              </p>
              <p style={{ margin: 0, fontSize: 11, color: '#b45309' }}>
                Your token is fully reserved. Estimated wait times have been updated automatically.
              </p>
            </div>
          </div>
        )}

        {callAlert && (
          <div className="call-alert" role="alert">
            <span className="radar-dot" />
            <div>
              <strong>Doctor is ready for you!</strong>
              <span>{callAlert}</span>
            </div>
            <button className="icon-button" onClick={() => setCallAlert('')} aria-label="Dismiss notification">
              <Icon name="close" size={16}/>
            </button>
          </div>
        )}

        {/* Quick Check-in Banner for today's appointment */}
        {todayAppointment && !entry && (
          <div className="quick-checkin-banner">
            <div>
              <span className="badge-today">TODAY'S APPOINTMENT</span>
              <h3>Ready for your appointment at {new Date(todayAppointment.appointmentAt || todayAppointment.appointment_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}?</h3>
              <p>Skip reception lines. Check in now to generate your queue token.</p>
            </div>
            <button className="button primary" onClick={() => checkInFromAppointment(todayAppointment)}>
              Check In Now <Icon name="arrow" size={16}/>
            </button>
          </div>
        )}

        {message && <div className="success-message">{message}</div>}

        {/* Live Token Status Card */}
        {entry ? (
          <section className="patient-status panel">
            <span className="status-label">YOUR LIVE TOKEN</span>
            {entry.departmentName && (
              <div style={{ marginBottom: 6 }}>
                <span style={{
                  background: entry.departmentBg || '#ecfdf5',
                  color: entry.departmentColor || '#059669',
                  border: `1px solid ${entry.departmentBorder || '#a7f3d0'}`,
                  padding: '2px 8px',
                  borderRadius: 20,
                  fontSize: 11,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4
                }}>
                  <span>{entry.departmentIcon || '🩺'}</span>
                  <span>{entry.departmentName}</span>
                </span>
              </div>
            )}
            <strong>{formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)}</strong>
            <span className={`queue-status ${entry.status === 'called' ? 'next' : entry.status === 'in_consultation' ? 'consulting' : entry.status === 'on_hold' ? 'on-hold' : ''}`}>
              {entry.status === 'called'
                ? 'Doctor is calling you now!'
                : entry.status === 'in_consultation'
                ? 'Consultation in progress'
                : entry.status === 'on_hold'
                ? '⏸ Turn temporarily on hold'
                : 'Waiting in queue'}
            </span>
            <small>Reason: {entry.visitReason || entry.visit_reason}</small>
            <small>
              {queueMeta.peopleAhead > 0
                ? `${queueMeta.peopleAhead} patient${queueMeta.peopleAhead === 1 ? '' : 's'} ahead · ~${queueMeta.estimatedWait} min wait`
                : entry.status === 'called'
                ? `Please proceed to ${entry.calledChamber || entry.assignedChamber || "the doctor's room"}${entry.calledByDoctorName ? ' (' + entry.calledByDoctorName + ')' : ''}`
                : 'You are next in line!'}
            </small>

            {(entry.calledChamber || entry.assignedChamber) && (
              <div style={{
                marginTop: 8,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 12px',
                borderRadius: 8,
                background: '#eff6ff',
                color: '#1d4ed8',
                fontSize: 12,
                fontWeight: 700,
                border: '1px solid #bfdbfe'
              }}>
                <span>🚪 {entry.calledChamber || entry.assignedChamber}</span>
                {entry.calledByDoctorName && <span>· {entry.calledByDoctorName}</span>}
              </div>
            )}

            {/* Interactive Visual Queue Journey & Stepper */}
            <div style={{ marginTop: 14 }}>
              <QueueJourneyStepper
                status={entry.status}
                tokenNumber={entry.tokenNumber || entry.token_number || 1}
                peopleAhead={queueMeta.peopleAhead}
                estimatedWait={queueMeta.estimatedWait}
                delayMinutes={Number(clinicSchedule?.delayMinutes) || 0}
                calledChamber={entry.calledChamber || entry.assignedChamber}
                doctorName={entry.calledByDoctorName}
                clinicName={clinicSchedule?.name || 'Clinic'}
                departmentName={entry.departmentName}
                departmentPrefix={entry.departmentPrefix}
                departmentIcon={entry.departmentIcon}
              />
            </div>

            {/* Diagnostics Clinical Transfer Notice */}
            {(entry.hasDiagnostics || entry.diagnosticRoom) && (
              <div style={{
                marginTop: 14,
                padding: '12px 14px',
                borderRadius: 12,
                background: '#f0fdf4',
                border: '1px solid #86efac',
                textAlign: 'left'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 18 }}>🔬</span>
                  <div>
                    <span style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', color: '#166534', letterSpacing: '0.05em' }}>
                      Clinical Routing · Diagnostic Stream
                    </span>
                    <strong style={{ display: 'block', fontSize: 14, color: '#064e3b' }}>
                      Proceed to {entry.diagnosticRoom || 'Scan Suite'}
                    </strong>
                  </div>
                </div>

                <div style={{ fontSize: 12, color: '#047857', marginTop: 6 }}>
                  Procedure: <strong>{entry.diagnosticTest || 'Diagnostic Scan'}</strong>
                </div>

                {entry.diagnosticInstructions && (
                  <div style={{
                    marginTop: 6,
                    padding: '8px 10px',
                    background: '#fffbeb',
                    borderRadius: 8,
                    fontSize: 11,
                    color: '#92400e',
                    border: '1px solid #fde68a',
                    lineHeight: '1.4'
                  }}>
                    ⚠️ <strong>Preparation Instructions:</strong> {entry.diagnosticInstructions}
                  </div>
                )}

                <div style={{ marginTop: 8 }}>
                  <span style={{
                    display: 'inline-block',
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: 12,
                    background: entry.diagnosticStatus === 'completed' ? '#dcfce7' : entry.diagnosticStatus === 'in_scan' ? '#e0f2fe' : '#fef3c7',
                    color: entry.diagnosticStatus === 'completed' ? '#166534' : entry.diagnosticStatus === 'in_scan' ? '#0369a1' : '#92400e'
                  }}>
                    {entry.diagnosticStatus === 'completed' ? '✅ Scan Completed' : entry.diagnosticStatus === 'in_scan' ? '▶️ In Scan Chamber' : '⏳ Waiting for Scan Room'}
                  </span>
                </div>
              </div>
            )}

            {/* Instant Web Push Lock-Screen Notification Activation */}
            <div style={{ marginTop: 14 }}>
              <PushNotificationPrompt
                clinicId={entry.clinicId || clinicSchedule?.id || clinicSlug}
                queueEntryId={entry.id}
                tokenNumber={entry.tokenNumber || entry.token_number || 1}
                patientId={user?.id}
                patientPhone={user?.phone || entry.patientPhone}
              />
            </div>

            <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
              <a
                href={getLiveQueueTrackerWhatsAppUrl({
                  patientName: user.full_name || 'Patient',
                  patientPhone: user.phone || '',
                  tokenNumber: entry.tokenNumber || entry.token_number || 1,
                  clinicName: clinicSchedule?.name || 'CareQueue Clinic',
                  clinicSlug: clinicSchedule?.slug || clinicSlug,
                  peopleAhead: queueMeta.peopleAhead,
                  chamber: entry.calledChamber || entry.assignedChamber
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="button secondary"
                style={{
                  background: '#25D366',
                  color: '#fff',
                  border: 'none',
                  fontSize: 12,
                  padding: '6px 12px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  textDecoration: 'none',
                  fontWeight: 600
                }}
              >
                <Icon name="whatsapp" size={14} />
                Share / Save Pass to WhatsApp
              </a>
              {notificationPermission !== 'granted' && (
                <button className="notification-button" type="button" onClick={enableNotifications} style={{ margin: 0 }}>
                  Enable device notifications
                </button>
              )}
            </div>
          </section>
        ) : (
          /* Join Queue Form */
          <section className="patient-checkin panel">
            <div className="panel-heading">
              <div>
                <h3>Self check-in</h3>
                <p>Join the live waiting list for today's walk-in consultations.</p>
              </div>
            </div>
            <form onSubmit={joinQueue}>
              <label>
                Your name
                <input
                  value={patientName}
                  onChange={e => setPatientName(e.target.value)}
                  placeholder="Full name"
                  required
                />
              </label>
              <label>
                Department / Specialty
                <select
                  value={selectedDepartmentId}
                  onChange={e => setSelectedDepartmentId(e.target.value)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4 }}
                >
                  {DEFAULT_DEPARTMENTS.map(dept => (
                    <option key={dept.id} value={dept.id}>
                      {dept.icon} {dept.name} ({dept.prefix})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Reason for visit
                <input
                  value={reason}
                  onChange={e => {
                    const val = e.target.value
                    setReason(val)
                    const auto = suggestDepartmentFromReason(val)
                    if (auto) setSelectedDepartmentId(auto.id)
                  }}
                  placeholder="E.g., Fever, Ultrasound USG, Fasting Blood Sugar"
                  required
                />
              </label>

              {/* Pre-arrival Guidelines Preview if Diagnostics typed */}
              {getDiagnosticGuideline(reason) && (
                <div style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#fefce8',
                  border: '1px solid #fde047',
                  color: '#854d0e',
                  fontSize: 11,
                  lineHeight: '1.4'
                }}>
                  <strong style={{ display: 'block', fontSize: 12, color: '#713f12', marginBottom: 2 }}>
                    {getDiagnosticGuideline(reason).title}
                  </strong>
                  <span>{getDiagnosticGuideline(reason).text}</span>
                </div>
              )}

              <button className="button primary" type="submit">
                Join live queue <Icon name="arrow" size={16}/>
              </button>
            </form>
          </section>
        )}

        {/* Appointment Booking Section */}
        <section className="patient-booking panel">
          <div className="panel-heading">
            <div>
              <h3>{reschedulingAppointment ? 'Reschedule appointment' : 'Schedule an appointment'}</h3>
              <p>Pick an available time slot with your doctor.</p>
            </div>
          </div>
          <form onSubmit={bookAppointment}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <label>
                Date
                <input
                  type="date"
                  value={appointmentDate}
                  min={new Date().toISOString().slice(0, 10)}
                  onChange={e => setAppointmentDate(e.target.value)}
                  required
                />
              </label>
              <label>
                Available slot
                <select
                  value={appointmentSlot}
                  onChange={e => setAppointmentSlot(e.target.value)}
                  disabled={isSelectedDateOff.isOff || availableSlots.length === 0}
                  required
                >
                  <option value="">{isSelectedDateOff.isOff ? 'Doctor unavailable' : 'Select time'}</option>
                  {availableSlots.map(slot => (
                    <option key={slot} value={slot}>{slot}</option>
                  ))}
                </select>
              </label>

              {isSelectedDateOff.isOff && (
                <div style={{
                  gridColumn: '1 / -1',
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: 8,
                  padding: '10px 14px',
                  color: '#991b1b',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8
                }}>
                  <span style={{ fontSize: 16 }}>🗓️</span>
                  <div>
                    <strong style={{ display: 'block', fontSize: 12 }}>Doctor is marked OFF on this date</strong>
                    <span>{isSelectedDateOff.reason}. No appointment slots are available. Please select another date.</span>
                  </div>
                </div>
              )}
            </div>

            <label style={{ marginTop: 10 }}>
              Visit reason
              <input
                value={appointmentReason}
                onChange={e => setAppointmentReason(e.target.value)}
                placeholder="E.g., Consultation, Pelvic Ultrasound, Fasting Blood Test"
                required
              />
            </label>

            {/* Quick Diagnostic Reason Chips */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4, marginBottom: 8 }}>
              {['Consultation', 'Pelvic USG', 'Anomaly Scan', 'CT Scan / HSG', 'ECG / Echo', 'Fasting Blood Sugar'].map(chip => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setAppointmentReason(chip)}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 12,
                    fontSize: 10,
                    fontWeight: 600,
                    border: '1px solid #cbd5e1',
                    background: appointmentReason === chip ? '#ecfdf5' : '#f8fafc',
                    color: appointmentReason === chip ? '#047857' : '#475569',
                    cursor: 'pointer'
                  }}
                >
                  {chip}
                </button>
              ))}
            </div>

            {/* Pre-arrival Guidelines Card */}
            {getDiagnosticGuideline(appointmentReason) && (
              <div style={{
                padding: '10px 14px',
                borderRadius: 10,
                background: '#fefce8',
                border: '1px solid #fde047',
                color: '#854d0e',
                fontSize: 11,
                lineHeight: '1.4',
                marginBottom: 10
              }}>
                <strong style={{ display: 'block', fontSize: 12, color: '#713f12', marginBottom: 2 }}>
                  {getDiagnosticGuideline(appointmentReason).title}
                </strong>
                <span>{getDiagnosticGuideline(appointmentReason).text}</span>
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button className="button primary" disabled={bookingAppointment}>
                {bookingAppointment ? 'Saving...' : reschedulingAppointment ? 'Update appointment' : 'Book slot'}
              </button>
              {reschedulingAppointment && (
                <button className="button secondary" type="button" onClick={() => setReschedulingAppointment(null)}>
                  Cancel
                </button>
              )}
            </div>
          </form>
        </section>

        {/* Upcoming Appointments List */}
        {patientAppointments.length > 0 && (
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>My appointments</h3>
                <p>Your upcoming and past bookings.</p>
              </div>
            </div>
            <div className="appointment-list">
              {patientAppointments.map(apt => (
                <div className="appointment-row" key={apt.id}>
                  <div>
                    <strong>{new Date(apt.appointmentAt || apt.appointment_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</strong>
                    <span style={{
                      marginLeft: 8,
                      background: apt.status === 'arrived' ? '#d1fae5' : apt.status === 'cancelled' ? '#fee2e2' : '#f1f5f9',
                      color: apt.status === 'arrived' ? '#065f46' : apt.status === 'cancelled' ? '#991b1b' : '#475569',
                      padding: '2px 8px',
                      borderRadius: 12,
                      fontSize: 10,
                      fontWeight: 600
                    }}>
                      {apt.status?.toUpperCase()}
                    </span>
                    <small>{apt.visitReason || apt.visit_reason}</small>
                  </div>
                  {['scheduled', 'confirmed'].includes(apt.status) && (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <a
                        href={getAppointmentConfirmationWhatsAppUrl({
                          patientName: user.full_name || 'Patient',
                          patientPhone: user.phone || '',
                          clinicName: clinicSchedule?.name || 'Clinic',
                          appointmentTime: apt.appointmentAt || apt.appointment_at,
                          visitReason: apt.visitReason || apt.visit_reason,
                          clinicSlug: clinicSchedule?.slug || clinicSlug
                        })}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="button secondary"
                        style={{
                          fontSize: 11,
                          padding: '4px 8px',
                          background: '#25D366',
                          color: '#fff',
                          border: 'none',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          textDecoration: 'none',
                          fontWeight: 600
                        }}
                        title="Save or Share to WhatsApp"
                      >
                        <Icon name="whatsapp" size={12} />
                        WhatsApp
                      </a>
                      <button className="button secondary" style={{ fontSize: 11, padding: '4px 8px' }} onClick={() => startRescheduling(apt)}>
                        Reschedule
                      </button>
                      <button className="button secondary" style={{ fontSize: 11, padding: '4px 8px', color: '#dc2626' }} onClick={() => cancelAppointment(apt)}>
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Prescriptions Section */}
        <section className="patient-records panel">
          <div className="panel-heading">
            <div>
              <h3>My prescriptions</h3>
              <p>Official digital prescriptions issued by your doctor.</p>
            </div>
          </div>
          {prescriptions.length ? prescriptions.map(rx => (
            <article className="prescription-item" key={rx.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <strong>{rx.diagnosis}</strong>
                <small>{new Date(rx.createdAt?.toMillis ? rx.createdAt.toMillis() : rx.createdAt || Date.now()).toLocaleDateString()}</small>
                <div style={{ marginTop: 4, color: '#475569', fontSize: 11 }}>
                  {rx.medicines?.map(m => m.name).filter(Boolean).join(', ')}
                </div>
              </div>
              <button className="button secondary" onClick={() => setSelectedRx(rx)}>
                View Rx Slip
              </button>
            </article>
          )) : (
            <div className="empty-state">Your shared prescriptions will appear here after your consultation.</div>
          )}
        </section>

        {/* Prescription Slip Modal */}
        {selectedRx && (
          <div className="modal-backdrop qr-modal-backdrop" onClick={() => setSelectedRx(null)}>
            <div className="prescription-slip" style={{ maxWidth: 520, width: '92%', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
              <div className="rx-header">
                <div>
                  <div className="rx-logo">care<span style={{ color: '#047857' }}>queue</span></div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginTop: 4 }}>
                    {selectedRx.clinicName || 'Clinic'}
                  </div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    Doctor: {selectedRx.doctorName || 'Attending Physician'}
                  </div>
                </div>
                <div className="rx-badge">℞</div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 11, paddingBottom: 12, borderBottom: '1px solid #e2e8f0' }}>
                <div><strong>Patient:</strong> {user.full_name || 'Patient'}</div>
                <div><strong>Date:</strong> {new Date(selectedRx.createdAt?.toMillis ? selectedRx.createdAt.toMillis() : selectedRx.createdAt || Date.now()).toLocaleDateString()}</div>
                <div style={{ gridColumn: '1 / -1' }}><strong>Diagnosis:</strong> {selectedRx.diagnosis}</div>
              </div>

              <h4 style={{ margin: '14px 0 6px', fontSize: 12, textTransform: 'uppercase', color: '#64748b' }}>Medications</h4>
              <table className="rx-medicines-table">
                <thead>
                  <tr>
                    <th>Medicine</th>
                    <th>Dosage &amp; Instructions</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRx.medicines?.map((med, idx) => (
                    <tr key={idx}>
                      <td style={{ fontWeight: 600 }}>{med.name || 'Medicine'}</td>
                      <td>{med.dosage || 'As directed'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {selectedRx.followUp && (
                <div style={{ background: '#f8fafc', padding: 10, borderRadius: 8, fontSize: 11, color: '#334155', marginTop: 10 }}>
                  <strong>Follow-up:</strong> {selectedRx.followUp}
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
                <button className="button secondary" onClick={() => window.print()}>
                  Print / Save PDF
                </button>
                <button className="button primary" onClick={() => setSelectedRx(null)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
