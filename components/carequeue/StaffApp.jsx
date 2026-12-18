'use client'

import React, { useEffect, useState, useMemo } from 'react'
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  getDoc,
  serverTimestamp,
  limit,
  runTransaction
} from 'firebase/firestore'
import {
  Calendar,
  CalendarDays,
  Clock,
  Phone,
  PhoneCall,
  User,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  Filter,
  Trash2,
  Plus,
  Check,
  X
} from 'lucide-react'
import { db } from '../../lib/firebase'
import { generateNextToken, setProfile, getTodayDateString } from '../../lib/db'
import { normalizeAccessCode, resolveClinicIdByAccessCode } from '../../lib/clinicSecretsSync'
import {
  getAppointmentConfirmationWhatsAppUrl,
  getTokenCalledWhatsAppUrl,
  getLiveQueuePassWhatsAppUrl,
  getAppointmentReminderWhatsAppUrl,
  buildTokenCalledMessage,
  buildLiveQueuePassMessage,
  buildAppointmentConfirmationMessage,
  dispatchAutomatedWhatsApp
} from '../../lib/whatsapp'
import { sendWebPushNotification } from '../../lib/webpush'
import { triggerProactiveQueueAlerts } from '../../lib/proximityAlert'
import { syncQueueMirror, syncQueueStatusUpdate } from '../../lib/queueStatusSync'
import { Icon, initials } from './shared'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  formatTokenDisplay,
  suggestDepartmentFromReason
} from '../../lib/departments'

function shiftDate(dateStr, days) {
  if (!dateStr) return dateStr
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  dt.setDate(dt.getDate() + days)
  const ny = dt.getFullYear()
  const nm = String(dt.getMonth() + 1).padStart(2, '0')
  const nd = String(dt.getDate()).padStart(2, '0')
  return `${ny}-${nm}-${nd}`
}

function formatFullDate(dateStr) {
  if (!dateStr) return ''
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })
}

export default function StaffApp({ user, signOut }) {
  const [clinic, setClinic] = useState(null)
  const [queue, setQueue] = useState([])
  const [reason, setReason] = useState('')
  const [walkInName, setWalkInName] = useState('')
  const [walkInPhone, setWalkInPhone] = useState('')
  const [message, setMessage] = useState('')
  const [clinicCode, setClinicCode] = useState('')
  const [appointments, setAppointments] = useState([])
  const [appointmentName, setAppointmentName] = useState('')
  const [appointmentPhone, setAppointmentPhone] = useState('')
  const [appointmentAt, setAppointmentAt] = useState('')
  const [appointmentReason, setAppointmentReason] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [queueTab, setQueueTab] = useState('all')
  const [departmentFilter, setDepartmentFilter] = useState('all')
  const [walkInDepartment, setWalkInDepartment] = useState('general')
  const [activeView, setActiveView] = useState('queue') // 'queue' | 'pharmacy' | 'diagnostics' | 'appointments'
  const [pharmacyTab, setPharmacyTab] = useState('pending') // 'pending' | 'dispensed'
  const [recentWhatsAppAction, setRecentWhatsAppAction] = useState(null)
  const [prescriptions, setPrescriptions] = useState([])
  const [selectedChamberRoute, setSelectedChamberRoute] = useState('') // '' (general pool) or chamberName

  // On-Call Appointments & Doctor Calendar State
  const [selectedCalendarDate, setSelectedCalendarDate] = useState(() => getTodayDateString())
  const [appointmentTab, setAppointmentTab] = useState('calendar') // 'calendar' | 'list'
  const [slotFilter, setSlotFilter] = useState('all') // 'all' | 'available' | 'booked' | 'on_call'
  const [showOnCallModal, setShowOnCallModal] = useState(false)
  const [onCallPatientName, setOnCallPatientName] = useState('')
  const [onCallPatientPhone, setOnCallPatientPhone] = useState('')
  const [onCallDate, setOnCallDate] = useState(() => getTodayDateString())
  const [onCallSlot, setOnCallSlot] = useState('')
  const [onCallReason, setOnCallReason] = useState('')
  const [onCallType, setOnCallType] = useState('on_call') // 'on_call' | 'urgent_on_call' | 'in_person'
  const [onCallChamber, setOnCallChamber] = useState('')
  const [bookingOnCall, setBookingOnCall] = useState(false)

  // Diagnostics Desk State
  const [diagnosticsOrders, setDiagnosticsOrders] = useState([])
  const [diagnosticsTab, setDiagnosticsTab] = useState('pending') // 'all' | 'pending' | 'in_scan' | 'completed'
  const [diagWalkInName, setDiagWalkInName] = useState('')
  const [diagWalkInPhone, setDiagWalkInPhone] = useState('')
  const [diagWalkInModality, setDiagWalkInModality] = useState('ultrasound')
  const [diagWalkInTest, setDiagWalkInTest] = useState('Pelvic USG')
  const [diagWalkInRoom, setDiagWalkInRoom] = useState('Ultrasound Room 2')
  const [diagWalkInPriority, setDiagWalkInPriority] = useState('routine')
  const [diagWalkInInstructions, setDiagWalkInInstructions] = useState('Full bladder required: Drink 4-5 glasses of water.')
  const [isAddingDiagWalkIn, setIsAddingDiagWalkIn] = useState(false)

  // Front Desk Queue Delay Broadcast State
  const [showDelayModal, setShowDelayModal] = useState(false)
  const [selectedDelayPreset, setSelectedDelayPreset] = useState(20)
  const [customDelayInput, setCustomDelayInput] = useState('')
  const [customDelayReasonInput, setCustomDelayReasonInput] = useState('')
  const [notifyPatientsPush, setNotifyPatientsPush] = useState(true)
  const [broadcastingDelay, setBroadcastingDelay] = useState(false)

  useEffect(() => {
    if (!db || !user?.id) return
    let unsubQueue = () => {}
    let unsubApts = () => {}
    let unsubRx = () => {}
    let unsubDiag = () => {}
    let unsubClinic = () => {}

    const initStaffWorkspace = async () => {
      try {
        let currentClinic = null

        // 0. Check direct clinicId assigned on staff profile by Clinic Admin
        if (user.clinicId) {
          const directDoc = await getDoc(doc(db, 'clinics', user.clinicId))
          if (directDoc.exists()) {
            currentClinic = { id: directDoc.id, ...directDoc.data() }
          }
        }

        // 1. If staff user has staff_code in profile, auto-join clinic via deterministic lookup
        const userStaffCode = user.staff_code || user.staffCode
        if (!currentClinic && userStaffCode) {
          const cleanAccessCode = normalizeAccessCode(userStaffCode)
          const matchedClinicId = await resolveClinicIdByAccessCode(db, cleanAccessCode)
          if (matchedClinicId) {
            const clinicDoc = await getDoc(doc(db, 'clinics', matchedClinicId))
            if (clinicDoc.exists()) {
              currentClinic = { id: clinicDoc.id, ...clinicDoc.data() }
              await setDoc(doc(db, 'clinic_staff', `${currentClinic.id}_${user.id}`), {
                clinicId: currentClinic.id,
                staffId: user.id,
                accessCode: cleanAccessCode,
                createdAt: serverTimestamp()
              })
            }
          }
        }

        // 2. Check clinic_staff memberships
        if (!currentClinic) {
          const staffQ = query(
            collection(db, 'clinic_staff'),
            where('staffId', '==', user.id),
            limit(1)
          )
          const staffSnap = await getDocs(staffQ)
          if (!staffSnap.empty) {
            const clinicId = staffSnap.docs[0].data().clinicId
            const clinicDoc = await getDoc(doc(db, 'clinics', clinicId))
            if (clinicDoc.exists()) {
              currentClinic = { id: clinicDoc.id, ...clinicDoc.data() }
            }
          }
        }

        if (!currentClinic) {
          setMessage('No clinic is currently assigned to this staff account. Please enter your clinic access code below.')
          return
        }

        setClinic(currentClinic)

        // 4. Realtime listener on clinic status
        unsubClinic = onSnapshot(doc(db, 'clinics', currentClinic.id), snap => {
          if (snap.exists()) {
            setClinic(prev => ({ ...prev, id: snap.id, ...snap.data() }))
          }
        }, err => console.warn('Staff Clinic listener notice:', err.message))

        // 5. Realtime listener on queue entries
        const qQueue = query(
          collection(db, 'queue_entries'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubQueue = onSnapshot(qQueue, snapshot => {
          const allEntries = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          allEntries.sort((a, b) => (a.tokenNumber || 0) - (b.tokenNumber || 0))
          const todayStr = getTodayDateString()
          setQueue(allEntries.filter(item => ['waiting', 'called', 'on_hold', 'in_consultation'].includes(item.status) && (!item.entryDate || item.entryDate === todayStr)))
        }, err => console.warn('Staff Queue listener notice:', err.message))

        // 6. Realtime listener on appointments
        const qApts = query(
          collection(db, 'appointments'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubApts = onSnapshot(qApts, snapshot => {
          const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          items.sort((a, b) => new Date(a.appointmentAt || 0).getTime() - new Date(b.appointmentAt || 0).getTime())
          setAppointments(items.filter(item => ['scheduled', 'confirmed'].includes(item.status)))
        }, err => console.warn('Staff Appointments listener notice:', err.message))

        // 7. Realtime listener on prescriptions for medicine dispensing
        const qRx = query(
          collection(db, 'prescriptions'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubRx = onSnapshot(qRx, snapshot => {
          const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          items.sort((a, b) => {
            const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime()
            const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime()
            return timeB - timeA
          })
          setPrescriptions(items)
        }, err => console.warn('Staff Prescriptions listener notice:', err.message))

        // 8. Realtime listener on diagnostics_orders
        const qDiag = query(
          collection(db, 'diagnostics_orders'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubDiag = onSnapshot(qDiag, snapshot => {
          const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          items.sort((a, b) => {
            const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime()
            const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime()
            return timeB - timeA
          })
          setDiagnosticsOrders(items)
        }, err => console.warn('Staff Diagnostics listener notice:', err.message))
      } catch (err) {
        setMessage(err?.message || 'Failed to initialize staff desk.')
      }
    }

    initStaffWorkspace()

    return () => {
      unsubQueue()
      unsubApts()
      unsubRx()
      unsubDiag()
      unsubClinic()
    }
  }, [user.id])

  const joinClinic = async event => {
    event.preventDefault()
    if (!clinicCode.trim()) return setMessage('Enter the clinic staff access code.')
    try {
      const cleanAccessCode = normalizeAccessCode(clinicCode)
      const matchedClinicId = await resolveClinicIdByAccessCode(db, cleanAccessCode)
      if (!matchedClinicId) return setMessage('Invalid staff access code. Please check with your clinic doctor.')

      const clinicDoc = await getDoc(doc(db, 'clinics', matchedClinicId))
      if (!clinicDoc.exists()) return setMessage('Clinic not found. Please contact your doctor.')

      const matchedClinic = { id: clinicDoc.id, ...clinicDoc.data() }
      await setDoc(doc(db, 'clinic_staff', `${matchedClinic.id}_${user.id}`), {
        clinicId: matchedClinic.id,
        staffId: user.id,
        accessCode: cleanAccessCode,
        createdAt: serverTimestamp()
      })

      setClinic(matchedClinic)
      setClinicCode('')
      setMessage(`Successfully joined ${matchedClinic.name}!`)
    } catch (err) {
      setMessage(`Could not join clinic: ${err.message}`)
    }
  }

  const updateStatus = async (entry, explicitStatus = null, targetChamber = null) => {
    if (!clinic || !db) return setMessage('Clinic is still loading.')
    const newStatus = explicitStatus || (['called', 'in_consultation'].includes(entry.status) ? 'completed' : 'called')
    const chamberToUse = targetChamber || entry.assignedChamber || entry.calledChamber || 'Chamber 1'
    try {
      const entryRef = doc(db, 'queue_entries', entry.id)
      if (newStatus === 'called') {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(entryRef)
          if (!snap.exists()) throw new Error('Patient record not found.')
          const current = snap.data()
          if (current.status !== 'waiting' && current.status !== 'on_hold') {
            const chamberDesc = current.calledChamber ? `Chamber ${current.calledChamber}` : 'another room'
            throw new Error(`Patient was already called to ${chamberDesc}`)
          }
          tx.update(entryRef, {
            status: 'called',
            calledAt: serverTimestamp(),
            calledChamber: chamberToUse
          })
        })
      } else if (newStatus === 'on_hold') {
        await updateDoc(entryRef, {
          status: 'on_hold',
          holdAt: serverTimestamp(),
          holdReason: 'Patient stepped away from waiting area'
        })
      } else if (newStatus === 'waiting') {
        await updateDoc(entryRef, {
          status: 'waiting'
        })
      } else {
        await updateDoc(entryRef, {
          status: newStatus,
          completedAt: serverTimestamp()
        })
      }

      syncQueueStatusUpdate(db, entry, {
        status: newStatus,
        ...(newStatus === 'called' ? { calledChamber: chamberToUse } : {})
      }).catch(() => {})

      if (newStatus === 'completed') {
        const qAppts = query(
          collection(db, 'appointments'),
          where('queueEntryId', '==', entry.id),
          limit(1)
        )
        const aptSnap = await getDocs(qAppts)
        if (!aptSnap.empty) {
          await updateDoc(doc(db, 'appointments', aptSnap.docs[0].id), { status: 'completed' })
        }
      }
      const patientDisplayName = entry.patientName || entry.patient_name || 'Patient'
      setMessage(
        newStatus === 'on_hold'
          ? `Token ${formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)} placed on hold.`
          : newStatus === 'waiting'
          ? `Token ${formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)} returned to waiting queue.`
          : newStatus === 'completed'
          ? `${patientDisplayName} visit completed.`
          : `${patientDisplayName} called to ${chamberToUse}.`
      )

      if (newStatus === 'called') {
        // 1. Dispatch Instant Web Push Notification (Lock-screen alert)
        sendWebPushNotification({
          clinicId: clinic?.id,
          queueEntryId: entry.id,
          tokenNumber: entry.tokenNumber || entry.token_number || 1,
          patientId: entry.patientId || entry.patient_id,
          title: `📳 Token ${formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)}: Please Step In!`,
          body: `Front desk has called you to 🚪 ${chamberToUse}. Please proceed inside immediately.`,
          url: `/check-in/${clinic?.slug || 'clinic'}`,
          tag: `token-called-${entry.id}`
        }).catch(err => console.warn('Web push dispatch error:', err))

        // 2. Dispatch WhatsApp alert if patient opted in
        const pPhone = entry.patientPhone || entry.patient_phone || entry.phone
        const whatsappAllowed = entry.consentRecord?.whatsappOptIn !== false
        if (pPhone && whatsappAllowed) {
          const callMsg = buildTokenCalledMessage({
            patientName: patientDisplayName,
            tokenNumber: entry.tokenNumber || entry.token_number || 1,
            departmentPrefix: entry.departmentPrefix,
            doctorName: entry.assignedDoctorName || 'Doctor',
            roomNumber: chamberToUse,
            clinicName: clinic?.name || 'Clinic'
          })
          dispatchAutomatedWhatsApp({ phone: pPhone, message: callMsg }).then(res => {
            if (res.automated) {
              setMessage(`${patientDisplayName} called to ${chamberToUse} · WhatsApp alert sent silently`)
            }
          }).catch(() => {})
        }
      }

      // 3. Proactive 2-Patients-Away Queue Alert (Department-isolated & atomic idempotent)
      triggerProactiveQueueAlerts({
        db,
        clinic,
        queueEntries: queue,
        updatedEntry: entry,
        newStatus,
        actorChamber: chamberToUse
      }).then(notified => {
        if (notified?.length) {
          const tokens = notified.map(n => `${n.tokenDisplay} (${n.aheadCount} ahead)`).join(', ')
          setMessage(`🔔 Proactive 2-away alert sent to ${tokens}`)
        }
      }).catch(() => {})
    } catch (err) {
      setMessage(`Could not update visit: ${err.message}`)
    }
  }

  const markNoShow = async entry => {
    if (!clinic || !db) return setMessage('Clinic is still loading.')
    try {
      await updateDoc(doc(db, 'queue_entries', entry.id), {
        status: 'cancelled',
        cancelledAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      })
      syncQueueStatusUpdate(db, entry, { status: 'cancelled' }).catch(() => {})
      setMessage(`${entry.patientName || entry.patient_name || 'Patient'} marked as no-show.`)
      triggerProactiveQueueAlerts({
        db,
        clinic,
        queueEntries: queue,
        updatedEntry: entry,
        newStatus: 'cancelled'
      }).catch(() => {})
    } catch (err) {
      setMessage(err.message)
    }
  }

  const addPatient = async e => {
    e.preventDefault()
    if (!walkInName.trim() || !walkInPhone.trim() || !reason.trim() || !clinic || !db) {
      return setMessage('Enter the patient name, phone number, and visit reason.')
    }

    try {
      let assignedDocId = null
      let assignedDocName = null
      let assignedChamber = null

      if (selectedChamberRoute) {
        if (clinic.activeChambers && clinic.activeChambers[selectedChamberRoute]) {
          const docInfo = clinic.activeChambers[selectedChamberRoute]
          assignedDocId = docInfo.doctorId || selectedChamberRoute
          assignedDocName = docInfo.doctorName || null
          assignedChamber = docInfo.chamber || null
        } else {
          assignedChamber = selectedChamberRoute
          const foundDoc = clinic.activeChambers && Object.values(clinic.activeChambers).find(
            info => info?.chamber === selectedChamberRoute
          )
          if (foundDoc) {
            assignedDocId = foundDoc.doctorId || null
            assignedDocName = foundDoc.doctorName || null
          }
        }
      }

      const deptObj = getDepartmentById(walkInDepartment) || DEFAULT_DEPARTMENTS[0]
      const generatedToken = await generateNextToken(clinic.id, deptObj.id)
      const walkInPayload = {
        clinicId: clinic.id,
        patientId: null,
        patientName: walkInName.trim(),
        patientPhone: walkInPhone.trim(),
        visitReason: reason.trim(),
        department: deptObj.id,
        departmentName: deptObj.shortName,
        departmentPrefix: deptObj.prefix,
        departmentIcon: deptObj.icon,
        departmentColor: deptObj.color,
        departmentBg: deptObj.bg,
        departmentBorder: deptObj.border,
        tokenNumber: generatedToken,
        status: 'waiting',
        assignedDoctorId: assignedDocId,
        assignedDoctorName: assignedDocName,
        assignedChamber: assignedChamber || deptObj.defaultChamber,
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp()
      }
      const addedRef = await addDoc(collection(db, 'queue_entries'), walkInPayload)
      await syncQueueMirror(db, addedRef.id, walkInPayload)

      const pName = walkInName.trim()
      const pPhone = walkInPhone.trim()

      if (pPhone) {
        const passMsg = buildLiveQueuePassMessage({
          patientName: pName,
          tokenNumber: generatedToken,
          departmentPrefix: deptObj.prefix,
          clinicName: clinic.name || 'Clinic',
          clinicSlug: clinic.slug,
          patientPhone: pPhone
        })
        const waUrl = getLiveQueuePassWhatsAppUrl({
          patientName: pName,
          patientPhone: pPhone,
          tokenNumber: generatedToken,
          departmentPrefix: deptObj.prefix,
          clinicName: clinic.name || 'Clinic',
          clinicSlug: clinic.slug
        })
        setRecentWhatsAppAction({
          type: 'walkin',
          url: waUrl,
          label: `Send Token ${formatTokenDisplay(generatedToken, deptObj.prefix)} to ${pName}`,
          phone: pPhone
        })
        dispatchAutomatedWhatsApp({ phone: pPhone, message: passMsg, fallbackUrl: waUrl }).then(res => {
          if (res.automated) {
            setMessage(`Token ${formatTokenDisplay(generatedToken, deptObj.prefix)} generated · WhatsApp sent silently to ${pPhone}`)
          }
        }).catch(() => {})
      }

      setReason('')
      setWalkInName('')
      setWalkInPhone('')
      setMessage(`Token ${formatTokenDisplay(generatedToken, deptObj.prefix)} generated${assignedChamber ? ` (Assigned to ${assignedChamber})` : ' (General OPD Pool)'}.`)
    } catch (err) {
      setMessage(err.message)
    }
  }

  const addAppointment = async e => {
    e.preventDefault()
    if (!clinic || !appointmentName.trim() || !appointmentAt || !appointmentReason.trim() || !db) {
      return setMessage('Enter the patient name, appointment time, and visit reason.')
    }

    try {
      const pName = appointmentName.trim()
      const pPhone = appointmentPhone.trim() || null

      await addDoc(collection(db, 'appointments'), {
        clinicId: clinic.id,
        patientName: pName,
        patientPhone: pPhone,
        patientId: null,
        appointmentAt: new Date(appointmentAt).toISOString(),
        visitReason: appointmentReason.trim(),
        status: 'scheduled',
        createdBy: user.id,
        createdAt: serverTimestamp()
      })

      if (pPhone) {
        const waUrl = getAppointmentConfirmationWhatsAppUrl({
          patientName: pName,
          patientPhone: pPhone,
          clinicName: clinic.name || 'Clinic',
          appointmentTime: appointmentAt,
          visitReason: appointmentReason.trim(),
          clinicSlug: clinic.slug
        })
        setRecentWhatsAppAction({
          type: 'appointment',
          url: waUrl,
          label: `Send Booking Confirmation to ${pName}`,
          phone: pPhone
        })
      }

      setAppointmentName('')
      setAppointmentPhone('')
      setAppointmentAt('')
      setAppointmentReason('')
      setMessage('Phone appointment added successfully.')
    } catch (err) {
      setMessage(err.message)
    }
  }

  const markAppointmentArrived = async appointment => {
    if (!clinic || !db) return
    try {
      const pPhone = appointment.patientPhone || appointment.patient_phone
      const pName = appointment.patientName || appointment.patient_name || 'Patient'
      const aptDept = getDepartmentById(appointment.department || suggestDepartmentFromReason(appointment.visitReason || appointment.visit_reason)) || DEFAULT_DEPARTMENTS[0]
      const generatedToken = await generateNextToken(clinic.id, aptDept.id)

      const aptEntryPayload = {
        clinicId: clinic.id,
        patientId: appointment.patientId || null,
        patientName: pName,
        patientPhone: pPhone || null,
        visitReason: appointment.visitReason || appointment.visit_reason,
        department: aptDept.id,
        departmentName: aptDept.shortName,
        departmentPrefix: aptDept.prefix,
        departmentIcon: aptDept.icon,
        departmentColor: aptDept.color,
        departmentBg: aptDept.bg,
        departmentBorder: aptDept.border,
        tokenNumber: generatedToken,
        status: 'waiting',
        assignedDoctorId: appointment.doctorId || null,
        assignedDoctorName: appointment.doctorName || null,
        assignedChamber: appointment.chamber || aptDept.defaultChamber,
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp()
      }
      const newEntryRef = await addDoc(collection(db, 'queue_entries'), aptEntryPayload)
      await syncQueueMirror(db, newEntryRef.id, aptEntryPayload)

      await updateDoc(doc(db, 'appointments', appointment.id), {
        status: 'arrived',
        queueEntryId: newEntryRef.id
      })

      if (pPhone) {
        const passMsg = buildLiveQueuePassMessage({
          patientName: pName,
          tokenNumber: generatedToken,
          departmentPrefix: aptDept.prefix,
          clinicName: clinic.name || 'Clinic',
          clinicSlug: clinic.slug,
          patientPhone: pPhone
        })
        const waUrl = getLiveQueuePassWhatsAppUrl({
          patientName: pName,
          patientPhone: pPhone,
          tokenNumber: generatedToken,
          departmentPrefix: aptDept.prefix,
          clinicName: clinic.name || 'Clinic',
          clinicSlug: clinic.slug
        })
        setRecentWhatsAppAction({
          type: 'walkin',
          url: waUrl,
          label: `Send Live Queue Pass (Token ${formatTokenDisplay(generatedToken, aptDept.prefix)}) to ${pName}`,
          phone: pPhone
        })
        dispatchAutomatedWhatsApp({ phone: pPhone, message: passMsg, fallbackUrl: waUrl }).then(res => {
          if (res.automated) {
            setMessage(`${pName} checked in · Token ${formatTokenDisplay(generatedToken, aptDept.prefix)} sent silently via WhatsApp`)
          }
        }).catch(() => {})
      }

      setMessage(`${pName} added to the queue with token ${formatTokenDisplay(generatedToken, aptDept.prefix)}.`)
    } catch (err) {
      setMessage(`Could not add appointment to queue: ${err.message}`)
    }
  }

  const confirmAppointment = async appointment => {
    if (!db) return
    try {
      await updateDoc(doc(db, 'appointments', appointment.id), { status: 'confirmed' })
      setMessage(`${appointment.patientName || appointment.patient_name}'s appointment confirmed.`)
    } catch (err) {
      setMessage(err.message)
    }
  }

  const updateRxStatus = async (rxId, newStatus) => {
    if (!db || !rxId) return
    try {
      await updateDoc(doc(db, 'prescriptions', rxId), {
        dispensingStatus: newStatus,
        dispensedAt: newStatus === 'dispensed' ? serverTimestamp() : null
      })
      setMessage(`Prescription marked as ${newStatus}.`)
    } catch (err) {
      setMessage(`Failed to update medicine status: ${err.message}`)
    }
  }

  const updateDiagnosticStatus = async (order, newStatus) => {
    if (!db || !order?.id) return
    try {
      await updateDoc(doc(db, 'diagnostics_orders', order.id), {
        status: newStatus,
        ...(newStatus === 'in_scan' ? { scanStartedAt: serverTimestamp() } : {}),
        ...(newStatus === 'completed' ? { scanCompletedAt: serverTimestamp() } : {})
      })

      if (order.queueEntryId) {
        await updateDoc(doc(db, 'queue_entries', order.queueEntryId), {
          diagnosticStatus: newStatus,
          ...(newStatus === 'completed' ? { diagnosticCompletedAt: serverTimestamp() } : {})
        })
      }

      setMessage(`Diagnostic Token ${order.formattedToken || order.tokenNumber} marked as ${newStatus.replace('_', ' ')}.`)
    } catch (err) {
      setMessage(`Failed to update diagnostic status: ${err.message}`)
    }
  }

  const addWalkInDiagnostic = async e => {
    e.preventDefault()
    if (!diagWalkInName.trim()) return setMessage('Please enter patient name.')
    if (!clinic?.id) return setMessage('Clinic is not loaded yet.')

    setIsAddingDiagWalkIn(true)
    try {
      const nextToken = await generateNextToken(clinic.id, 'diagnostics')
      const formattedToken = 'A-' + String(nextToken).padStart(3, '0')

      const diagQueuePayload = {
        clinicId: clinic.id,
        patientName: diagWalkInName.trim(),
        patientPhone: diagWalkInPhone.trim() || null,
        visitReason: `Diagnostics: ${diagWalkInTest}`,
        tokenNumber: nextToken,
        status: 'waiting',
        hasDiagnostics: true,
        diagnosticStatus: 'pending',
        diagnosticCategory: diagWalkInModality,
        diagnosticTest: diagWalkInTest,
        diagnosticRoom: diagWalkInRoom,
        diagnosticInstructions: diagWalkInInstructions,
        diagnosticPriority: diagWalkInPriority,
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp(),
        source: 'reception_diagnostics'
      }
      const qRef = await addDoc(collection(db, 'queue_entries'), diagQueuePayload)
      await syncQueueMirror(db, qRef.id, diagQueuePayload)

      await addDoc(collection(db, 'diagnostics_orders'), {
        clinicId: clinic.id,
        clinicName: clinic.name || 'Clinic',
        doctorId: null,
        doctorName: 'Reception Walk-In',
        patientId: null,
        patientName: diagWalkInName.trim(),
        patientPhone: diagWalkInPhone.trim() || '',
        tokenNumber: nextToken,
        formattedToken: formattedToken,
        queueEntryId: qRef.id,
        testCategory: diagWalkInModality,
        testName: diagWalkInTest,
        roomName: diagWalkInRoom,
        priority: diagWalkInPriority,
        instructions: diagWalkInInstructions,
        status: 'pending',
        createdAt: serverTimestamp()
      })

      setMessage(`Diagnostic walk-in Token ${formattedToken} generated & queued!`)
      setDiagWalkInName('')
      setDiagWalkInPhone('')
    } catch (err) {
      setMessage(`Error adding diagnostic walk-in: ${err.message}`)
    } finally {
      setIsAddingDiagWalkIn(false)
    }
  }

  const pendingRxCount = prescriptions.filter(rx => rx.dispensingStatus !== 'dispensed').length
  const pendingDiagCount = diagnosticsOrders.filter(d => d.status === 'pending').length
  const inScanCount = diagnosticsOrders.filter(d => d.status === 'in_scan').length
  const completedDiagCount = diagnosticsOrders.filter(d => d.status === 'completed').length

  const filteredDiagnostics = diagnosticsOrders.filter(order => {
    const name = (order.patientName || '').toLowerCase()
    const token = String(order.tokenNumber || order.formattedToken || '')
    const test = (order.testName || '').toLowerCase()
    const room = (order.roomName || '').toLowerCase()
    const matchesSearch = !searchTerm.trim() ||
      name.includes(searchTerm.toLowerCase()) ||
      token.includes(searchTerm.toLowerCase()) ||
      test.includes(searchTerm.toLowerCase()) ||
      room.includes(searchTerm.toLowerCase())

    const matchesTab = diagnosticsTab === 'all' || order.status === diagnosticsTab
    return matchesSearch && matchesTab
  })

  const filteredPrescriptions = prescriptions.filter(rx => {
    const name = (rx.patientName || '').toLowerCase()
    const token = String(rx.tokenNumber || '')
    const medNames = (rx.medicines || []).map(m => (m.name || '').toLowerCase()).join(' ')
    const matchesSearch = !searchTerm.trim() || name.includes(searchTerm.toLowerCase()) || token.includes(searchTerm) || medNames.includes(searchTerm.toLowerCase())
    const isDispensed = rx.dispensingStatus === 'dispensed'
    const matchesTab = pharmacyTab === 'all' || (pharmacyTab === 'pending' ? !isDispensed : isDispensed)
    return matchesSearch && matchesTab
  })

  const filteredQueue = queue.filter(patient => {
    const name = (patient.patientName || patient.patient_name || '').toLowerCase()
    const phone = (patient.patientPhone || patient.patient_phone || '').toLowerCase()
    const token = String(patient.tokenNumber || patient.token_number || '')
    const matchesSearch = !searchTerm.trim() || name.includes(searchTerm.toLowerCase()) || phone.includes(searchTerm.toLowerCase()) || token.includes(searchTerm)
    const matchesTab = queueTab === 'all' || patient.status === queueTab
    const matchesDept = departmentFilter === 'all' || patient.department === departmentFilter
    return matchesSearch && matchesTab && matchesDept
  })

  // ==========================================
  // ON-CALL APPOINTMENTS & DOCTOR CALENDAR LOGIC
  // ==========================================

  // 1. Generate all standard clinic slots for the day based on clinic hours & slot duration
  const allDaySlots = useMemo(() => {
    const opening = clinic?.openingTime || '09:00'
    const closing = clinic?.closingTime || '17:00'
    const duration = clinic?.slotDurationMinutes || 30
    const [openH, openM] = opening.slice(0, 5).split(':').map(Number)
    const [closeH, closeM] = closing.slice(0, 5).split(':').map(Number)
    const slots = []
    for (let minutes = openH * 60 + openM; minutes + duration <= closeH * 60 + closeM; minutes += duration) {
      const startHour = String(Math.floor(minutes / 60)).padStart(2, '0')
      const startMinute = String(minutes % 60).padStart(2, '0')
      const endTotal = minutes + duration
      const endHour = String(Math.floor(endTotal / 60)).padStart(2, '0')
      const endMinute = String(endTotal % 60).padStart(2, '0')
      const timeKey = `${startHour}:${startMinute}`
      slots.push({
        timeKey,
        label: `${startHour}:${startMinute} - ${endHour}:${endMinute}`,
        startHour,
        startMinute,
        endHour,
        endMinute
      })
    }
    return slots
  }, [clinic])

  // 2. Filter active appointments on selected calendar date
  const dayAppointments = useMemo(() => {
    return appointments.filter(apt => {
      const aptDate = apt.appointmentAt?.slice(0, 10) || (apt.appointment_at ? new Date(apt.appointment_at).toISOString().slice(0, 10) : '')
      return aptDate === selectedCalendarDate && apt.status !== 'cancelled'
    })
  }, [appointments, selectedCalendarDate])

  // 3. Match slots with booked appointments
  const slotListWithStatus = useMemo(() => {
    return allDaySlots.map(slot => {
      const bookedApt = dayAppointments.find(apt => {
        const aptTime = apt.appointmentAt ? new Date(apt.appointmentAt).toTimeString().slice(0, 5) : (apt.appointment_at ? new Date(apt.appointment_at).toTimeString().slice(0, 5) : '')
        return aptTime === slot.timeKey || apt.slotTimeFrame?.startsWith(slot.timeKey)
      })

      const isBooked = Boolean(bookedApt)
      const isOnCall = bookedApt?.source === 'on_call' || bookedApt?.type === 'on_call'

      return {
        ...slot,
        isBooked,
        isOnCall,
        appointment: bookedApt || null
      }
    })
  }, [allDaySlots, dayAppointments])

  // 4. Calculate metrics
  const totalSlotsCount = slotListWithStatus.length
  const bookedSlotsCount = slotListWithStatus.filter(s => s.isBooked).length
  const availableSlotsCount = totalSlotsCount - bookedSlotsCount
  const onCallSlotsCount = slotListWithStatus.filter(s => s.isOnCall).length

  // 5. Check if selected date is off
  const selectedDateOffInfo = useMemo(() => {
    if (!clinic || !selectedCalendarDate) return { isOff: false, reason: '' }
    const offList = clinic.offDates || []
    const match = offList.find(d => (typeof d === 'string' ? d : d.date) === selectedCalendarDate)
    if (!match) return { isOff: false, reason: '' }
    return {
      isOff: true,
      reason: typeof match === 'object' ? match.reason || 'Clinic / Doctor Off Day' : 'Clinic / Doctor Off Day'
    }
  }, [clinic, selectedCalendarDate])

  // 6. Filtered slots according to active filter pill
  const displayedSlots = useMemo(() => {
    if (slotFilter === 'available') return slotListWithStatus.filter(s => !s.isBooked)
    if (slotFilter === 'booked') return slotListWithStatus.filter(s => s.isBooked)
    if (slotFilter === 'on_call') return slotListWithStatus.filter(s => s.isOnCall)
    return slotListWithStatus
  }, [slotListWithStatus, slotFilter])

  const openOnCallModalForSlot = slotTimeKey => {
    setOnCallDate(selectedCalendarDate)
    setOnCallSlot(slotTimeKey || (allDaySlots[0]?.timeKey || '09:00'))
    setShowOnCallModal(true)
  }

  const bookOnCallAppointment = async e => {
    if (e) e.preventDefault()
    if (!clinic || !db) return
    if (!onCallPatientName.trim()) {
      return setMessage('Please enter the patient name.')
    }
    if (!onCallDate || !onCallSlot) {
      return setMessage('Please select an appointment date and slot.')
    }

    const appointmentAtStr = `${onCallDate}T${onCallSlot}:00`
    setBookingOnCall(true)

    try {
      const pName = onCallPatientName.trim()
      const pPhone = onCallPatientPhone.trim() || null
      const duration = clinic.slotDurationMinutes || 30

      const [h, m] = onCallSlot.split(':').map(Number)
      const totalMin = h * 60 + m + duration
      const endH = String(Math.floor(totalMin / 60)).padStart(2, '0')
      const endM = String(totalMin % 60).padStart(2, '0')
      const slotTimeFrame = `${onCallSlot} - ${endH}:${endM}`

      let matchedDoctorId = null
      let matchedDoctorName = null
      if (onCallChamber && clinic.activeChambers) {
        const found = Object.entries(clinic.activeChambers).find(([dId, info]) => info?.chamber === onCallChamber)
        if (found) {
          matchedDoctorId = found[0]
          matchedDoctorName = found[1]?.doctorName || 'Doctor'
        }
      }

      const appointmentPayload = {
        clinicId: clinic.id,
        clinicName: clinic.name || 'Clinic',
        patientName: pName,
        patientPhone: pPhone,
        patientId: null,
        appointmentAt: appointmentAtStr,
        slotTimeFrame,
        visitReason: onCallReason.trim() || 'On-call telephonic consultation',
        status: 'scheduled',
        source: 'on_call',
        type: onCallType || 'on_call',
        chamber: onCallChamber || 'General OPD',
        doctorId: matchedDoctorId,
        doctorName: matchedDoctorName,
        createdBy: user?.id || null,
        createdByName: user?.full_name || 'Front Desk Staff',
        createdAt: serverTimestamp()
      }

      const newAptRef = await addDoc(collection(db, 'appointments'), appointmentPayload)

      try {
        const slotKey = `${clinic.id}_${appointmentAtStr.replace(/[:.]/g, '-')}`
        await setDoc(doc(db, 'clinic_slots', slotKey), {
          clinicId: clinic.id,
          appointmentAt: appointmentAtStr,
          status: 'scheduled',
          chamber: onCallChamber || 'General OPD',
          source: 'on_call',
          createdAt: serverTimestamp()
        })
      } catch (err) {
        console.warn('clinic_slots sync notice:', err.message)
      }

      if (cleanPhone) {
        try {
          const checkInKey = `${clinic.id}_${cleanPhone.slice(-10)}_${appointmentAtStr.slice(0, 10)}`
          await setDoc(doc(db, 'appointment_checkins', checkInKey), {
            clinicId: clinic.id,
            appointmentId: newAptRef.id,
            patientName: pName,
            patientPhone: cleanPhone,
            appointmentAt: appointmentAtStr,
            visitReason: pReason || 'On-call Appointment',
            doctorName: onCallChamber || null,
            status: 'scheduled',
            tokenNumber: null,
            queueEntryId: null,
            createdAt: serverTimestamp()
          })
        } catch (checkInErr) {
          console.warn('appointment_checkins sync notice:', checkInErr.message)
        }
      }

      if (pPhone) {
        const waUrl = getAppointmentConfirmationWhatsAppUrl({
          patientName: pName,
          patientPhone: pPhone,
          clinicName: clinic.name || 'Clinic',
          appointmentTime: appointmentAtStr,
          visitReason: onCallReason.trim() || 'On-call telephonic consultation',
          clinicSlug: clinic.slug
        })
        setRecentWhatsAppAction({
          type: 'appointment',
          url: waUrl,
          label: `Send Booking Confirmation to ${pName}`,
          phone: pPhone
        })
      }

      setMessage(`On-call appointment booked for ${pName} at ${onCallSlot}`)
      setOnCallPatientName('')
      setOnCallPatientPhone('')
      setOnCallReason('')
      setShowOnCallModal(false)
      setTimeout(() => setMessage(''), 3500)
    } catch (err) {
      setMessage(err?.message || 'Failed to book on-call appointment')
    } finally {
      setBookingOnCall(false)
    }
  }

  const cancelClinicAppointment = async (appointmentId, appointmentAtVal) => {
    if (!clinic || !db) return
    const proceed = window.confirm('Are you sure you want to cancel this appointment and free the slot?')
    if (!proceed) return
    try {
      await updateDoc(doc(db, 'appointments', appointmentId), {
        status: 'cancelled',
        cancelledAt: serverTimestamp()
      })
      if (appointmentAtVal) {
        try {
          const slotKey = `${clinic.id}_${appointmentAtVal.replace(/[:.]/g, '-')}`
          await deleteDoc(doc(db, 'clinic_slots', slotKey))
        } catch {}
      }
      setMessage('Appointment cancelled and slot freed.')
      setTimeout(() => setMessage(''), 3000)
    } catch (err) {
      setMessage(err?.message || 'Failed to cancel appointment')
    }
  }

  // Front desk broadcast or update delay
  const handleBroadcastDelay = async (minutesToSet, reasonToSet) => {
    if (!clinic || !db) return
    const mins = Number(minutesToSet) || 0
    const reasonText = reasonToSet || 'Doctor is attending to an urgent matter.'
    setBroadcastingDelay(true)

    try {
      await updateDoc(doc(db, 'clinics', clinic.id), {
        delayMinutes: mins,
        delayReason: mins > 0 ? reasonText : '',
        delayActive: mins > 0,
        delayUpdatedAt: serverTimestamp(),
        delayBroadcastBy: user?.full_name || 'Front Desk Staff'
      })

      setClinic(prev => ({
        ...prev,
        delayMinutes: mins,
        delayReason: mins > 0 ? reasonText : '',
        delayActive: mins > 0
      }))

      if (mins > 0 && notifyPatientsPush) {
        sendWebPushNotification({
          clinicId: clinic.id,
          title: `⚠️ Doctor Delayed (~${mins} mins)`,
          body: `${reasonText} Queue spot is reserved.`,
          tag: 'doctor-delay',
          url: `/queue/${clinic.slug || 'clinic'}`
        }).catch(e => console.warn('Push delay notice:', e.message))
      }

      setShowDelayModal(false)
      setMessage(mins > 0 ? `📢 Delay broadcasted (+${mins} mins) to all patient passes!` : '🟢 Delay cleared. Back on schedule!')
      setTimeout(() => setMessage(''), 4000)
    } catch (err) {
      setMessage(err?.message || 'Failed to update delay')
    } finally {
      setBroadcastingDelay(false)
    }
  }

  const handleClearDelay = async () => {
    await handleBroadcastDelay(0, '')
  }

  return (
    <div className="staff-page">
      <header className="staff-header">
        <div className="brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
          <span className="badge">FRONT DESK</span>
        </div>
        <div className="header-actions">
          {clinic?.availabilityStatus && (
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 20,
              fontSize: 11,
              fontWeight: 600,
              background: clinic.availabilityStatus === 'available' ? '#dcfce7' : clinic.availabilityStatus === 'on_break' ? '#fef3c7' : '#fee2e2',
              color: clinic.availabilityStatus === 'available' ? '#166534' : clinic.availabilityStatus === 'on_break' ? '#92400e' : '#991b1b',
              border: '1px solid currentColor'
            }}>
              <span style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: clinic.availabilityStatus === 'available' ? '#22c55e' : clinic.availabilityStatus === 'on_break' ? '#f59e0b' : '#ef4444'
              }}></span>
              Dr: {clinic.availabilityStatus === 'available' ? 'Available' : clinic.availabilityStatus === 'on_break' ? 'On Break' : 'Off-Duty'}
              {clinic.availabilityNote ? ` · "${clinic.availabilityNote}"` : ''}
            </span>
          )}
          {/* Quick Queue Delay Button for Front Desk */}
          <div
            onClick={() => setShowDelayModal(true)}
            title="Set or adjust doctor delay for waiting patients"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 20,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              background: (Number(clinic?.delayMinutes) > 0) ? '#fef3c7' : '#f8fafc',
              color: (Number(clinic?.delayMinutes) > 0) ? '#92400e' : '#475569',
              border: `1px solid ${(Number(clinic?.delayMinutes) > 0) ? '#fde68a' : '#cbd5e1'}`,
              transition: 'all 0.15s ease'
            }}
          >
            <span>{Number(clinic?.delayMinutes) > 0 ? '⚠️' : '⏱️'}</span>
            <span>{Number(clinic?.delayMinutes) > 0 ? `Delayed +${clinic.delayMinutes}m` : 'Set Delay'}</span>
          </div>
          <span className="clinic-badge">{clinic?.name || 'Reception'} · Staff Active</span>
          <button className="back-button" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <main className="staff-main">
        {message && <div className="success-message">{message}</div>}

        {/* Live Doctor Delay Active Banner */}
        {Number(clinic?.delayMinutes) > 0 && (
          <div style={{
            marginBottom: 20,
            padding: '12px 18px',
            borderRadius: 14,
            background: '#fffbeb',
            border: '1px solid #fde68a',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ fontSize: 22 }}>⚠️</span>
              <div>
                <strong style={{ fontSize: 13, color: '#92400e', display: 'block' }}>
                  Doctor Delay Active: +{clinic.delayMinutes} mins
                </strong>
                <span style={{ fontSize: 12, color: '#b45309' }}>
                  "{clinic.delayReason || 'Attending urgent matter'}" · Broadcasted to all patient devices &amp; wait times adjusted
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={() => setShowDelayModal(true)}
                className="button secondary"
                style={{ padding: '6px 14px', fontSize: 11 }}
              >
                Adjust Delay
              </button>
              <button
                type="button"
                onClick={handleClearDelay}
                className="button primary"
                style={{ padding: '6px 14px', fontSize: 11, background: '#16a34a', borderColor: '#16a34a' }}
              >
                Clear Delay (On Time)
              </button>
            </div>
          </div>
        )}

        {recentWhatsAppAction && (
          <div style={{
            background: '#ecfdf5',
            border: '1px solid #6ee7b7',
            borderRadius: 12,
            padding: '10px 14px',
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 18 }}>💬</span>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#065f46' }}>
                {recentWhatsAppAction.label} ({recentWhatsAppAction.phone})
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <a
                href={recentWhatsAppAction.url}
                target="_blank"
                rel="noopener noreferrer"
                className="button primary"
                style={{
                  background: '#25D366',
                  borderColor: '#16a34a',
                  color: '#fff',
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
                Open WhatsApp
              </a>
              <button
                type="button"
                className="button secondary"
                style={{ fontSize: 11, padding: '5px 8px' }}
                onClick={() => setRecentWhatsAppAction(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {!clinic && (
          <section className="panel" style={{ maxWidth: 500, margin: '20px auto' }}>
            <h3>Join Clinic Workspace</h3>
            <p>Enter the access code provided by your clinic doctor.</p>
            <form onSubmit={joinClinic} style={{ marginTop: 12 }}>
              <input
                value={clinicCode}
                onChange={e => setClinicCode(e.target.value.toUpperCase())}
                placeholder="E.g. DESK-A1B2"
                required
              />
              <button className="button primary" style={{ marginTop: 10, width: '100%' }}>
                Connect to Clinic
              </button>
            </form>
          </section>
        )}

        {/* Main View Navigation Tabs */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
          <button
            className={`filter-pill ${activeView === 'queue' ? 'active' : ''}`}
            onClick={() => setActiveView('queue')}
            style={{ padding: '8px 16px', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}
          >
            📋 Queue Desk ({queue.length})
          </button>

          <button
            className={`filter-pill ${activeView === 'pharmacy' ? 'active' : ''}`}
            onClick={() => setActiveView('pharmacy')}
            style={{ padding: '8px 16px', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}
          >
            💊 Pharmacy &amp; Dispensing
            {pendingRxCount > 0 && (
              <span style={{
                background: '#f59e0b',
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: 10
              }}>
                {pendingRxCount}
              </span>
            )}
          </button>

          <button
            className={`filter-pill ${activeView === 'diagnostics' ? 'active' : ''}`}
            onClick={() => setActiveView('diagnostics')}
            style={{ padding: '8px 16px', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}
          >
            🔬 Diagnostics Desk
            {pendingDiagCount > 0 && (
              <span style={{
                background: '#059669',
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: 10
              }}>
                {pendingDiagCount}
              </span>
            )}
          </button>

          <button
            className={`filter-pill ${activeView === 'appointments' ? 'active' : ''}`}
            onClick={() => setActiveView('appointments')}
            style={{ padding: '8px 16px', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}
          >
            📅 Doctor Calendar &amp; Slots
            <span style={{
              background: activeView === 'appointments' ? '#047857' : '#ecfdf5',
              color: activeView === 'appointments' ? '#ffffff' : '#047857',
              padding: '2px 8px',
              borderRadius: 12,
              fontSize: 11,
              fontWeight: 800
            }}>
              {availableSlotsCount} Open
            </span>
          </button>
        </div>

        {/* ============================================================== */}
        {/* VIEW 1: QUEUE DESK */}
        {/* ============================================================== */}
        {activeView === 'queue' && (
          <div className="staff-grid">
            {/* Live Multi-Chamber OPD Overview */}
            <section className="panel" style={{ gridColumn: '1 / -1', padding: '16px 20px', marginBottom: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 16 }}>🚪</span>
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Live Multi-Chamber OPD Status</h3>
                    <span className="live-dot"></span>
                    <small style={{ color: '#059669', fontWeight: 600 }}>Concurrent Room Tracking</small>
                  </div>
                  <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748b' }}>
                    Real-time room occupancy and attending doctors across your clinic.
                  </p>
                </div>
              </div>

              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                gap: 10
              }}>
                {(clinic?.chambers || ['Chamber 1', 'Chamber 2', 'Chamber 3']).map(chamberName => {
                  const activeDoc = clinic?.activeChambers && Object.values(clinic.activeChambers).find(
                    info => info?.chamber === chamberName
                  )
                  const isOccupied = activeDoc && (activeDoc.status === 'in_consultation' || activeDoc.status === 'called')
                  const isOnBreak = activeDoc && activeDoc.status === 'on_break'
                  const isAvailable = activeDoc && activeDoc.status === 'available'

                  return (
                    <div
                      key={chamberName}
                      style={{
                        padding: '12px 14px',
                        borderRadius: 12,
                        border: isOccupied ? '2px solid #86efac' : isAvailable ? '1px solid #bfdbfe' : '1px solid #e2e8f0',
                        background: isOccupied ? '#f0fdf4' : isAvailable ? '#eff6ff' : isOnBreak ? '#fffbeb' : '#fafafa',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: 8
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 13, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span>🚪</span> {chamberName}
                        </span>
                        <span style={{
                          fontSize: 9,
                          fontWeight: 700,
                          padding: '2px 6px',
                          borderRadius: 10,
                          textTransform: 'uppercase',
                          background: isOccupied ? '#bbf7d0' : isAvailable ? '#dbeafe' : isOnBreak ? '#fef3c7' : '#f1f5f9',
                          color: isOccupied ? '#166534' : isAvailable ? '#1e40af' : isOnBreak ? '#92400e' : '#64748b'
                        }}>
                          {isOccupied ? 'IN CONSULT' : isAvailable ? 'READY' : isOnBreak ? 'ON BREAK' : 'FREE'}
                        </span>
                      </div>

                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                          🩺 {activeDoc?.doctorName || 'No Doctor Checked In'}
                        </div>
                        {activeDoc?.currentToken ? (
                          <div style={{ fontSize: 11, color: '#166534', fontWeight: 600, marginTop: 2 }}>
                            Token {formatTokenDisplay(activeDoc.currentToken, activeDoc.departmentPrefix)} ({activeDoc.currentPatientName || 'Patient'})
                          </div>
                        ) : (
                          <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                            {activeDoc ? 'Waiting for patient' : 'Available for assignment'}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            {/* Active Queue Desk */}
            <section className="panel staff-queue-panel">
              <div className="panel-heading">
                <div>
                  <h3>Today's Live Queue ({filteredQueue.length})</h3>
                  <p>Track arrivals, announce tokens, and manage consultations.</p>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="search"
                    placeholder="Search token, name, phone..."
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    style={{ fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                  />
                </div>
              </div>

              <div className="filter-pill-group" style={{ marginBottom: 8 }}>
                <button className={`filter-pill ${queueTab === 'all' ? 'active' : ''}`} onClick={() => setQueueTab('all')}>
                  All Active ({queue.length})
                </button>
                <button className={`filter-pill ${queueTab === 'waiting' ? 'active' : ''}`} onClick={() => setQueueTab('waiting')}>
                  Waiting ({queue.filter(q => q.status === 'waiting').length})
                </button>
                <button className={`filter-pill ${queueTab === 'called' ? 'active' : ''}`} onClick={() => setQueueTab('called')}>
                  Called ({queue.filter(q => q.status === 'called').length})
                </button>
                <button
                  className={`filter-pill ${queueTab === 'on_hold' ? 'active' : ''}`}
                  onClick={() => setQueueTab('on_hold')}
                  style={queue.filter(q => q.status === 'on_hold').length > 0 ? { borderColor: '#f59e0b', color: '#b45309', background: queueTab === 'on_hold' ? '#fef3c7' : '#fffbeb' } : {}}
                >
                  ⏸ On Hold ({queue.filter(q => q.status === 'on_hold').length})
                </button>
              </div>

              {/* Department / Specialty Filter Strip */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', paddingBottom: 6, marginBottom: 12 }} className="scrollbar-none">
                <button
                  type="button"
                  onClick={() => setDepartmentFilter('all')}
                  style={{
                    padding: '3px 10px',
                    borderRadius: 14,
                    fontSize: 11,
                    fontWeight: departmentFilter === 'all' ? 700 : 500,
                    border: departmentFilter === 'all' ? '1.5px solid #059669' : '1px solid #e2e8f0',
                    background: departmentFilter === 'all' ? '#ecfdf5' : '#ffffff',
                    color: departmentFilter === 'all' ? '#065f46' : '#64748b',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  All Specialties
                </button>
                {DEFAULT_DEPARTMENTS.map(dept => {
                  const isSel = departmentFilter === dept.id
                  const count = queue.filter(p => p.department === dept.id).length
                  return (
                    <button
                      key={dept.id}
                      type="button"
                      onClick={() => setDepartmentFilter(isSel ? 'all' : dept.id)}
                      style={{
                        padding: '3px 10px',
                        borderRadius: 14,
                        fontSize: 11,
                        fontWeight: isSel ? 700 : 500,
                        border: isSel ? `1.5px solid ${dept.color}` : '1px solid #e2e8f0',
                        background: isSel ? dept.bg : '#ffffff',
                        color: isSel ? dept.color : '#64748b',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        whiteSpace: 'nowrap'
                      }}
                    >
                      <span>{dept.icon}</span>
                      <span>{dept.shortName}</span>
                      {count > 0 && (
                        <span style={{ fontSize: 10, background: isSel ? dept.color : '#f1f5f9', color: isSel ? '#ffffff' : '#64748b', padding: '0 5px', borderRadius: 10 }}>
                          {count}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              <div className="queue-list">
                {filteredQueue.map(patient => (
                  <div className="queue-row" key={patient.id}>
                    <span className="queue-number">
                      {formatTokenDisplay(patient.tokenNumber || patient.token_number || 1, patient.departmentPrefix)}
                    </span>
                    <span className="patient-avatar mint">{initials(patient.patientName || patient.patient_name || 'Patient')}</span>
                    <span className="patient-info">
                      <strong>{patient.patientName || patient.patient_name || 'Walk-in'}</strong>
                      <small style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>{patient.patientPhone || patient.patient_phone || 'No phone'} · {patient.visitReason || patient.visit_reason}</span>
                        {patient.departmentName && (
                          <span style={{
                            background: patient.departmentBg || '#ecfdf5',
                            color: patient.departmentColor || '#059669',
                            border: `1px solid ${patient.departmentBorder || '#a7f3d0'}`,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontSize: 10,
                            fontWeight: 700
                          }}>
                            {patient.departmentIcon || '🩺'} {patient.departmentName}
                          </span>
                        )}
                        {patient.calledChamber && (
                          <span style={{ background: '#dbeafe', color: '#1e40af', padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 700 }}>
                            🚪 In {patient.calledChamber}
                          </span>
                        )}
                        {!patient.calledChamber && patient.assignedChamber && (
                          <span style={{ background: '#f3e8ff', color: '#6b21a8', padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 700 }}>
                            🚪 Assigned {patient.assignedChamber}
                          </span>
                        )}
                        {!patient.calledChamber && !patient.assignedChamber && (
                          <span style={{ background: '#f1f5f9', color: '#64748b', padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600 }}>
                            🌐 General Pool
                          </span>
                        )}
                        {patient.proximityAlertSent && patient.status === 'waiting' && (
                          <span style={{ background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 700 }} title="2-Patients-Away Alert Dispatched">
                            🔔 2-Away Sent
                          </span>
                        )}
                      </small>
                    </span>
                    <span className={`queue-status ${patient.status === 'called' ? 'next' : patient.status === 'in_consultation' ? 'consulting' : patient.status === 'on_hold' ? 'on-hold' : ''}`}>
                      {patient.status === 'on_hold' ? '⏸ On Hold' : patient.status?.replace('_', ' ')}
                    </span>
                    <div className="row-actions" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {patient.status === 'waiting' && (
                        <button className="button primary" style={{ padding: '6px 10px', fontSize: 11 }} onClick={() => updateStatus(patient, 'called')}>
                          Call
                        </button>
                      )}
                      {patient.status === 'called' && (
                        <>
                          <button className="button primary" style={{ padding: '6px 10px', fontSize: 11 }} onClick={() => updateStatus(patient, 'completed')}>
                            Done
                          </button>
                          <button
                            className="button secondary"
                            style={{ padding: '6px 8px', fontSize: 10, background: '#fffbeb', color: '#b45309', borderColor: '#fde68a' }}
                            onClick={() => updateStatus(patient, 'on_hold')}
                            title="Patient away? Put on hold and free chamber"
                          >
                            ⏸ Hold
                          </button>
                        </>
                      )}
                      {patient.status === 'on_hold' && (
                        <>
                          <button
                            className="button primary"
                            style={{ padding: '6px 10px', fontSize: 11, background: '#f59e0b', borderColor: '#d97706' }}
                            onClick={() => updateStatus(patient, 'called')}
                            title="Recall patient to chamber"
                          >
                            Recall
                          </button>
                          <button
                            className="button secondary"
                            style={{ padding: '6px 8px', fontSize: 10 }}
                            onClick={() => updateStatus(patient, 'waiting')}
                            title="Return patient to regular waiting queue"
                          >
                            To Queue
                          </button>
                        </>
                      )}
                      {(patient.patientPhone || patient.patient_phone) && patient.status === 'called' && (
                        <a
                          href={getTokenCalledWhatsAppUrl({
                            patientName: patient.patientName || patient.patient_name,
                            patientPhone: patient.patientPhone || patient.patient_phone,
                            tokenNumber: patient.tokenNumber || patient.token_number || 1,
                            departmentPrefix: patient.departmentPrefix,
                            roomNumber: patient.calledChamber || patient.assignedChamber || 'Chamber 1',
                            doctorName: patient.assignedDoctorName || 'Doctor',
                            clinicName: clinic?.name || 'Clinic'
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="button secondary"
                          style={{
                            padding: '6px 8px',
                            fontSize: 10,
                            background: '#25D366',
                            color: '#fff',
                            border: 'none',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            textDecoration: 'none',
                            fontWeight: 600
                          }}
                          title="Send Token Call Alert via WhatsApp"
                        >
                          <Icon name="whatsapp" size={12} />
                          Alert
                        </a>
                      )}
                      {(patient.patientPhone || patient.patient_phone) && patient.status === 'waiting' && (
                        <a
                          href={getLiveQueuePassWhatsAppUrl({
                            patientName: patient.patientName || patient.patient_name,
                            patientPhone: patient.patientPhone || patient.patient_phone,
                            tokenNumber: patient.tokenNumber || patient.token_number || 1,
                            departmentPrefix: patient.departmentPrefix,
                            clinicName: clinic?.name || 'Clinic',
                            clinicSlug: clinic?.slug
                          })}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="button secondary"
                          style={{
                            padding: '6px 8px',
                            fontSize: 10,
                            background: '#25D366',
                            color: '#fff',
                            border: 'none',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            textDecoration: 'none',
                            fontWeight: 600
                          }}
                          title="Send Live Queue Pass via WhatsApp"
                        >
                          <Icon name="whatsapp" size={12} />
                          Pass
                        </a>
                      )}
                      <button className="button secondary" style={{ padding: '6px 8px', fontSize: 11, color: '#dc2626' }} onClick={() => markNoShow(patient)}>
                        No-show
                      </button>
                    </div>
                  </div>
                ))}
                {!filteredQueue.length && <div className="empty-state">No patients matching filter.</div>}
              </div>
            </section>

            {/* Front Desk Walk-In Check-In */}
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Issue Walk-in Token</h3>
                  <p>Register an arrival and generate an instant queue token.</p>
                </div>
              </div>
              <form onSubmit={addPatient}>
                <label>
                  Patient full name
                  <input
                    value={walkInName}
                    onChange={e => setWalkInName(e.target.value)}
                    placeholder="Full name"
                    required
                  />
                </label>
                <label>
                  Mobile phone number
                  <input
                    value={walkInPhone}
                    onChange={e => setWalkInPhone(e.target.value)}
                    placeholder="+1 555 123 4567"
                    type="tel"
                    required
                  />
                </label>
                <label>
                  Assign Chamber / Consulting Doctor
                  <select
                    value={selectedChamberRoute}
                    onChange={e => setSelectedChamberRoute(e.target.value)}
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, marginTop: 4 }}
                  >
                    <option value="">🌐 General OPD Pool (First Available Doctor)</option>
                    {(clinic?.chambers || ['Chamber 1', 'Chamber 2', 'Chamber 3']).map(chName => {
                      const activeDoc = clinic?.activeChambers && Object.values(clinic.activeChambers).find(
                        info => info?.chamber === chName
                      )
                      return (
                        <option key={chName} value={chName}>
                          🚪 {chName} {activeDoc ? `(Attending: ${activeDoc.doctorName})` : ''}
                        </option>
                      )
                    })}
                  </select>
                </label>
                <label>
                  Department / Specialty
                  <select
                    value={walkInDepartment}
                    onChange={e => setWalkInDepartment(e.target.value)}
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
                  Reason for consultation
                  <input
                    value={reason}
                    onChange={e => {
                      const val = e.target.value
                      setReason(val)
                      const auto = suggestDepartmentFromReason(val)
                      if (auto) setWalkInDepartment(auto.id)
                    }}
                    placeholder="E.g., Fever, suture removal, pregnancy check, toothache"
                    required
                  />
                </label>
                <button className="button primary" style={{ marginTop: 12, width: '100%' }}>
                  Generate Token <Icon name="arrow" size={16}/>
                </button>
              </form>
            </section>

            {/* Today's Doctor Calendar & Available Slots Widget for Staff Reception */}
            <section className="panel" style={{ padding: '20px 22px', background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 12 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
                <div>
                  <span className="eyebrow" style={{ color: '#059669', display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                    <Calendar size={12}/> DOCTOR CALENDAR &amp; ON-CALL SLOTS
                  </span>
                  <h3 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: '4px 0 2px' }}>
                    Today's Slot Schedule
                  </h3>
                  <p style={{ fontSize: 11, color: '#64748b', margin: 0 }}>
                    {clinic?.openingTime || '09:00'} to {clinic?.closingTime || '17:00'} ({clinic?.slotDurationMinutes || 30}m slots)
                  </p>
                </div>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => openOnCallModalForSlot()}
                  style={{ fontSize: 11, padding: '7px 12px', background: '#059669', borderColor: '#047857', whiteSpace: 'nowrap' }}
                >
                  <PhoneCall size={12}/> Book On-Call
                </button>
              </div>

              {/* Capacity Summary Badges */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 14 }}>
                <div style={{ padding: '8px 10px', background: '#f0fdf4', borderRadius: 8, border: '1px solid #bbf7d0', textAlign: 'center' }}>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#047857' }}>{availableSlotsCount}</div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#166534', textTransform: 'uppercase' }}>Available</div>
                </div>
                <div style={{ padding: '8px 10px', background: '#eff6ff', borderRadius: 8, border: '1px solid #bfdbfe', textAlign: 'center' }}>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#1d4ed8' }}>{bookedSlotsCount}</div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#1e40af', textTransform: 'uppercase' }}>Booked</div>
                </div>
                <div style={{ padding: '8px 10px', background: '#fdf2f8', borderRadius: 8, border: '1px solid #fbcfe8', textAlign: 'center' }}>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#db2777' }}>{onCallSlotsCount}</div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#9d174d', textTransform: 'uppercase' }}>On-Call</div>
                </div>
              </div>

              {/* Quick Slot Frames Ribbon */}
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#475569', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Time Slot Frames (Today)
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6, maxHeight: 180, overflowY: 'auto', paddingRight: 4 }}>
                  {slotListWithStatus.slice(0, 8).map(slot => (
                    <div
                      key={slot.timeKey}
                      onClick={() => {
                        if (!slot.isBooked) openOnCallModalForSlot(slot.timeKey)
                      }}
                      style={{
                        padding: '7px 9px',
                        borderRadius: 8,
                        border: slot.isBooked ? '1px solid #cbd5e1' : '1px solid #86efac',
                        background: slot.isBooked ? '#f8fafc' : '#f0fdf4',
                        cursor: slot.isBooked ? 'default' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 11
                      }}
                      title={slot.isBooked ? `Booked: ${slot.appointment?.patientName || 'Patient'}` : 'Click to book on-call patient into this slot'}
                    >
                      <span style={{ fontWeight: 600, color: '#1e293b' }}>{slot.label}</span>
                      <span style={{
                        fontSize: 9,
                        fontWeight: 700,
                        padding: '1px 6px',
                        borderRadius: 6,
                        background: slot.isBooked ? '#e2e8f0' : '#dcfce7',
                        color: slot.isBooked ? '#475569' : '#15803d'
                      }}>
                        {slot.isBooked ? (slot.isOnCall ? '📞 On-Call' : 'Booked') : '✓ Open'}
                      </span>
                    </div>
                  ))}
                </div>
                {slotListWithStatus.length > 8 && (
                  <small style={{ display: 'block', textAlign: 'center', color: '#64748b', fontSize: 10, marginTop: 6 }}>
                    + {slotListWithStatus.length - 8} more slots today
                  </small>
                )}
              </div>

              {/* View Full Calendar Button */}
              <button
                type="button"
                className="button secondary"
                onClick={() => setActiveView('appointments')}
                style={{ width: '100%', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: '#047857', background: '#ecfdf5', borderColor: '#a7f3d0' }}
              >
                <CalendarDays size={14}/> Open Full Doctor Calendar &amp; All Dates
              </button>
            </section>
          </div>
        )}

        {/* ============================================================== */}
        {/* VIEW 2: PHARMACY & MEDICINE DISPENSING */}
        {/* ============================================================== */}
        {activeView === 'pharmacy' && (
          <section className="panel">
            <div className="panel-heading">
              <div>
                <h3>Medicine Dispensing Counter ({filteredPrescriptions.length})</h3>
                <p>Digital prescriptions routed directly from doctor consultations for packaging and hand-off.</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="search"
                  placeholder="Search token, patient, medicine..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  style={{ fontSize: 12, padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
              </div>
            </div>

            <div className="filter-pill-group" style={{ margin: '0 20px 16px' }}>
              <button className={`filter-pill ${pharmacyTab === 'pending' ? 'active' : ''}`} onClick={() => setPharmacyTab('pending')}>
                Pending / To Prepare ({pendingRxCount})
              </button>
              <button className={`filter-pill ${pharmacyTab === 'dispensed' ? 'active' : ''}`} onClick={() => setPharmacyTab('dispensed')}>
                Dispensed History ({prescriptions.filter(r => r.dispensingStatus === 'dispensed').length})
              </button>
              <button className={`filter-pill ${pharmacyTab === 'all' ? 'active' : ''}`} onClick={() => setPharmacyTab('all')}>
                All Prescriptions ({prescriptions.length})
              </button>
            </div>

            <div style={{ padding: '0 20px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {filteredPrescriptions.map(rx => {
                const isPending = !rx.dispensingStatus || rx.dispensingStatus === 'pending'
                const isReady = rx.dispensingStatus === 'ready'
                const isDispensed = rx.dispensingStatus === 'dispensed'
                const tokenStr = rx.tokenNumber ? formatTokenDisplay(rx.tokenNumber, rx.departmentPrefix) : 'Walk-in'

                return (
                  <div key={rx.id} style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: 12,
                    padding: 16,
                    background: isPending ? '#fff' : isReady ? '#eff6ff' : '#f8fafc',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid #f1f5f9', paddingBottom: 10, marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{
                          fontFamily: 'monospace',
                          fontWeight: 800,
                          fontSize: 16,
                          background: isPending ? '#fef3c7' : isReady ? '#dbeafe' : '#e2e8f0',
                          color: isPending ? '#92400e' : isReady ? '#1e40af' : '#475569',
                          padding: '4px 10px',
                          borderRadius: 8
                        }}>
                          {tokenStr}
                        </span>
                        <div>
                          <strong style={{ fontSize: 14, color: '#0f172a' }}>{rx.patientName || 'Patient'}</strong>
                          <span style={{ fontSize: 11, color: '#64748b', marginLeft: 8 }}>
                            {rx.patientPhone || 'No phone'} · Prescribed by Dr. {rx.doctorName || 'Doctor'}
                          </span>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{
                          fontSize: 11,
                          fontWeight: 700,
                          padding: '3px 9px',
                          borderRadius: 12,
                          background: isPending ? '#fef3c7' : isReady ? '#dbeafe' : '#dcfce7',
                          color: isPending ? '#b45309' : isReady ? '#1d4ed8' : '#15803d'
                        }}>
                          {isPending ? '⏳ Preparation Required' : isReady ? '📦 Ready for Hand-off' : '✅ Dispensed'}
                        </span>

                        {isPending && (
                          <button
                            className="button secondary"
                            style={{ fontSize: 11, padding: '5px 10px' }}
                            onClick={() => updateRxStatus(rx.id, 'ready')}
                          >
                            Mark Ready
                          </button>
                        )}
                        {(isPending || isReady) && (
                          <button
                            className="button primary"
                            style={{ fontSize: 11, padding: '5px 12px' }}
                            onClick={() => updateRxStatus(rx.id, 'dispensed')}
                          >
                            Hand Over &amp; Complete
                          </button>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, fontSize: 12 }}>
                      <div>
                        {rx.diagnosis && (
                          <div style={{ fontSize: 11, color: '#475569', marginBottom: 8 }}>
                            <strong>Diagnosis:</strong> {rx.diagnosis}
                          </div>
                        )}
                        <strong style={{ fontSize: 11, textTransform: 'uppercase', color: '#64748b', letterSpacing: 0.5 }}>
                          Prescribed Medications
                        </strong>
                        <ul style={{ margin: '6px 0 0', paddingLeft: 18, color: '#1e293b' }}>
                          {(rx.medicines || []).map((med, idx) => (
                            <li key={idx} style={{ marginBottom: 4 }}>
                              <strong>{med.name}</strong> {med.dosage ? `— ${med.dosage}` : ''}
                            </li>
                          ))}
                        </ul>
                        {rx.followUp && (
                          <div style={{ marginTop: 8, fontSize: 11, color: '#64748b' }}>
                            <em>Follow-up: {rx.followUp}</em>
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', fontSize: 10, color: '#94a3b8' }}>
                        {rx.createdAt?.toDate ? rx.createdAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                      </div>
                    </div>
                  </div>
                )
              })}

              {!filteredPrescriptions.length && (
                <div className="empty-state" style={{ padding: 40, textAlign: 'center' }}>
                  No prescriptions found in this filter.
                </div>
              )}
            </div>
          </section>
        )}

        {/* ============================================================== */}
        {/* VIEW 3: DOCTOR CALENDAR & ON-CALL APPOINTMENTS */}
        {/* ============================================================== */}
        {activeView === 'appointments' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* Top Banner Card */}
            <div className="panel" style={{ padding: '20px 24px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
                <div>
                  <span className="eyebrow" style={{ color: '#059669', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <PhoneCall size={12}/> TELEPHONIC &amp; ON-CALL CLINIC DIARY
                  </span>
                  <h2 style={{ fontSize: 20, fontWeight: 800, color: '#0f172a', margin: '4px 0', fontFamily: 'Manrope, sans-serif' }}>
                    Doctor Calendar &amp; Slot Availability
                  </h2>
                  <p style={{ margin: 0, fontSize: 13, color: '#64748b' }}>
                    Review time slot frames, monitor open vs occupied capacities, and schedule on-call patients directly into slots.
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button
                    className="button primary"
                    style={{ padding: '10px 18px', fontSize: 13, fontWeight: 700, background: '#059669', borderColor: '#047857' }}
                    onClick={() => openOnCallModalForSlot()}
                  >
                    <PhoneCall size={15}/> Book On-Call Appointment
                  </button>
                </div>
              </div>

              {/* Tabs switcher: Calendar vs All List */}
              <div style={{ display: 'flex', gap: 8, marginTop: 18, borderTop: '1px solid #f1f5f9', paddingTop: 14 }}>
                <button
                  type="button"
                  className={`tab-pill ${appointmentTab === 'calendar' ? 'active' : ''}`}
                  onClick={() => setAppointmentTab('calendar')}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', fontSize: 12, fontWeight: 700 }}
                >
                  <CalendarDays size={14}/> Calendar &amp; Slot Schedule
                  <span style={{
                    background: appointmentTab === 'calendar' ? '#ecfdf5' : '#f1f5f9',
                    color: appointmentTab === 'calendar' ? '#059669' : '#64748b',
                    padding: '2px 8px',
                    borderRadius: 12,
                    fontSize: 10
                  }}>
                    {availableSlotsCount} Open
                  </span>
                </button>

                <button
                  type="button"
                  className={`tab-pill ${appointmentTab === 'list' ? 'active' : ''}`}
                  onClick={() => setAppointmentTab('list')}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 14px', fontSize: 12, fontWeight: 700 }}
                >
                  <User size={14}/> All Bookings Roster
                  <span style={{
                    background: appointmentTab === 'list' ? '#ecfdf5' : '#f1f5f9',
                    color: appointmentTab === 'list' ? '#059669' : '#64748b',
                    padding: '2px 8px',
                    borderRadius: 12,
                    fontSize: 10
                  }}>
                    {appointments.length} Total
                  </span>
                </button>
              </div>
            </div>

            {appointmentTab === 'calendar' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Calendar Navigation & Selected Day Details Bar */}
                <div className="panel" style={{ padding: '16px 20px', background: '#ffffff' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                    {/* Left: Quick Date Stepper */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="button secondary"
                        style={{ padding: '6px 10px', fontSize: 12 }}
                        onClick={() => setSelectedCalendarDate(cur => shiftDate(cur, -1))}
                        title="Previous Day"
                      >
                        <ChevronLeft size={16}/>
                      </button>
                      <button
                        type="button"
                        className={`button ${selectedCalendarDate === getTodayDateString() ? 'primary' : 'secondary'}`}
                        style={{ padding: '6px 14px', fontSize: 12, fontWeight: 700 }}
                        onClick={() => setSelectedCalendarDate(getTodayDateString())}
                      >
                        Today
                      </button>
                      <button
                        type="button"
                        className={`button ${selectedCalendarDate === shiftDate(getTodayDateString(), 1) ? 'primary' : 'secondary'}`}
                        style={{ padding: '6px 14px', fontSize: 12 }}
                        onClick={() => setSelectedCalendarDate(shiftDate(getTodayDateString(), 1))}
                      >
                        Tomorrow
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        style={{ padding: '6px 10px', fontSize: 12 }}
                        onClick={() => setSelectedCalendarDate(cur => shiftDate(cur, 1))}
                        title="Next Day"
                      >
                        <ChevronRight size={16}/>
                      </button>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 6 }}>
                        <span style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>Pick Date:</span>
                        <input
                          type="date"
                          value={selectedCalendarDate}
                          onChange={e => setSelectedCalendarDate(e.target.value)}
                          style={{
                            border: '1px solid #cbd5e1',
                            borderRadius: 8,
                            padding: '5px 8px',
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#0f172a',
                            background: '#fff'
                          }}
                        />
                      </div>
                    </div>

                    {/* Right: Date Status Indicator */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 14, fontWeight: 800, color: '#0f172a' }}>
                          {formatFullDate(selectedCalendarDate)}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          Operating Hours: <strong>{clinic?.openingTime || '09:00'} - {clinic?.closingTime || '17:00'}</strong> ({clinic?.slotDurationMinutes || 30}m slots)
                        </div>
                      </div>

                      {selectedDateOffInfo.isOff ? (
                        <span style={{
                          padding: '4px 10px',
                          borderRadius: 12,
                          fontSize: 11,
                          fontWeight: 700,
                          background: '#fee2e2',
                          color: '#991b1b',
                          border: '1px solid #fecaca'
                        }}>
                          ⚠️ {selectedDateOffInfo.reason}
                        </span>
                      ) : (
                        <span style={{
                          padding: '4px 10px',
                          borderRadius: 12,
                          fontSize: 11,
                          fontWeight: 700,
                          background: '#dcfce7',
                          color: '#15803d',
                          border: '1px solid #bbf7d0'
                        }}>
                          🟢 Active OPD Day
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Slot Capacity & Availability Metrics Ribbon */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
                  <div style={{ background: '#ffffff', padding: '16px 18px', borderRadius: 14, border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ width: 42, height: 42, borderRadius: 10, background: '#f1f5f9', color: '#475569', display: 'grid', placeItems: 'center' }}>
                      <Clock size={20}/>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>Total Slot Capacity</div>
                      <div style={{ fontSize: 20, fontWeight: 800, color: '#0f172a' }}>{totalSlotsCount} Slots</div>
                      <small style={{ fontSize: 10, color: '#94a3b8' }}>{clinic?.openingTime || '09:00'} to {clinic?.closingTime || '17:00'}</small>
                    </div>
                  </div>

                  <div style={{ background: '#ecfdf5', padding: '16px 18px', borderRadius: 14, border: '1px solid #a7f3d0', display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ width: 42, height: 42, borderRadius: 10, background: '#059669', color: '#ffffff', display: 'grid', placeItems: 'center' }}>
                      <CheckCircle2 size={20}/>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#047857', letterSpacing: '0.05em' }}>Available For On-Call</div>
                      <div style={{ fontSize: 20, fontWeight: 800, color: '#064e3b' }}>{availableSlotsCount} Open</div>
                      <small style={{ fontSize: 10, color: '#059669' }}>Ready for phone/walk-in booking</small>
                    </div>
                  </div>

                  <div style={{ background: '#ffffff', padding: '16px 18px', borderRadius: 14, border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ width: 42, height: 42, borderRadius: 10, background: '#eff6ff', color: '#2563eb', display: 'grid', placeItems: 'center' }}>
                      <User size={20}/>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>Occupied / Booked</div>
                      <div style={{ fontSize: 20, fontWeight: 800, color: '#1e3a8a' }}>{bookedSlotsCount} Booked</div>
                      <small style={{ fontSize: 10, color: '#94a3b8' }}>Online and scheduled patients</small>
                    </div>
                  </div>

                  <div style={{ background: '#ffffff', padding: '16px 18px', borderRadius: 14, border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ width: 42, height: 42, borderRadius: 10, background: '#fef3c7', color: '#b45309', display: 'grid', placeItems: 'center' }}>
                      <Phone size={20}/>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#92400e', letterSpacing: '0.05em' }}>On-Call Bookings</div>
                      <div style={{ fontSize: 20, fontWeight: 800, color: '#78350f' }}>{onCallSlotsCount} Scheduled</div>
                      <small style={{ fontSize: 10, color: '#b45309' }}>Telephonic priority consultations</small>
                    </div>
                  </div>
                </div>

                {/* Filter Pills Bar */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, background: '#ffffff', padding: '10px 16px', borderRadius: 12, border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Filter size={14} style={{ color: '#64748b' }}/>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>Filter Slots:</span>
                  </div>

                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={`tab-pill ${slotFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setSlotFilter('all')}
                      style={{ fontSize: 11, padding: '4px 10px' }}
                    >
                      All Slots ({totalSlotsCount})
                    </button>
                    <button
                      type="button"
                      className={`tab-pill ${slotFilter === 'available' ? 'active' : ''}`}
                      onClick={() => setSlotFilter('available')}
                      style={{ fontSize: 11, padding: '4px 10px' }}
                    >
                      🟢 Available Only ({availableSlotsCount})
                    </button>
                    <button
                      type="button"
                      className={`tab-pill ${slotFilter === 'booked' ? 'active' : ''}`}
                      onClick={() => setSlotFilter('booked')}
                      style={{ fontSize: 11, padding: '4px 10px' }}
                    >
                      🔵 Occupied ({bookedSlotsCount})
                    </button>
                    <button
                      type="button"
                      className={`tab-pill ${slotFilter === 'on_call' ? 'active' : ''}`}
                      onClick={() => setSlotFilter('on_call')}
                      style={{ fontSize: 11, padding: '4px 10px' }}
                    >
                      📞 On-Call Only ({onCallSlotsCount})
                    </button>
                  </div>
                </div>

                {/* Slots Grid */}
                {displayedSlots.length === 0 ? (
                  <div className="panel" style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
                    <Calendar size={32} style={{ margin: '0 auto 12px', color: '#94a3b8' }}/>
                    <div style={{ fontWeight: 700, fontSize: 15, color: '#0f172a' }}>No slots match this filter</div>
                    <p style={{ fontSize: 12, margin: '4px 0 0' }}>Try changing the slot filter or selecting a different date.</p>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 14 }}>
                    {displayedSlots.map(slot => {
                      const apt = slot.appointment
                      const isArrived = apt?.status === 'arrived'

                      return (
                        <div
                          key={slot.timeKey}
                          style={{
                            background: '#ffffff',
                            border: slot.isBooked ? (slot.isOnCall ? '1.5px solid #059669' : '1.5px solid #cbd5e1') : '1.5px solid #e2e8f0',
                            borderRadius: 12,
                            padding: '14px 16px',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
                            position: 'relative',
                            minHeight: 140
                          }}
                        >
                          {/* Card Header: Slot Time Frame */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 13, color: '#0f172a' }}>
                              <Clock size={14} style={{ color: '#059669' }}/>
                              {slot.label}
                            </span>

                            {slot.isBooked ? (
                              <span style={{
                                fontSize: 10,
                                fontWeight: 800,
                                textTransform: 'uppercase',
                                padding: '2px 8px',
                                borderRadius: 8,
                                background: slot.isOnCall ? '#dcfce7' : '#e0f2fe',
                                color: slot.isOnCall ? '#166534' : '#0369a1',
                                border: slot.isOnCall ? '1px solid #bbf7d0' : '1px solid #bae6fd'
                              }}>
                                {slot.isOnCall ? '📞 ON-CALL' : '🌐 ONLINE'}
                              </span>
                            ) : (
                              <span style={{
                                fontSize: 10,
                                fontWeight: 800,
                                textTransform: 'uppercase',
                                padding: '2px 8px',
                                borderRadius: 8,
                                background: '#f0fdf4',
                                color: '#15803d',
                                border: '1px solid #bbf7d0'
                              }}>
                                🟢 AVAILABLE
                              </span>
                            )}
                          </div>

                          {/* Card Body */}
                          <div style={{ flex: 1 }}>
                            {slot.isBooked ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>
                                    {apt.patientName || apt.patient_name || 'Patient'}
                                  </span>
                                  {(apt.source === 'website' || apt.source === 'doctor_website') && (
                                    <span style={{ fontSize: 9, fontWeight: 700, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 6px', borderRadius: 6, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                      🌐 Website
                                    </span>
                                  )}
                                  {apt.source === 'on_call' && (
                                    <span style={{ fontSize: 9, fontWeight: 700, background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', padding: '1px 6px', borderRadius: 6, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                      📞 On-Call
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: 11, color: '#64748b', display: 'flex', alignItems: 'center', gap: 4 }}>
                                  <Phone size={11}/> {apt.patientPhone || apt.patient_phone || 'No phone recorded'}
                                </div>
                                {(apt.visitReason || apt.visit_reason) && (
                                  <div style={{ fontSize: 11, color: '#475569', background: '#f8fafc', padding: '4px 8px', borderRadius: 6, marginTop: 4 }}>
                                    {apt.visitReason || apt.visit_reason}
                                  </div>
                                )}
                                <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2 }}>
                                  Room: {apt.chamber || 'General OPD'} {apt.doctorName ? `· Dr. ${apt.doctorName}` : ''} · Status: <strong>{apt.status?.toUpperCase()}</strong>
                                </div>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0' }}>
                                <p style={{ margin: 0, fontSize: 11, color: '#64748b' }}>
                                  Open time frame for on-call booking or walk-in reservation.
                                </p>
                                <span style={{ fontSize: 10, color: '#94a3b8' }}>
                                  Slot duration: {clinic?.slotDurationMinutes || 30} minutes
                                </span>
                              </div>
                            )}
                          </div>

                          {/* Card Footer Actions */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, paddingTop: 10, borderTop: '1px solid #f1f5f9', gap: 8 }}>
                            {slot.isBooked ? (
                              <>
                                {isArrived ? (
                                  <span style={{ fontSize: 11, fontWeight: 700, color: '#059669', display: 'flex', alignItems: 'center', gap: 4 }}>
                                    <CheckCircle2 size={13}/> Admitted
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    className="button primary"
                                    style={{ padding: '5px 10px', fontSize: 11, fontWeight: 700, flex: 1 }}
                                    onClick={() => markAppointmentArrived(apt)}
                                  >
                                    Mark Arrived &amp; Token
                                  </button>
                                )}

                                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                  {(apt.patientPhone || apt.patient_phone) && (
                                    <a
                                      href={getAppointmentConfirmationWhatsAppUrl({
                                        patientName: apt.patientName || apt.patient_name || 'Patient',
                                        patientPhone: apt.patientPhone || apt.patient_phone,
                                        clinicName: clinic?.name || 'Clinic',
                                        appointmentTime: apt.appointmentAt || apt.appointment_at,
                                        visitReason: apt.visitReason || apt.visit_reason || 'Consultation',
                                        clinicSlug: clinic?.slug
                                      })}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="icon-button"
                                      title="Send WhatsApp Confirmation"
                                      style={{ color: '#059669', width: 28, height: 28 }}
                                    >
                                      <Icon name="whatsapp" size={13}/>
                                    </a>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => cancelClinicAppointment(apt.id, apt.appointmentAt || apt.appointment_at)}
                                    style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 4 }}
                                    title="Cancel appointment and free slot"
                                  >
                                    <Trash2 size={14}/>
                                  </button>
                                </div>
                              </>
                            ) : (
                              <button
                                type="button"
                                className="button secondary"
                                style={{
                                  width: '100%',
                                  justifyContent: 'center',
                                  fontSize: 11,
                                  fontWeight: 700,
                                  color: '#047857',
                                  background: '#ecfdf5',
                                  borderColor: '#a7f3d0'
                                }}
                                onClick={() => openOnCallModalForSlot(slot.timeKey)}
                              >
                                <PhoneCall size={12}/> Book On-Call Patient
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {appointmentTab === 'list' && (
              <div className="staff-grid">
                <section className="panel" style={{ gridColumn: '1 / -1' }}>
                  <div className="panel-heading">
                    <div>
                      <h3>All Scheduled Appointments Roster ({appointments.length})</h3>
                      <p>Full upcoming bookings across all dates. Click Mark Arrived as soon as patient reaches reception.</p>
                    </div>
                  </div>
                  <div className="appointment-list">
                    {appointments.map(apt => (
                      <div className="appointment-row" key={apt.id}>
                        <div>
                          <strong>{apt.patientName || apt.patient_name}</strong>
                          <span style={{ marginLeft: 8, background: apt.status === 'confirmed' ? '#d1fae5' : '#f1f5f9', color: apt.status === 'confirmed' ? '#065f46' : '#475569', padding: '2px 8px', borderRadius: 12, fontSize: 10, fontWeight: 600 }}>
                            {apt.status?.toUpperCase()}
                          </span>
                          {apt.source === 'on_call' && (
                            <span style={{ marginLeft: 6, background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: 12, fontSize: 10, fontWeight: 700 }}>
                              📞 ON-CALL
                            </span>
                          )}
                          {(apt.source === 'website' || apt.source === 'doctor_website') && (
                            <span style={{ marginLeft: 6, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 8px', borderRadius: 12, fontSize: 10, fontWeight: 700 }}>
                              🌐 WEBSITE
                            </span>
                          )}
                          <small>{apt.patientPhone || apt.patient_phone || 'No phone'} · {apt.visitReason || apt.visit_reason}</small>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12, fontWeight: 600 }}>
                            {new Date(apt.appointmentAt || apt.appointment_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                          {apt.status === 'scheduled' && (
                            <button className="button secondary" style={{ fontSize: 11, padding: '4px 8px' }} onClick={() => confirmAppointment(apt)}>
                              Confirm
                            </button>
                          )}
                          {(apt.patientPhone || apt.patient_phone) && (
                            <a
                              href={getAppointmentConfirmationWhatsAppUrl({
                                patientName: apt.patientName || apt.patient_name,
                                patientPhone: apt.patientPhone || apt.patient_phone,
                                clinicName: clinic?.name || 'Clinic',
                                appointmentTime: apt.appointmentAt || apt.appointment_at,
                                visitReason: apt.visitReason || apt.visit_reason,
                                clinicSlug: clinic?.slug
                              })}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="button secondary"
                              style={{
                                fontSize: 10,
                                padding: '4px 7px',
                                background: '#25D366',
                                color: '#fff',
                                border: 'none',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                textDecoration: 'none',
                                fontWeight: 600
                              }}
                              title="Send Booking Confirmation to WhatsApp"
                            >
                              <Icon name="whatsapp" size={11} />
                              Confirm WA
                            </a>
                          )}
                          <button className="button primary" style={{ fontSize: 11, padding: '4px 8px' }} onClick={() => markAppointmentArrived(apt)}>
                            Mark Arrived &amp; Token
                          </button>
                          <button
                            type="button"
                            onClick={() => cancelClinicAppointment(apt.id, apt.appointmentAt || apt.appointment_at)}
                            style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 4 }}
                            title="Cancel appointment"
                          >
                            <Trash2 size={15}/>
                          </button>
                        </div>
                      </div>
                    ))}
                    {!appointments.length && <div className="empty-state">No pending appointments for today.</div>}
                  </div>
                </section>
              </div>
            )}
          </div>
        )}

        {/* ============================================================== */}
        {/* VIEW 4: DIAGNOSTICS & LAB FLOW */}
        {/* ============================================================== */}
        {activeView === 'diagnostics' && (
          <div className="staff-grid">
            {/* Main Diagnostics Desk Panel */}
            <section className="panel" style={{ flex: 1 }}>
              <div className="panel-heading">
                <div>
                  <h3>Diagnostics &amp; Lab Stream ({filteredDiagnostics.length})</h3>
                  <p>Ultrasound (USG), CT Scan, HSG, ECG, Echo, and Pathology orders.</p>
                </div>
                <div className="filter-pill-group">
                  <button
                    className={`filter-pill ${diagnosticsTab === 'all' ? 'active' : ''}`}
                    onClick={() => setDiagnosticsTab('all')}
                  >
                    All ({diagnosticsOrders.length})
                  </button>
                  <button
                    className={`filter-pill ${diagnosticsTab === 'pending' ? 'active' : ''}`}
                    onClick={() => setDiagnosticsTab('pending')}
                  >
                    Pending ({pendingDiagCount})
                  </button>
                  <button
                    className={`filter-pill ${diagnosticsTab === 'in_scan' ? 'active' : ''}`}
                    onClick={() => setDiagnosticsTab('in_scan')}
                  >
                    In Scan ({inScanCount})
                  </button>
                  <button
                    className={`filter-pill ${diagnosticsTab === 'completed' ? 'active' : ''}`}
                    onClick={() => setDiagnosticsTab('completed')}
                  >
                    Completed ({completedDiagCount})
                  </button>
                </div>
              </div>

              {/* Search Bar */}
              <div style={{ marginBottom: 16 }}>
                <input
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="Search by patient name, token number, procedure, or room..."
                  style={{ width: '100%', padding: '10px 14px', borderRadius: 10, border: '1px solid #cbd5e1' }}
                />
              </div>

              {/* Orders List */}
              <div style={{ display: 'grid', gap: 12 }}>
                {filteredDiagnostics.map(order => {
                  const isUrgent = order.priority === 'urgent'
                  const isPending = order.status === 'pending'
                  const isInScan = order.status === 'in_scan'
                  const isCompleted = order.status === 'completed'

                  return (
                    <div
                      key={order.id}
                      style={{
                        padding: '16px 18px',
                        borderRadius: 14,
                        border: isUrgent ? '2px solid #ef4444' : '1px solid #e2e8f0',
                        background: isUrgent ? '#fff5f5' : isInScan ? '#f0f9ff' : isCompleted ? '#f8fafc' : '#ffffff',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {/* Top Header of Card */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{
                            fontSize: 15,
                            fontWeight: 800,
                            fontFamily: 'monospace',
                            padding: '4px 10px',
                            borderRadius: 8,
                            background: isUrgent ? '#dc2626' : '#0f172a',
                            color: '#fff'
                          }}>
                            {order.formattedToken || formatTokenDisplay(order.tokenNumber || 1, order.departmentPrefix)}
                          </span>
                          <div>
                            <strong style={{ fontSize: 14, color: '#0f172a' }}>{order.patientName || 'Patient'}</strong>
                            {order.patientPhone && (
                              <span style={{ fontSize: 11, color: '#64748b', marginLeft: 8 }}>📞 {order.patientPhone}</span>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {isUrgent && (
                            <span style={{
                              background: '#fee2e2',
                              color: '#991b1b',
                              fontSize: 10,
                              fontWeight: 800,
                              padding: '2px 8px',
                              borderRadius: 12,
                              border: '1px solid #f87171'
                            }}>
                              🚨 URGENT / STAT
                            </span>
                          )}

                          <span style={{
                            padding: '3px 10px',
                            borderRadius: 12,
                            fontSize: 11,
                            fontWeight: 700,
                            background: isPending ? '#fef3c7' : isInScan ? '#e0f2fe' : '#dcfce7',
                            color: isPending ? '#92400e' : isInScan ? '#0369a1' : '#166534'
                          }}>
                            {isPending ? '⏳ Waiting' : isInScan ? '▶️ In Scan Room' : '✅ Completed'}
                          </span>
                        </div>
                      </div>

                      {/* Test Details */}
                      <div style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                        gap: 8,
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: '#f8fafc',
                        border: '1px solid #f1f5f9',
                        fontSize: 12
                      }}>
                        <div>
                          <span style={{ color: '#64748b', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', display: 'block' }}>Procedure Ordered</span>
                          <strong style={{ color: '#0f172a', fontSize: 13 }}>{order.testName || 'Diagnostic Scan'}</strong>
                        </div>

                        <div>
                          <span style={{ color: '#64748b', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', display: 'block' }}>Assigned Chamber / Room</span>
                          <strong style={{ color: '#0369a1', fontSize: 13 }}>📍 {order.roomName || 'Diagnostic Chamber'}</strong>
                        </div>

                        <div>
                          <span style={{ color: '#64748b', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', display: 'block' }}>Referred By</span>
                          <span style={{ color: '#334155', fontWeight: 600 }}>{order.doctorName || 'Staff Desk'}</span>
                        </div>
                      </div>

                      {/* Preparation Guideline Alert */}
                      {order.instructions && (
                        <div style={{
                          fontSize: 11,
                          color: '#854d0e',
                          background: '#fefce8',
                          border: '1px solid #fef08a',
                          padding: '6px 10px',
                          borderRadius: 8,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6
                        }}>
                          <span>⚠️</span>
                          <span><strong>Prep Instructions:</strong> {order.instructions}</span>
                        </div>
                      )}

                      {/* Card Actions */}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                        {isPending && (
                          <button
                            type="button"
                            className="button primary"
                            style={{ padding: '7px 14px', fontSize: 12, background: '#0284c7', borderColor: '#0369a1' }}
                            onClick={() => updateDiagnosticStatus(order, 'in_scan')}
                          >
                            ▶️ Call into Scan Room
                          </button>
                        )}

                        {isInScan && (
                          <button
                            type="button"
                            className="button primary"
                            style={{ padding: '7px 14px', fontSize: 12, background: '#16a34a', borderColor: '#15803d' }}
                            onClick={() => updateDiagnosticStatus(order, 'completed')}
                          >
                            ✅ Complete Scan &amp; Discharge
                          </button>
                        )}

                        {isCompleted && (
                          <button
                            type="button"
                            className="button secondary"
                            style={{ padding: '5px 10px', fontSize: 11 }}
                            onClick={() => updateDiagnosticStatus(order, 'in_scan')}
                          >
                            Re-open
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}

                {!filteredDiagnostics.length && (
                  <div className="empty-state" style={{ padding: '40px 20px', textAlign: 'center' }}>
                    <div style={{ fontSize: 32, marginBottom: 8 }}>🔬</div>
                    <strong style={{ display: 'block', fontSize: 14 }}>No diagnostic orders found.</strong>
                    <span style={{ fontSize: 12, color: '#64748b' }}>
                      Orders routed mid-consultation by doctors or registered at front-desk walk-in will appear here live.
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* Direct Diagnostic Walk-In & Room Buffers Panel */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Direct Diagnostic Walk-In Check-In */}
              <section className="panel">
                <div className="panel-heading">
                  <div>
                    <h3>Direct Diagnostic Check-In</h3>
                    <p>Issue an instant token for scan or lab walk-ins.</p>
                  </div>
                </div>

                <form onSubmit={addWalkInDiagnostic} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label>
                    Patient Full Name
                    <input
                      value={diagWalkInName}
                      onChange={e => setDiagWalkInName(e.target.value)}
                      placeholder="E.g. Meenakshi Sundaram"
                      required
                    />
                  </label>

                  <label>
                    Contact Mobile Number
                    <input
                      type="tel"
                      value={diagWalkInPhone}
                      onChange={e => setDiagWalkInPhone(e.target.value)}
                      placeholder="E.g. 9876543210"
                    />
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label>
                      Modality
                      <select
                        value={diagWalkInModality}
                        onChange={e => {
                          const mod = e.target.value
                          setDiagWalkInModality(mod)
                          if (mod === 'ultrasound') {
                            setDiagWalkInTest('Pelvic USG')
                            setDiagWalkInRoom('Ultrasound Room 2')
                            setDiagWalkInInstructions('Full bladder required: Drink 4-5 glasses of water.')
                          } else if (mod === 'ct_xray') {
                            setDiagWalkInTest('CT Abdomen & Pelvis')
                            setDiagWalkInRoom('CT Scan Suite')
                            setDiagWalkInInstructions('4 hours fasting mandatory.')
                          } else if (mod === 'cardiology') {
                            setDiagWalkInTest('12-Lead ECG')
                            setDiagWalkInRoom('Cardiology Lab Room 1')
                            setDiagWalkInInstructions('Wear loose clothing, resting 5 mins.')
                          } else {
                            setDiagWalkInTest('Complete Blood Count (CBC)')
                            setDiagWalkInRoom('Pathology Phlebotomy Desk')
                            setDiagWalkInInstructions('Routine blood collection.')
                          }
                        }}
                      >
                        <option value="ultrasound">🩺 Ultrasound (USG)</option>
                        <option value="ct_xray">☢️ CT &amp; X-Ray</option>
                        <option value="cardiology">❤️ Cardiology</option>
                        <option value="pathology">🩸 Pathology &amp; Blood</option>
                      </select>
                    </label>

                    <label>
                      Priority
                      <select
                        value={diagWalkInPriority}
                        onChange={e => setDiagWalkInPriority(e.target.value)}
                      >
                        <option value="routine">Routine</option>
                        <option value="urgent">🚨 Urgent / STAT</option>
                      </select>
                    </label>
                  </div>

                  <label>
                    Procedure / Scan Name
                    <input
                      value={diagWalkInTest}
                      onChange={e => setDiagWalkInTest(e.target.value)}
                      placeholder="E.g. Pelvic USG or Fasting Blood Sugar"
                      required
                    />
                  </label>

                  <label>
                    Assigned Scan Room
                    <input
                      value={diagWalkInRoom}
                      onChange={e => setDiagWalkInRoom(e.target.value)}
                      placeholder="E.g. Ultrasound Room 2"
                      required
                    />
                  </label>

                  <label>
                    Preparation Instruction (Displayed on Token Pass)
                    <textarea
                      rows={2}
                      value={diagWalkInInstructions}
                      onChange={e => setDiagWalkInInstructions(e.target.value)}
                      placeholder="E.g. Full bladder required..."
                    />
                  </label>

                  <button
                    type="submit"
                    disabled={isAddingDiagWalkIn}
                    className="button primary"
                    style={{ width: '100%', marginTop: 4, background: '#059669', borderColor: '#047857' }}
                  >
                    {isAddingDiagWalkIn ? 'Generating Token...' : '⚡ Generate Diagnostic Token'}
                  </button>
                </form>
              </section>

              {/* Specialized Procedure Slot Buffers Card */}
              <section className="panel" style={{ background: '#f8fafc' }}>
                <h4 style={{ fontSize: 13, fontWeight: 700, margin: '0 0 8px', color: '#0f172a' }}>
                  ⏱️ Department Slot Buffers
                </h4>
                <div style={{ display: 'grid', gap: 6, fontSize: 11, color: '#475569' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: '#fff', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                    <span>🩺 Ultrasound &amp; Anomaly</span>
                    <strong style={{ color: '#059669' }}>20 - 30 mins</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: '#fff', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                    <span>☢️ CT Scan &amp; Contrast HSG</span>
                    <strong style={{ color: '#0284c7' }}>30 - 45 mins</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: '#fff', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                    <span>❤️ ECG &amp; Fetal Echo</span>
                    <strong style={{ color: '#d97706' }}>15 - 30 mins</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 8px', background: '#fff', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                    <span>🩸 Pathology Blood Draw</span>
                    <strong style={{ color: '#7c3aed' }}>5 - 10 mins</strong>
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}
      </main>

      {/* On-Call Tele-Consult Booking Drawer for Front Desk Staff */}
      {showOnCallModal && (
        <div
          className="modal-backdrop"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 999999,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)',
            display: 'flex',
            justifyContent: 'flex-end',
            boxSizing: 'border-box'
          }}
          onClick={() => setShowOnCallModal(false)}
        >
          <div
            className="drawer"
            style={{
              position: 'relative',
              zIndex: 1000000,
              width: 500,
              maxWidth: '100vw',
              height: '100%',
              maxHeight: '100vh',
              background: '#ffffff',
              boxShadow: '-12px 0 40px rgba(0, 0, 0, 0.25)',
              display: 'flex',
              flexDirection: 'column',
              boxSizing: 'border-box',
              overflowY: 'auto',
              padding: 'max(20px, env(safe-area-inset-top, 20px)) 24px max(28px, env(safe-area-inset-bottom, 28px))'
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Top Quick Dismiss & Context Strip */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 14px',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: 8,
              marginBottom: 16
            }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#059669', display: 'flex', alignItems: 'center', gap: 6 }}>
                📞 FRONT DESK ON-CALL &amp; TELE-CONSULT
              </span>
              <button
                type="button"
                onClick={() => setShowOnCallModal(false)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '5px 12px',
                  borderRadius: 6,
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#dc2626',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
                aria-label="Close on-call appointment drawer"
              >
                ✕ Close
              </button>
            </div>

            <div className="drawer-header" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ fontSize: 20 }}>Book On-Call Appointment</h2>
                <small style={{ color: '#64748b', fontSize: 12 }}>
                  Directly schedule a patient tele-consultation into an available OPD slot
                </small>
              </div>
            </div>

            {/* Chamber & Facility Context */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 14px',
              borderRadius: 10,
              background: '#f0fdf4',
              border: '1px solid #bbf7d0',
              marginBottom: 16
            }}>
              <div>
                <span style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', color: '#047857' }}>
                  Facility &amp; Front Desk
                </span>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#064e3b' }}>
                  🏥 {clinic?.name || 'Clinic'} · Staff Booking
                </div>
              </div>
              <span style={{
                background: '#059669',
                color: '#fff',
                fontSize: 10,
                fontWeight: 700,
                padding: '3px 8px',
                borderRadius: 12
              }}>
                TELE-BOOKING
              </span>
            </div>

            <form onSubmit={bookOnCallAppointment} className="drawer-body" style={{ gap: 14 }}>
              {/* Patient Name */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                  Patient Full Name *
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="text"
                    required
                    value={onCallPatientName}
                    onChange={e => setOnCallPatientName(e.target.value)}
                    placeholder="E.g., Rajesh Sharma"
                    style={{ paddingLeft: 36, margin: 0 }}
                  />
                  <User size={16} style={{ position: 'absolute', left: 12, top: 12, color: '#94a3b8' }} />
                </div>
              </div>

              {/* Patient Phone */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                  Patient Phone (WhatsApp)
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="tel"
                    value={onCallPatientPhone}
                    onChange={e => setOnCallPatientPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    style={{ paddingLeft: 36, margin: 0 }}
                  />
                  <Phone size={16} style={{ position: 'absolute', left: 12, top: 12, color: '#94a3b8' }} />
                </div>
                <small style={{ fontSize: 10, color: '#64748b', marginTop: 4, display: 'block' }}>
                  WhatsApp confirmation can be sent immediately after booking.
                </small>
              </div>

              {/* Date & Slot Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                    Consultation Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={onCallDate}
                    onChange={e => {
                      setOnCallDate(e.target.value)
                      if (e.target.value !== selectedCalendarDate) {
                        setSelectedCalendarDate(e.target.value)
                      }
                    }}
                    style={{ margin: 0 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                    Time Slot Frame *
                  </label>
                  <select
                    value={onCallSlot}
                    onChange={e => setOnCallSlot(e.target.value)}
                    required
                    style={{ margin: 0 }}
                  >
                    {allDaySlots.map(slot => {
                      const isTaken = appointments.some(apt => {
                        const aptDate = apt.appointmentAt?.slice(0, 10) || (apt.appointment_at ? new Date(apt.appointment_at).toISOString().slice(0, 10) : '')
                        const aptTime = apt.appointmentAt ? new Date(apt.appointmentAt).toTimeString().slice(0, 5) : (apt.appointment_at ? new Date(apt.appointment_at).toTimeString().slice(0, 5) : '')
                        return aptDate === onCallDate && (aptTime === slot.timeKey || apt.slotTimeFrame?.startsWith(slot.timeKey)) && apt.status !== 'cancelled'
                      })
                      return (
                        <option key={slot.timeKey} value={slot.timeKey}>
                          {slot.label} {isTaken ? '⚠️ (Occupied)' : '✓ (Available)'}
                        </option>
                      )
                    })}
                  </select>
                </div>
              </div>

              {/* Chamber & Doctor Assignment */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                  Assign Chamber / Attending Doctor
                </label>
                <select
                  value={onCallChamber}
                  onChange={e => setOnCallChamber(e.target.value)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, margin: 0 }}
                >
                  <option value="">🌐 General OPD Pool (First Available Doctor)</option>
                  {(clinic?.chambers || ['Chamber 1', 'Chamber 2', 'Chamber 3']).map(chName => {
                    const activeDoc = clinic?.activeChambers && Object.values(clinic.activeChambers).find(
                      info => info?.chamber === chName
                    )
                    return (
                      <option key={chName} value={chName}>
                        🚪 {chName} {activeDoc ? `(Dr. ${activeDoc.doctorName})` : ''}
                      </option>
                    )
                  })}
                </select>
              </div>

              {/* Appointment Consultation Channel */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 6, display: 'block' }}>
                  Consultation Channel
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                  {[
                    { id: 'on_call', icon: '📞', title: 'On-Call', subtitle: 'Tele-consult' },
                    { id: 'urgent_on_call', icon: '⚡', title: 'Urgent', subtitle: 'Priority Call' },
                    { id: 'in_person', icon: '🏥', title: 'In-Clinic', subtitle: 'Chamber visit' }
                  ].map(t => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setOnCallType(t.id)}
                      style={{
                        padding: '10px 8px',
                        borderRadius: 10,
                        border: onCallType === t.id ? '2px solid #059669' : '1px solid #cbd5e1',
                        background: onCallType === t.id ? '#ecfdf5' : '#ffffff',
                        cursor: 'pointer',
                        textAlign: 'center'
                      }}
                    >
                      <div style={{ fontSize: 16 }}>{t.icon}</div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: onCallType === t.id ? '#065f46' : '#1e293b' }}>{t.title}</div>
                      <div style={{ fontSize: 9, color: '#64748b' }}>{t.subtitle}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Visit Reason / Notes */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                  Reason for Visit / Caller Note
                </label>
                <textarea
                  rows={2}
                  value={onCallReason}
                  onChange={e => setOnCallReason(e.target.value)}
                  placeholder="E.g., Fever, telephonic triage, lab report follow-up..."
                  style={{ margin: 0, minHeight: 70 }}
                />
              </div>

              <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 14, marginTop: 4, display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="button secondary"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => setShowOnCallModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bookingOnCall}
                  className="button primary"
                  style={{ flex: 2, justifyContent: 'center', background: '#059669', borderColor: '#047857' }}
                >
                  {bookingOnCall ? 'Booking Slot...' : (
                    <>
                      <PhoneCall size={14}/> Confirm On-Call Slot
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Front Desk Delay Broadcast Modal */}
      {showDelayModal && (
        <div
          className="modal-backdrop"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 999999,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            boxSizing: 'border-box'
          }}
          onClick={() => setShowDelayModal(false)}
        >
          <div
            className="modal-panel"
            style={{
              background: '#fff',
              borderRadius: 20,
              maxWidth: 500,
              width: '100%',
              padding: 24,
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              border: '1px solid #e2e8f0',
              maxHeight: '90vh',
              overflowY: 'auto'
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 24 }}>⏱️</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a' }}>
                    Broadcast Queue Delay
                  </h3>
                  <small style={{ color: '#64748b' }}>
                    Instantly notifies all waiting patients &amp; recalculates live ETAs
                  </small>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDelayModal(false)}
                className="icon-button"
                style={{ fontSize: 18, color: '#94a3b8' }}
              >
                ✕
              </button>
            </div>

            {/* Quick Delay Presets */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#475569', display: 'block', marginBottom: 8 }}>
                Expected Delay Time
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                {[15, 20, 30, 45].map(mins => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => { setSelectedDelayPreset(mins); setCustomDelayInput(''); }}
                    style={{
                      padding: '12px 6px',
                      borderRadius: 12,
                      border: `2px solid ${selectedDelayPreset === mins && !customDelayInput ? '#f59e0b' : '#e2e8f0'}`,
                      background: selectedDelayPreset === mins && !customDelayInput ? '#fef3c7' : '#f8fafc',
                      color: selectedDelayPreset === mins && !customDelayInput ? '#92400e' : '#334155',
                      fontWeight: 700,
                      fontSize: 13,
                      cursor: 'pointer',
                      textAlign: 'center',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    +{mins}m
                  </button>
                ))}
              </div>
              <div style={{ marginTop: 8 }}>
                <input
                  type="number"
                  min="1"
                  max="240"
                  placeholder="Or enter custom minutes (e.g. 25, 40)"
                  value={customDelayInput}
                  onChange={e => { setCustomDelayInput(e.target.value); setSelectedDelayPreset(Number(e.target.value) || 0); }}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: '1px solid #cbd5e1',
                    fontSize: 12,
                    boxSizing: 'border-box'
                  }}
                />
              </div>
            </div>

            {/* Reason Presets */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#475569', display: 'block', marginBottom: 8 }}>
                Reason for Delay (Shown to Patients)
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
                {[
                  '🚨 Attending to an urgent emergency case',
                  '🚗 Delayed in transit / hospital rounds',
                  '🔬 Complex clinical consultation in progress',
                  '☕ Doctor on an unscheduled short pause'
                ].map(r => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setCustomDelayReasonInput(r)}
                    style={{
                      textAlign: 'left',
                      padding: '8px 12px',
                      borderRadius: 10,
                      border: `1px solid ${customDelayReasonInput === r ? '#f59e0b' : '#e2e8f0'}`,
                      background: customDelayReasonInput === r ? '#fffbeb' : '#fff',
                      fontSize: 12,
                      color: customDelayReasonInput === r ? '#92400e' : '#334155',
                      cursor: 'pointer',
                      fontWeight: customDelayReasonInput === r ? 600 : 400
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <input
                type="text"
                placeholder="Or type custom reason (e.g. Doctor in emergency surgery)"
                value={customDelayReasonInput}
                onChange={e => setCustomDelayReasonInput(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid #cbd5e1',
                  fontSize: 12,
                  boxSizing: 'border-box'
                }}
              />
            </div>

            {/* Web Push Notification Toggle */}
            <div style={{ marginBottom: 20, padding: 12, background: '#f8fafc', borderRadius: 12, border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 16 }}>📲</span>
                <div>
                  <strong style={{ display: 'block', fontSize: 12, color: '#1e293b' }}>
                    Send Lock-Screen Push Alert
                  </strong>
                  <span style={{ fontSize: 10, color: '#64748b' }}>
                    Alerts patient phones even if browser is closed
                  </span>
                </div>
              </div>
              <input
                type="checkbox"
                checked={notifyPatientsPush}
                onChange={e => setNotifyPatientsPush(e.target.checked)}
                style={{ width: 18, height: 18, cursor: 'pointer', accentColor: '#10b981' }}
              />
            </div>

            {/* Modal Actions */}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
              {Number(clinic?.delayMinutes) > 0 ? (
                <button
                  type="button"
                  onClick={handleClearDelay}
                  disabled={broadcastingDelay}
                  className="button secondary"
                  style={{ color: '#dc2626', borderColor: '#fca5a5' }}
                >
                  Clear Delay
                </button>
              ) : <div></div>}

              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  onClick={() => setShowDelayModal(false)}
                  className="button secondary"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={broadcastingDelay}
                  onClick={() => handleBroadcastDelay(
                    customDelayInput ? Number(customDelayInput) : selectedDelayPreset,
                    customDelayReasonInput || 'Doctor is attending to an urgent matter.'
                  )}
                  className="button primary"
                  style={{ background: '#d97706', borderColor: '#d97706' }}
                >
                  {broadcastingDelay ? 'Broadcasting...' : `Broadcast Delay (${customDelayInput ? `+${customDelayInput}m` : `+${selectedDelayPreset}m`})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
