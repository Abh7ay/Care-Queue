'use client'

import React, { useEffect, useRef, useState, useMemo } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  getDocs,
  getDoc,
  deleteDoc,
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
import { generateNextToken, getTodayDateString } from '../../lib/db'
import { syncClinicSecretAndLookup, syncClinicCodeLookupOnly } from '../../lib/clinicSecretsSync'
import {
  getTokenCalledWhatsAppUrl,
  buildTokenCalledMessage,
  dispatchAutomatedWhatsApp,
  getAppointmentConfirmationWhatsAppUrl,
  buildAppointmentConfirmationMessage
} from '../../lib/whatsapp'
import { sendWebPushNotification } from '../../lib/webpush'
import { triggerProactiveQueueAlerts } from '../../lib/proximityAlert'
import { syncQueueMirror, syncQueueStatusUpdate } from '../../lib/queueStatusSync'
import { Icon, initials, publicAppUrl } from './shared'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  formatTokenDisplay,
  suggestDepartmentFromReason
} from '../../lib/departments'

export const DEFAULT_CHAMBERS = [
  'Chamber 1',
  'Chamber 2',
  'Chamber 3',
  'OPD Room 1',
  'OPD Room 2',
  'Consultation Suite A',
  'Consultation Suite B'
]

export const DIAGNOSTIC_PRESETS = [
  {
    category: 'ultrasound',
    label: 'Ultrasound & Sonography (USG)',
    icon: '🩺',
    rooms: ['Ultrasound Room 1', 'Ultrasound Room 2', 'Radiology Suite'],
    tests: [
      { name: 'Pelvic USG', instructions: 'Full bladder mandatory: Drink 4-5 glasses of water (approx 1L) 1 hour prior to scan. Do not void.' },
      { name: 'Obstetric / Anomaly Scan (Level II)', instructions: 'Moderate hydration. Wear comfortable two-piece clothing.' },
      { name: 'Follicular Study / TVS', instructions: 'Empty bladder completely immediately prior to transvaginal scan.' },
      { name: 'Abdominal USG (Whole Abdomen)', instructions: 'Overnight fasting (6-8 hours) mandatory. No morning tea, milk or breakfast.' },
      { name: 'Doppler Study (Obstetric/Peripheral)', instructions: 'Rest in quiet room 10 minutes prior to scan.' }
    ]
  },
  {
    category: 'ct_xray',
    label: 'CT Scan & X-Ray Diagnostics',
    icon: '☢️',
    rooms: ['CT Scan Suite', 'Digital X-Ray Room', 'Fluoroscopy Chamber'],
    tests: [
      { name: 'CT Abdomen & Pelvis (Contrast)', instructions: '4 hours fasting mandatory. Check serum creatinine report before contrast.' },
      { name: 'HSG (Hysterosalpingography)', instructions: 'Perform on post-menstrual day 7-10. Take mild analgesics 30m prior if advised.' },
      { name: 'Chest X-Ray PA View', instructions: 'Remove all metallic jewelry, necklaces, and body piercings.' }
    ]
  },
  {
    category: 'cardiology',
    label: 'Cardiology Diagnostics',
    icon: '❤️',
    rooms: ['Cardiology Lab Room 1', 'TMT Chamber', 'Echo Suite'],
    tests: [
      { name: '12-Lead ECG', instructions: 'Wear loose clothing. Rest quietly for 5 minutes before lead placement.' },
      { name: 'TMT (Treadmill Stress Test)', instructions: 'Wear comfortable walking/running shoes. Avoid heavy meals 2 hours prior.' },
      { name: 'Fetal Echocardiography', instructions: 'Specialized fetal cardiology examination. Carry all previous antenatal USG reports.' },
      { name: '2D Echocardiogram & Color Doppler', instructions: 'No fasting required. Bring previous ECG/Echo records.' }
    ]
  },
  {
    category: 'pathology',
    label: 'Pathology & Blood Lab',
    icon: '🩸',
    rooms: ['Pathology Phlebotomy Desk', 'Sample Collection Counter'],
    tests: [
      { name: 'Complete Blood Count (CBC) & ESR', instructions: 'Routine blood collection. No fasting required.' },
      { name: 'Fasting Blood Sugar & Lipid Profile', instructions: '10-12 hours strict overnight fasting. Plain water allowed.' },
      { name: 'Serum Beta hCG & Progesterone', instructions: 'STAT emergency pregnancy biomarker test.' },
      { name: 'Thyroid Panel (T3, T4, TSH)', instructions: 'Morning sample preferred before taking thyroid medication.' }
    ]
  }
]

function shiftDate(dateStr, days) {
  if (!dateStr) return getTodayDateString()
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

export default function DoctorApp({ user, signOut, publicAccess = false }) {
  const [queue, setQueue] = useState([])
  const [completedQueue, setCompletedQueue] = useState([])
  const [completedToday, setCompletedToday] = useState(0)
  const [prescriptions, setPrescriptions] = useState([])
  const [activeView, setActiveView] = useState('overview')
  const [clinic, setClinic] = useState(null)
  const [selected, setSelected] = useState(null)
  const [showRx, setShowRx] = useState(false)
  const [toast, setToast] = useState('')
  const [reason, setReason] = useState('')
  const [diagnosis, setDiagnosis] = useState('')
  const [medicine, setMedicine] = useState('')
  const [followUp, setFollowUp] = useState('2 weeks')
  const [showClinic, setShowClinic] = useState(false)
  const [clinicName, setClinicName] = useState('')
  const [clinicSlug, setClinicSlug] = useState('')
  const [staffAccessCode, setStaffAccessCode] = useState('')
  const [openingTime, setOpeningTime] = useState('09:00')
  const [closingTime, setClosingTime] = useState('17:00')
  const [slotDuration, setSlotDuration] = useState(30)
  const [walkInName, setWalkInName] = useState('')
  const [walkInPhone, setWalkInPhone] = useState('')
  const clinicSettingsLoaded = useRef(false)
  const [appointments, setAppointments] = useState([])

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
  const [bookingOnCall, setBookingOnCall] = useState(false)

  const [queueFilter, setQueueFilter] = useState('all')
  const [showPoster, setShowPoster] = useState(false)
  const [linkedStaff, setLinkedStaff] = useState([])
  const [availableClinics, setAvailableClinics] = useState([])
  const [rxDosage, setRxDosage] = useState('1-0-1 (After food)')

  // Diagnostics Routing State
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [diagCategory, setDiagCategory] = useState(DIAGNOSTIC_PRESETS[0].category)
  const [diagTest, setDiagTest] = useState(DIAGNOSTIC_PRESETS[0].tests[0].name)
  const [diagRoom, setDiagRoom] = useState(DIAGNOSTIC_PRESETS[0].rooms[0])
  const [diagPriority, setDiagPriority] = useState('routine') // 'routine' | 'urgent'
  const [diagInstructions, setDiagInstructions] = useState(DIAGNOSTIC_PRESETS[0].tests[0].instructions)
  const [diagAutoComplete, setDiagAutoComplete] = useState(true)
  const [savingDiagnostics, setSavingDiagnostics] = useState(false)

  // Doctor Availability & Off Days State
  const [availabilityStatus, setAvailabilityStatus] = useState('available') // 'available' | 'on_break' | 'off_duty'
  const [availabilityNote, setAvailabilityNote] = useState('')
  const [weeklyOffDays, setWeeklyOffDays] = useState([]) // e.g. ['Sunday']
  const [offDates, setOffDates] = useState([]) // e.g. [{ date: '2026-10-25', reason: 'Conference' }]
  const [newOffDate, setNewOffDate] = useState('')
  const [newOffReason, setNewOffReason] = useState('')

  // Multi-Doctor OPD & Chamber State
  const [activeChamber, setActiveChamber] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('carequeue_doctor_chamber') || 'Chamber 1'
    }
    return 'Chamber 1'
  })
  const [showChamberModal, setShowChamberModal] = useState(false)
  const [newChamberInput, setNewChamberInput] = useState('')
  const [walkInChamberAssign, setWalkInChamberAssign] = useState('my_chamber') // 'my_chamber' | 'pool'
  const [departmentFilter, setDepartmentFilter] = useState('all')
  const [doctorSpecialty, setDoctorSpecialty] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('carequeue_doctor_specialty') || 'all'
    }
    return 'all'
  })

  // Doctor Delay Broadcast State
  const [showDelayModal, setShowDelayModal] = useState(false)
  const [delayMinutes, setDelayMinutes] = useState(0)
  const [delayReason, setDelayReason] = useState('')
  const [selectedDelayPreset, setSelectedDelayPreset] = useState(20)
  const [customDelayInput, setCustomDelayInput] = useState('')
  const [customDelayReasonInput, setCustomDelayReasonInput] = useState('')
  const [notifyPatientsPush, setNotifyPatientsPush] = useState(true)
  const [broadcastingDelay, setBroadcastingDelay] = useState(false)

  useEffect(() => {
    if (!db || publicAccess || !user?.id) return

    let isMounted = true
    let unsubQueue = () => {}
    let unsubRx = () => {}
    let unsubApts = () => {}
    let unsubClinic = () => {}
    let unsubStaff = () => {}

    const initDoctorWorkspace = async () => {
      try {
        // 1. Fetch all clinics in database
        let allClinics = []
        try {
          const snapAll = await getDocs(collection(db, 'clinics'))
          const rawClinics = snapAll.docs.map(d => ({ id: d.id, ...d.data() }))
          allClinics = user.role === 'admin'
            ? rawClinics
            : rawClinics.filter(c =>
                c.id === user.clinicId ||
                c.doctorId === user.id ||
                c.doctor_id === user.id ||
                Boolean(c.activeChambers?.[user.id])
              )
          if (isMounted) setAvailableClinics(allClinics)
        } catch (e) {
          console.warn('Clinics listing notice:', e.message)
        }

        if (!isMounted) return

        let currentClinic = null

        // A. Check localStorage if doctor previously chose one of their authorized clinics
        const savedClinicId = typeof window !== 'undefined' ? localStorage.getItem('carequeue_doctor_clinic_id') : null
        if (savedClinicId && allClinics.length > 0) {
          currentClinic = allClinics.find(c => c.id === savedClinicId) || null
        }

        // B. Check user.clinicId in profile
        if (!currentClinic && user.clinicId) {
          currentClinic = allClinics.find(c => c.id === user.clinicId) || null
          if (!currentClinic) {
            try {
              const assignedDoc = await getDoc(doc(db, 'clinics', user.clinicId))
              if (assignedDoc.exists()) {
                currentClinic = { id: assignedDoc.id, ...assignedDoc.data() }
                allClinics = [currentClinic, ...allClinics]
                if (isMounted) setAvailableClinics(allClinics)
              }
            } catch (e) {
              console.warn('Clinic lookup from user.clinicId notice:', e.message)
            }
          }
        }

        // C. Check if doctor is registered in activeChambers of an authorized clinic
        if (!currentClinic && allClinics.length > 0) {
          const chamberMatch = allClinics.find(c => {
            const ac = c.activeChambers
            return ac && Boolean(ac[user.id])
          })
          if (chamberMatch) {
            currentClinic = chamberMatch
          }
        }

        // D. Check clinic where user is the designated doctorId
        if (!currentClinic && allClinics.length > 0) {
          const docMatch = allClinics.find(c => c.doctorId === user.id || c.doctor_id === user.id)
          if (docMatch) {
            currentClinic = docMatch
          }
        }

        // E. Admin fallback to first clinic if admin has none selected
        if (!currentClinic && user.role === 'admin' && allClinics.length > 0) {
          currentClinic = allClinics[0]
        }

        // G. Only if database is completely empty, create a new clinic
        if (!currentClinic) {
          const defaultSlug = `clinic-${user.id.replace(/[^a-z0-9]/gi, '').slice(0, 10).toLowerCase()}`
          // Use CSPRNG (not Math.random) for staff access codes
          const secureBytes = new Uint8Array(6)
          crypto.getRandomValues(secureBytes)
          const secureCode = 'DESK-' + Array.from(secureBytes, b => b.toString(36)).join('').toUpperCase().slice(0, 8)
          const newDocRef = await addDoc(collection(db, 'clinics'), {
            doctorId: user.id,
            name: `${user.full_name || 'My'} Clinic`,
            slug: defaultSlug,
            openingTime: '09:00',
            closingTime: '17:00',
            slotDurationMinutes: 30,
            availabilityStatus: 'available',
            availabilityNote: '',
            isAvailable: true,
            weeklyOffDays: ['Sunday'],
            offDates: [],
            chambers: DEFAULT_CHAMBERS,
            activeChambers: {},
            createdAt: serverTimestamp()
          })
          // Write access code to protected subcollection + deterministic lookup index (never public clinics doc)
          await syncClinicSecretAndLookup(db, newDocRef.id, secureCode)
          const createdSnap = await getDoc(newDocRef)
          currentClinic = { id: createdSnap.id, ...createdSnap.data(), staffAccessCode: secureCode }
        } else {
          // Load staff access code from protected clinic_secrets collection
          try {
            const secretSnap = await getDoc(doc(db, 'clinic_secrets', currentClinic.id))
            if (secretSnap.exists() && secretSnap.data()?.staffAccessCode) {
              const existingCode = secretSnap.data().staffAccessCode
              currentClinic.staffAccessCode = existingCode
              await syncClinicCodeLookupOnly(db, currentClinic.id, existingCode)
            } else if (currentClinic.staffAccessCode || currentClinic.staff_access_code) {
              const legacyCode = (currentClinic.staffAccessCode || currentClinic.staff_access_code).trim().toUpperCase()
              await syncClinicSecretAndLookup(db, currentClinic.id, legacyCode)
              // Strip legacy access code from public clinics document
              await updateDoc(doc(db, 'clinics', currentClinic.id), {
                staffAccessCode: null,
                staff_access_code: null
              }).catch(() => {})
              currentClinic.staffAccessCode = legacyCode
            } else {
              const secureBytes = new Uint8Array(6)
              crypto.getRandomValues(secureBytes)
              const newCode = 'DESK-' + Array.from(secureBytes, b => b.toString(36)).join('').toUpperCase().slice(0, 8)
              await syncClinicSecretAndLookup(db, currentClinic.id, newCode)
              currentClinic.staffAccessCode = newCode
            }
          } catch (e) {
            console.warn('Could not load clinic_secrets:', e.message)
            currentClinic.staffAccessCode = currentClinic.staffAccessCode || currentClinic.staff_access_code || ''
          }
        }

        if (!isMounted) return
        setClinic(currentClinic)
        if (currentClinic?.id && typeof window !== 'undefined') {
          localStorage.setItem('carequeue_doctor_clinic_id', currentClinic.id)
        }

        // Auto-select doctor's assigned chamber if set in clinic activeChambers
        let chamberToUse = activeChamber
        if (currentClinic?.activeChambers?.[user.id]?.chamber) {
          chamberToUse = currentClinic.activeChambers[user.id].chamber
          setActiveChamber(chamberToUse)
          if (typeof window !== 'undefined') {
            localStorage.setItem('carequeue_doctor_chamber', chamberToUse)
          }
        }

        setAvailabilityStatus(currentClinic.availabilityStatus || 'available')
        setAvailabilityNote(currentClinic.availabilityNote || '')
        setWeeklyOffDays(currentClinic.weeklyOffDays || [])
        setOffDates(currentClinic.offDates || [])
        setDelayMinutes(Number(currentClinic.delayMinutes) || 0)
        setDelayReason(currentClinic.delayReason || '')
        if (currentClinic.delayReason) setCustomDelayReasonInput(currentClinic.delayReason)

        // Sync doctor active chamber occupancy to clinic
        try {
          await updateDoc(doc(db, 'clinics', currentClinic.id), {
            [`activeChambers.${user.id}`]: {
              doctorId: user.id,
              doctorName: user.full_name || 'Doctor',
              chamber: chamberToUse,
              status: currentClinic.availabilityStatus || 'available',
              lastUpdated: new Date().toISOString()
            }
          })
        } catch (e) {
          console.warn('Initial chamber sync notice:', e.message)
        }

        if (!isMounted) return

        if (!clinicSettingsLoaded.current) {
          setStaffAccessCode(currentClinic.staffAccessCode || '')
          setClinicName(currentClinic.name || '')
          setClinicSlug(currentClinic.slug || '')
          setOpeningTime(currentClinic.openingTime || '09:00')
          setClosingTime(currentClinic.closingTime || '17:00')
          setSlotDuration(currentClinic.slotDurationMinutes || 30)
          clinicSettingsLoaded.current = true
        }

        // Real-time listener on clinic document
        unsubClinic = onSnapshot(doc(db, 'clinics', currentClinic.id), snap => {
          if (snap.exists()) {
            const data = snap.data()
            setClinic(cur => ({ ...cur, ...data }))
            if (data.availabilityStatus) setAvailabilityStatus(data.availabilityStatus)
            if (data.availabilityNote !== undefined) setAvailabilityNote(data.availabilityNote)
            if (data.weeklyOffDays) setWeeklyOffDays(data.weeklyOffDays)
            if (data.offDates) setOffDates(data.offDates)
            if (data.delayMinutes !== undefined) setDelayMinutes(Number(data.delayMinutes) || 0)
            if (data.delayReason !== undefined) setDelayReason(data.delayReason || '')
          }
        }, err => console.warn('Clinic listener notice:', err.message))

        // 2. Realtime listener on queue entries
        const qQueue = query(
          collection(db, 'queue_entries'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubQueue = onSnapshot(qQueue, snapshot => {
          const allEntries = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          allEntries.sort((a, b) => (a.tokenNumber || 0) - (b.tokenNumber || 0))

          const startOfDay = new Date()
          startOfDay.setHours(0, 0, 0, 0)

          const active = allEntries.filter(item => ['waiting', 'called', 'on_hold', 'in_consultation'].includes(item.status))
          const todayStr = getTodayDateString()
          const completed = allEntries.filter(item => {
            if (item.status !== 'completed') return false
            if (item.entryDate) return item.entryDate === todayStr
            const t = item.checkedInAt?.toMillis ? item.checkedInAt.toMillis() : new Date(item.checkedInAt || 0).getTime()
            return t >= startOfDay.getTime()
          })

          setQueue(active)
          setCompletedQueue(completed)
          setCompletedToday(completed.length)
          setSelected(cur => active.find(item => item.id === cur?.id) || active[0] || null)
        }, err => console.warn('Doctor Queue listener notice:', err.message))

        // 3. Realtime listener on prescriptions
        const qRx = query(
          collection(db, 'prescriptions'),
          where('doctorId', '==', user.id)
        )
        unsubRx = onSnapshot(qRx, snapshot => {
          const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          items.sort((a, b) => {
            const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : new Date(a.createdAt || 0).getTime()
            const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : new Date(b.createdAt || 0).getTime()
            return timeB - timeA
          })
          setPrescriptions(items)
        }, err => console.warn('Doctor Rx listener notice:', err.message))

        // 4. Realtime listener on appointments
        const qApts = query(
          collection(db, 'appointments'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubApts = onSnapshot(qApts, snapshot => {
          const items = snapshot.docs.map(d => ({ id: d.id, ...d.data() }))
          items.sort((a, b) => new Date(a.appointmentAt || 0).getTime() - new Date(b.appointmentAt || 0).getTime())
          setAppointments(items)
        }, err => console.warn('Doctor Appointments listener notice:', err.message))

        // 5. Realtime listener for connected front desk staff members
        const qStaff = query(
          collection(db, 'clinic_staff'),
          where('clinicId', '==', currentClinic.id)
        )
        unsubStaff = onSnapshot(qStaff, async snapshot => {
          try {
            const members = []
            for (const docSnap of snapshot.docs) {
              const staffData = docSnap.data()
              let memberName = staffData.staffName || 'Staff Member'
              let memberPhone = staffData.staffPhone || ''
              if (staffData.staffId) {
                try {
                  const pDoc = await getDoc(doc(db, 'profiles', staffData.staffId))
                  if (pDoc.exists()) {
                    const p = pDoc.data()
                    memberName = p.fullName || p.full_name || memberName
                    memberPhone = p.phone || memberPhone
                  }
                } catch {}
              }
              members.push({
                id: docSnap.id,
                ...staffData,
                memberName,
                memberPhone
              })
            }
            if (isMounted) setLinkedStaff(members)
          } catch (err) {
            console.warn('Doctor staff listener notice:', err.message)
          }
        }, err => console.warn('Doctor staff listener notice:', err.message))
      } catch (err) {
        if (isMounted) setToast(err?.message || 'Error loading clinic data')
      }
    }

    initDoctorWorkspace()

    return () => {
      isMounted = false
      unsubQueue()
      unsubRx()
      unsubApts()
      unsubClinic()
      unsubStaff()
    }
  }, [user.id, user.clinicId, publicAccess])

  const switchClinic = targetClinicId => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('carequeue_doctor_clinic_id', targetClinicId)
    }
    window.location.reload()
  }

  // Availability handlers
  const updateDoctorStatus = async (status, note = '') => {
    setAvailabilityStatus(status)
    setAvailabilityNote(note)
    const isAvail = status === 'available'

    if (clinic && db && !publicAccess) {
      try {
        await updateDoc(doc(db, 'clinics', clinic.id), {
          availabilityStatus: status,
          availabilityNote: note || '',
          isAvailable: isAvail,
          updatedAt: serverTimestamp()
        })
        setClinic(cur => ({ ...cur, availabilityStatus: status, availabilityNote: note, isAvailable: isAvail }))
        const label = status === 'available' ? 'Available' : status === 'on_break' ? 'On Break' : 'Off-Duty'
        setToast(`Doctor status updated to ${label}`)
        setTimeout(() => setToast(''), 3000)
      } catch (err) {
        setToast(err?.message || 'Failed to update status')
      }
    }
  }

  // Broadcast queue delay to all waiting patient screens & push notifications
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
        delayBroadcastBy: user?.full_name || 'Doctor'
      })

      setClinic(prev => ({
        ...prev,
        delayMinutes: mins,
        delayReason: mins > 0 ? reasonText : '',
        delayActive: mins > 0
      }))
      setDelayMinutes(mins)
      setDelayReason(mins > 0 ? reasonText : '')

      // Send silent web push broadcast to all subscribed patients for this clinic
      if (mins > 0 && notifyPatientsPush) {
        sendWebPushNotification({
          clinicId: clinic.id,
          title: `⚠️ Doctor Delayed (~${mins} mins)`,
          body: `${reasonText} Your queue token is reserved.`,
          tag: 'doctor-delay',
          url: `/queue/${clinic.slug || 'clinic'}`
        }).catch(e => console.warn('Push delay notice:', e.message))
      }

      setShowDelayModal(false)
      setToast(
        mins > 0
          ? `📢 Delay broadcasted (+${mins} mins) to all patient screens & queue!`
          : '🟢 Queue delay cleared. Back on regular schedule!'
      )
      setTimeout(() => setToast(''), 4000)
    } catch (err) {
      setToast(err?.message || 'Failed to update delay')
    } finally {
      setBroadcastingDelay(false)
    }
  }

  const handleClearDelay = async () => {
    await handleBroadcastDelay(0, '')
  }

  const toggleWeeklyOffDay = async dayName => {
    const updated = weeklyOffDays.includes(dayName)
      ? weeklyOffDays.filter(d => d !== dayName)
      : [...weeklyOffDays, dayName]

    setWeeklyOffDays(updated)
    if (clinic && db && !publicAccess) {
      try {
        await updateDoc(doc(db, 'clinics', clinic.id), {
          weeklyOffDays: updated,
          updatedAt: serverTimestamp()
        })
        setClinic(cur => ({ ...cur, weeklyOffDays: updated }))
        setToast(`${dayName} set as ${updated.includes(dayName) ? 'Off Day' : 'Working Day'}`)
        setTimeout(() => setToast(''), 3000)
      } catch (err) {
        setToast(err?.message || 'Failed to update weekly off schedule')
      }
    }
  }

  const handleAddOffDate = async e => {
    e.preventDefault()
    if (!newOffDate) return setToast('Select a date to mark off.')
    const existing = offDates.find(d => (typeof d === 'string' ? d : d.date) === newOffDate)
    if (existing) return setToast('This date is already scheduled as an off day.')

    const newEntry = { date: newOffDate, reason: newOffReason.trim() || 'Leave' }
    const updated = [...offDates, newEntry].sort((a, b) => {
      const da = typeof a === 'string' ? a : a.date
      const db = typeof b === 'string' ? b : b.date
      return da.localeCompare(db)
    })

    setOffDates(updated)
    setNewOffDate('')
    setNewOffReason('')

    if (clinic && db && !publicAccess) {
      try {
        await updateDoc(doc(db, 'clinics', clinic.id), {
          offDates: updated,
          updatedAt: serverTimestamp()
        })
        setClinic(cur => ({ ...cur, offDates: updated }))
        setToast(`Marked ${newOffDate} as scheduled off date`)
        setTimeout(() => setToast(''), 3000)
      } catch (err) {
        setToast(err?.message || 'Failed to save off date')
      }
    }
  }

  const handleRemoveOffDate = async dateStr => {
    const updated = offDates.filter(d => (typeof d === 'string' ? d : d.date) !== dateStr)
    setOffDates(updated)

    if (clinic && db && !publicAccess) {
      try {
        await updateDoc(doc(db, 'clinics', clinic.id), {
          offDates: updated,
          updatedAt: serverTimestamp()
        })
        setClinic(cur => ({ ...cur, offDates: updated }))
        setToast(`Removed ${dateStr} from off schedule`)
        setTimeout(() => setToast(''), 3000)
      } catch (err) {
        setToast(err?.message || 'Failed to remove off date')
      }
    }
  }

  const switchChamber = async chamberName => {
    const target = chamberName?.trim()
    if (!target) return
    setActiveChamber(target)
    if (typeof window !== 'undefined') {
      localStorage.setItem('carequeue_doctor_chamber', target)
    }
    setToast(`Consulting room set to ${target}`)

    if (clinic && db && !publicAccess && user?.id) {
      try {
        const chamberPayload = {
          doctorId: user.id,
          doctorName: user.full_name || 'Doctor',
          chamber: target,
          status: availabilityStatus,
          currentToken: currentPatient?.tokenNumber || currentPatient?.token_number || null,
          currentPatientName: currentPatient?.patientName || currentPatient?.patient?.full_name || null,
          lastUpdated: new Date().toISOString()
        }
        await updateDoc(doc(db, 'clinics', clinic.id), {
          [`activeChambers.${user.id}`]: chamberPayload
        })
      } catch (err) {
        console.warn('Failed to sync chamber to clinic:', err.message)
      }
    }
  }

  const addNewChamber = async e => {
    e.preventDefault()
    if (!newChamberInput.trim()) return
    const customChamber = newChamberInput.trim()
    const existingChambers = clinic?.chambers || DEFAULT_CHAMBERS
    const updated = Array.from(new Set([...existingChambers, customChamber]))

    await switchChamber(customChamber)
    setNewChamberInput('')

    if (clinic && db && !publicAccess) {
      try {
        await updateDoc(doc(db, 'clinics', clinic.id), {
          chambers: updated
        })
        setClinic(cur => ({ ...cur, chambers: updated }))
      } catch (err) {
        console.warn('Failed to save chamber list to clinic:', err.message)
      }
    }
  }

  const updateStatus = async (entry, status, holdReason = 'Patient not present when called') => {
    if (db && !publicAccess) {
      try {
        const updatePayload = {
          status,
          ...(status === 'called' ? {
            calledAt: serverTimestamp(),
            calledChamber: activeChamber,
            calledByDoctorId: user?.id || null,
            calledByDoctorName: user?.full_name || 'Doctor'
          } : {}),
          ...(status === 'on_hold' ? {
            holdAt: serverTimestamp(),
            holdReason: holdReason || 'Patient not present when called'
          } : {}),
          ...(status === 'completed' ? { completedAt: serverTimestamp() } : {})
        }

        const entryRef = doc(db, 'queue_entries', entry.id)
        if (status === 'called') {
          // Atomically check that patient is still 'waiting' or 'on_hold' before claiming
          await runTransaction(db, async (tx) => {
            const snap = await tx.get(entryRef)
            if (!snap.exists()) throw new Error('Patient record not found')
            const data = snap.data()
            if (data.status !== 'waiting' && data.status !== 'on_hold') {
              const who = data.calledChamber ? `Chamber ${data.calledChamber}` : (data.calledByDoctorName || 'another doctor')
              throw new Error(`Patient already called to ${who}`)
            }
            tx.update(entryRef, updatePayload)
          })
        } else {
          await updateDoc(entryRef, updatePayload)
        }

        // Apply state locally on transaction success
        setQueue(items => items.map(item => item.id === entry.id ? {
          ...item,
          status,
          ...(status === 'called' ? { calledChamber: activeChamber, calledByDoctorId: user?.id, calledByDoctorName: user?.full_name || 'Doctor' } : {}),
          ...(status === 'on_hold' ? { holdAt: new Date().toISOString(), holdReason: holdReason || 'Patient not present when called' } : {})
        } : item))

        syncQueueStatusUpdate(db, entry, {
          status,
          ...(status === 'called' ? {
            calledChamber: activeChamber,
            calledByDoctorName: user?.full_name || 'Doctor'
          } : {})
        }).catch(() => {})

        // Sync active chamber occupancy on clinic
        if (clinic?.id && user?.id) {
          const isChamberAvailable = status === 'completed' || status === 'on_hold' || status === 'waiting'
          const chamberPayload = {
            doctorId: user.id,
            doctorName: user.full_name || 'Doctor',
            chamber: activeChamber,
            status: isChamberAvailable ? 'available' : status,
            currentToken: isChamberAvailable ? null : (entry.tokenNumber || entry.token_number || null),
            currentPatientName: isChamberAvailable ? null : (entry.patientName || entry.patient?.full_name || 'Patient'),
            lastUpdated: new Date().toISOString()
          }
          await updateDoc(doc(db, 'clinics', clinic.id), {
            [`activeChambers.${user.id}`]: chamberPayload
          })
        }

        if (status === 'on_hold') {
          setToast(`Token ${formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)} placed ON HOLD. Chamber is free for next patient.`)
        } else if (status === 'called' && entry.status === 'on_hold') {
          setToast(`Recalled Token ${formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)} to ${activeChamber}.`)
        }

        if (status === 'completed') {
          // Sync any linked appointment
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

        if (status === 'called') {
          // 1. Dispatch Instant Web Push Notification (Lock-screen alert)
          sendWebPushNotification({
            clinicId: clinic?.id,
            queueEntryId: entry.id,
            tokenNumber: entry.tokenNumber || entry.token_number || 1,
            patientId: entry.patientId || entry.patient_id,
            title: `📳 Token ${formatTokenDisplay(entry.tokenNumber || entry.token_number || 1, entry.departmentPrefix)}: Doctor is Calling!`,
            body: `Please proceed to 🚪 ${activeChamber}. Dr. ${user?.full_name || 'Doctor'} is ready for your consultation.`,
            url: `/check-in/${clinic?.slug || 'clinic'}`,
            tag: `token-called-${entry.id}`
          }).catch(err => console.warn('Web push dispatch error:', err))

          // 2. Dispatch WhatsApp alert if patient opted in
          const pPhone = entry.patientPhone || entry.patient?.phone || entry.phone
          const whatsappAllowed = entry.consentRecord?.whatsappOptIn !== false
          if (pPhone && whatsappAllowed) {
            const callMsg = buildTokenCalledMessage({
              patientName: entry.patientName || entry.patient?.full_name || 'Patient',
              tokenNumber: entry.tokenNumber || entry.token_number || 1,
              departmentPrefix: entry.departmentPrefix,
              doctorName: user?.full_name || 'Dr. Consultant',
              roomNumber: activeChamber,
              clinicName: clinic?.name || 'Clinic'
            })
            dispatchAutomatedWhatsApp({ phone: pPhone, message: callMsg }).catch(() => {})
          }
        }

        // 3. Proactive 2-Patients-Away Queue Alert (Department-isolated & atomic idempotent)
        triggerProactiveQueueAlerts({
          db,
          clinic,
          queueEntries: queue,
          updatedEntry: entry,
          newStatus: status,
          actorChamber: activeChamber
        }).then(notified => {
          if (notified?.length) {
            const tokens = notified.map(n => `${n.tokenDisplay} (${n.aheadCount} ahead)`).join(', ')
            setToast(`🔔 Proactive reminder sent to ${tokens}`)
          }
        }).catch(() => {})
      } catch (err) {
        setToast(err?.message || 'Failed to update status')
      }
    }
  }

  const currentPatient = queue.find(item => item.status === 'in_consultation' || item.status === 'called') || null
  const nextPatient = queue.find(item => item.status === 'waiting') || null

  const savePrescription = async () => {
    if (!selected) return setToast('Select a patient before saving the prescription.')

    const targetPatientId = selected.patientId || selected.patient_id || null
    const targetPatientName = selected.patientName || selected.patient?.full_name || 'Patient'
    const tokenNum = selected.tokenNumber || selected.token_number || 1

    const medicinesList = medicine
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => ({ name: line, dosage: rxDosage }))

    try {
      if (db && !publicAccess && clinic) {
        const rxRef = await addDoc(collection(db, 'prescriptions'), {
          clinicId: clinic.id,
          clinicName: clinic.name,
          doctorId: user.id,
          doctorName: user.full_name || 'Doctor',
          patientId: targetPatientId,
          patientName: targetPatientName,
          patientPhone: selected.patientPhone || null,
          tokenNumber: tokenNum,
          queueEntryId: selected.id || null,
          diagnosis,
          medicines: medicinesList,
          followUp,
          dispensingStatus: 'pending',
          createdAt: serverTimestamp()
        })

        if (selected.id) {
          await updateDoc(doc(db, 'queue_entries', selected.id), {
            status: 'completed',
            hasPrescription: true,
            prescriptionId: rxRef.id,
            completedAt: serverTimestamp()
          })

          setQueue(items => items.map(item => item.id === selected.id ? { ...item, status: 'completed' } : item))
        }
      }
      setShowRx(false)
      setToast(`Prescription for Token ${formatTokenDisplay(tokenNum || 1, selected?.departmentPrefix)} sent to Pharmacy Staff!`)
      setDiagnosis('')
      setMedicine('')
      setTimeout(() => setToast(''), 4500)
    } catch (err) {
      setToast(err?.message || 'Failed to send prescription')
    }
  }

  const openDiagnosticsModal = patient => {
    if (patient) setSelected(patient)
    const initialPreset = DIAGNOSTIC_PRESETS[0]
    setDiagCategory(initialPreset.category)
    setDiagTest(initialPreset.tests[0].name)
    setDiagRoom(initialPreset.rooms[0])
    setDiagInstructions(initialPreset.tests[0].instructions)
    setDiagPriority('routine')
    setDiagAutoComplete(true)
    setShowDiagnostics(true)
  }

  const handleCategoryChange = catKey => {
    setDiagCategory(catKey)
    const preset = DIAGNOSTIC_PRESETS.find(p => p.category === catKey)
    if (preset) {
      setDiagTest(preset.tests[0].name)
      setDiagRoom(preset.rooms[0])
      setDiagInstructions(preset.tests[0].instructions)
    }
  }

  const handleTestChange = testName => {
    setDiagTest(testName)
    const preset = DIAGNOSTIC_PRESETS.find(p => p.category === diagCategory)
    const matchedTest = preset?.tests.find(t => t.name === testName)
    if (matchedTest) {
      setDiagInstructions(matchedTest.instructions)
    }
  }

  const saveDiagnosticsOrder = async e => {
    if (e) e.preventDefault()
    if (!selected) return
    setSavingDiagnostics(true)
    try {
      const tokenNum = selected.tokenNumber || selected.token_number || 1
      const formattedToken = formatTokenDisplay(tokenNum, selected.departmentPrefix)
      const patientDisplayName = selected.patientName || selected.patient?.full_name || 'Patient'
      const patientPhoneNum = selected.patientPhone || selected.patient_phone || selected.patient?.phone || ''

      if (db && !publicAccess && clinic?.id) {
        await addDoc(collection(db, 'diagnostics_orders'), {
          clinicId: clinic.id,
          clinicName: clinic.name || 'Clinic',
          doctorId: user?.id || 'doc',
          doctorName: user?.full_name || 'Dr. ' + (user?.name || 'Doctor'),
          patientId: selected.patientId || selected.id,
          patientName: patientDisplayName,
          patientPhone: patientPhoneNum,
          tokenNumber: tokenNum,
          formattedToken: formattedToken,
          queueEntryId: selected.id,
          testCategory: diagCategory,
          testName: diagTest,
          roomName: diagRoom,
          priority: diagPriority,
          instructions: diagInstructions,
          status: 'pending',
          createdAt: serverTimestamp()
        })

        if (selected.id) {
          await updateDoc(doc(db, 'queue_entries', selected.id), {
            hasDiagnostics: true,
            diagnosticStatus: 'pending',
            diagnosticCategory: diagCategory,
            diagnosticTest: diagTest,
            diagnosticRoom: diagRoom,
            diagnosticInstructions: diagInstructions,
            diagnosticPriority: diagPriority,
            ...(diagAutoComplete ? { status: 'completed', completedAt: serverTimestamp() } : {})
          })
          if (diagAutoComplete) {
            setQueue(items => items.map(item => item.id === selected.id ? { ...item, status: 'completed' } : item))
          }
        }
      }

      setShowDiagnostics(false)
      setToast(`Token ${formattedToken} routed to ${diagRoom} for ${diagTest}!`)
      setTimeout(() => setToast(''), 4500)
    } catch (err) {
      console.error('Error routing diagnostics:', err)
      setToast(err?.message || 'Failed to route diagnostics')
    } finally {
      setSavingDiagnostics(false)
    }
  }

  const checkIn = async e => {
    e.preventDefault()
    if (!reason.trim()) return
    const pName = walkInName.trim() || 'Walk-in Patient'
    const pPhone = walkInPhone.trim() || null
    const isMyChamber = walkInChamberAssign === 'my_chamber'

    try {
      if (!clinic || !db) {
        return setToast('Clinic workspace is loading. Please wait a moment.')
      }
      const deptObj = getDepartmentById(doctorSpecialty) ||
                      getDepartmentById(suggestDepartmentFromReason(reason.trim())) ||
                      DEFAULT_DEPARTMENTS[0]
      const token = await generateNextToken(clinic.id, deptObj.id)
      const docWalkInPayload = {
        clinicId: clinic.id,
        patientId: null,
        patientName: pName,
        patientPhone: pPhone,
        visitReason: reason.trim(),
        department: deptObj.id,
        departmentName: deptObj.shortName,
        departmentPrefix: deptObj.prefix,
        departmentIcon: deptObj.icon,
        departmentColor: deptObj.color,
        departmentBg: deptObj.bg,
        departmentBorder: deptObj.border,
        tokenNumber: token,
        status: 'waiting',
        assignedDoctorId: isMyChamber ? (user?.id || null) : null,
        assignedDoctorName: isMyChamber ? (user?.full_name || 'Doctor') : null,
        assignedChamber: isMyChamber ? activeChamber : deptObj.defaultChamber,
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp()
      }
      const addedRef = await addDoc(collection(db, 'queue_entries'), docWalkInPayload)
      await syncQueueMirror(db, addedRef.id, docWalkInPayload)
      setToast(`Token ${formatTokenDisplay(token, deptObj.prefix)} added to ${isMyChamber ? activeChamber : 'General OPD'}`)
    } catch (err) {
      setToast(err?.message || 'Could not add patient to queue')
    }
    setReason('')
    setWalkInName('')
    setWalkInPhone('')
    setTimeout(() => setToast(''), 3000)
  }

  const admitAppointment = async appointment => {
    if (!clinic || !db) return
    try {
      const aptDept = getDepartmentById(appointment.department) ||
                      getDepartmentById(suggestDepartmentFromReason(appointment.visitReason)) ||
                      DEFAULT_DEPARTMENTS[0]
      const token = await generateNextToken(clinic.id, aptDept.id)
      const admitPayload = {
        clinicId: clinic.id,
        patientId: appointment.patientId || null,
        patientName: appointment.patientName || 'Patient',
        patientPhone: appointment.patientPhone || null,
        visitReason: appointment.visitReason || 'Scheduled appointment',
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
        assignedChamber: appointment.chamber || activeChamber || aptDept.defaultChamber,
        entryDate: getTodayDateString(),
        checkedInAt: serverTimestamp()
      }
      const newEntryRef = await addDoc(collection(db, 'queue_entries'), admitPayload)
      await syncQueueMirror(db, newEntryRef.id, admitPayload)

      await updateDoc(doc(db, 'appointments', appointment.id), {
        status: 'arrived',
        queueEntryId: newEntryRef.id,
        tokenNumber: token
      })

      setToast(`Admitted ${appointment.patientName || 'patient'} to live queue (Token ${formatTokenDisplay(token, aptDept.prefix)})`)
      setTimeout(() => setToast(''), 3500)
    } catch (err) {
      setToast(err?.message || 'Failed to admit appointment')
    }
  }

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
      const label = `${startHour}:${startMinute} - ${endHour}:${endMinute}`
      slots.push({ timeKey, label, startHour, startMinute, endHour, endMinute })
    }
    return slots
  }, [clinic?.openingTime, clinic?.closingTime, clinic?.slotDurationMinutes])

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
    const [y, m, d] = selectedCalendarDate.split('-').map(Number)
    const dt = new Date(y, m - 1, d)
    const dayName = dt.toLocaleDateString('en-US', { weekday: 'long' })
    if (clinic.weeklyOffDays?.includes(dayName)) {
      return { isOff: true, reason: `Weekly recurring off day (${dayName})` }
    }
    const match = clinic.offDates?.find(off => (typeof off === 'string' ? off : off.date) === selectedCalendarDate)
    if (match) {
      return { isOff: true, reason: typeof match === 'object' && match.reason ? match.reason : 'Scheduled doctor leave' }
    }
    return { isOff: false, reason: '' }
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
      return setToast('Please enter the patient name.')
    }
    if (!onCallDate || !onCallSlot) {
      return setToast('Please select an appointment date and slot.')
    }

    const appointmentAt = `${onCallDate}T${onCallSlot}:00`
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

      const appointmentPayload = {
        clinicId: clinic.id,
        clinicName: clinic.name || 'Clinic',
        patientName: pName,
        patientPhone: pPhone,
        patientId: null,
        appointmentAt,
        slotTimeFrame,
        visitReason: onCallReason.trim() || 'On-call telephonic consultation',
        status: 'scheduled',
        source: 'on_call',
        type: onCallType || 'on_call',
        doctorId: user?.id || null,
        doctorName: user?.full_name || 'Doctor',
        chamber: activeChamber || 'Chamber 1',
        createdBy: user?.id || null,
        createdByName: user?.full_name || 'Doctor',
        createdAt: serverTimestamp()
      }

      const newAptRef = await addDoc(collection(db, 'appointments'), appointmentPayload)

      try {
        const slotKey = `${clinic.id}_${appointmentAt.replace(/[:.]/g, '-')}`
        await setDoc(doc(db, 'clinic_slots', slotKey), {
          clinicId: clinic.id,
          appointmentAt,
          status: 'scheduled',
          doctorId: user?.id || null,
          source: 'on_call',
          createdAt: serverTimestamp()
        })
      } catch (err) {
        console.warn('clinic_slots sync notice:', err.message)
      }

      if (cleanPhone) {
        try {
          const checkInKey = `${clinic.id}_${cleanPhone.slice(-10)}_${appointmentAt.slice(0, 10)}`
          await setDoc(doc(db, 'appointment_checkins', checkInKey), {
            clinicId: clinic.id,
            appointmentId: newAptRef.id,
            patientName: pName,
            patientPhone: cleanPhone,
            appointmentAt,
            visitReason: pReason || 'On-call Appointment',
            doctorName: user?.full_name || 'Doctor',
            status: 'scheduled',
            tokenNumber: null,
            queueEntryId: null,
            createdAt: serverTimestamp()
          })
        } catch (checkInErr) {
          console.warn('appointment_checkins sync notice:', checkInErr.message)
        }
      }

      setToast(`On-call appointment booked for ${pName} at ${onCallSlot}`)
      setOnCallPatientName('')
      setOnCallPatientPhone('')
      setOnCallReason('')
      setShowOnCallModal(false)
      setTimeout(() => setToast(''), 3500)
    } catch (err) {
      setToast(err?.message || 'Failed to book on-call appointment')
    } finally {
      setBookingOnCall(false)
    }
  }

  const cancelClinicAppointment = async (appointmentId, appointmentAt) => {
    if (!clinic || !db) return
    const proceed = window.confirm('Are you sure you want to cancel this appointment and free the slot?')
    if (!proceed) return
    try {
      await updateDoc(doc(db, 'appointments', appointmentId), {
        status: 'cancelled',
        cancelledAt: serverTimestamp()
      })
      if (appointmentAt) {
        try {
          const slotKey = `${clinic.id}_${appointmentAt.replace(/[:.]/g, '-')}`
          await deleteDoc(doc(db, 'clinic_slots', slotKey))
        } catch {}
      }
      setToast('Appointment cancelled and slot freed.')
      setTimeout(() => setToast(''), 3000)
    } catch (err) {
      setToast(err?.message || 'Failed to cancel appointment')
    }
  }

  const saveClinic = async e => {
    e.preventDefault()
    const cleanSlug = clinicSlug.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    if (!clinicName.trim()) return setToast('Enter a clinic name before saving')
    if (!cleanSlug) return setToast('Enter a valid public check-in slug')

    const payload = {
      name: clinicName.trim(),
      slug: cleanSlug,
      // Security: never store staffAccessCode on the public clinics document
      staffAccessCode: null,
      staff_access_code: null,
      openingTime: openingTime || '09:00',
      closingTime: closingTime || '17:00',
      slotDurationMinutes: Number(slotDuration) || 30,
      availabilityStatus,
      availabilityNote: availabilityNote.trim(),
      weeklyOffDays,
      offDates,
      updatedAt: serverTimestamp()
    }

    try {
      if (db && !publicAccess && clinic) {
        await updateDoc(doc(db, 'clinics', clinic.id), payload)
        if (staffAccessCode.trim()) {
          await syncClinicSecretAndLookup(db, clinic.id, staffAccessCode, clinic.staffAccessCode || null)
        }
        setClinic(cur => ({
          ...cur,
          ...payload,
          staffAccessCode: staffAccessCode.trim() ? staffAccessCode.trim().toUpperCase() : cur?.staffAccessCode || null
        }))
      }
      setClinicSlug(cleanSlug)
      setShowClinic(false)
      setToast('Clinic details & schedule saved')
      setTimeout(() => setToast(''), 3000)
    } catch (err) {
      setToast(err?.message || 'Could not save clinic settings')
    }
  }

  const saveStaffCode = async () => {
    if (!clinic || !db) return
    const code = staffAccessCode.trim().toUpperCase()
    try {
      // Write to protected subcollection + lookup index only — not to the public clinic document
      const savedCode = await syncClinicSecretAndLookup(db, clinic.id, code, clinic.staffAccessCode || null)
      setClinic(cur => (cur ? { ...cur, staffAccessCode: savedCode || null } : cur))
      setStaffAccessCode(savedCode)
      setToast('Staff access code saved')
      setTimeout(() => setToast(''), 3000)
    } catch (err) {
      setToast(err?.message || 'Could not save staff code')
    }
  }

  const removeStaffMember = async (membershipId, memberName) => {
    if (!db || !membershipId) return
    const proceed = window.confirm(`Remove ${memberName || 'this staff member'} from clinic access? They will no longer be able to manage this clinic's queue.`)
    if (!proceed) return
    try {
      await deleteDoc(doc(db, 'clinic_staff', membershipId))
      setToast(`${memberName || 'Staff member'} removed from clinic`)
      setTimeout(() => setToast(''), 3000)
    } catch (err) {
      setToast(`Failed to remove staff: ${err?.message || 'Access denied'}`)
    }
  }

  const checkInUrl = `${publicAppUrl}/check-in/${clinic?.slug || clinicSlug || 'my-clinic'}`
  const qrUsesLocalAddress = /localhost|127\.0\.0\.1/.test(publicAppUrl)

  const downloadQr = () => {
    const canvas = document.querySelector('#clinic-qr canvas')
    if (!canvas) return
    const link = document.createElement('a')
    link.download = `${clinic?.slug || 'clinic'}-check-in.png`
    link.href = canvas.toDataURL('image/png')
    link.click()
  }

  const filteredQueue = queueFilter === 'completed'
    ? completedQueue.filter(item => {
        if (departmentFilter !== 'all' && item.department !== departmentFilter) return false
        return true
      })
    : queue.filter(item => {
        if (departmentFilter !== 'all' && item.department !== departmentFilter) return false
        if (queueFilter === 'waiting') return item.status === 'waiting'
        if (queueFilter === 'on_hold') return item.status === 'on_hold'
        if (queueFilter === 'in_consultation') return item.status === 'in_consultation' || item.status === 'called'
        if (queueFilter === 'my_chamber') {
          return item.assignedDoctorId === user?.id ||
                 item.assignedChamber === activeChamber ||
                 item.calledByDoctorId === user?.id
        }
        if (queueFilter === 'pool') {
          return !item.assignedDoctorId && !item.calledByDoctorId && !item.assignedChamber
        }
        return true
      })

  return (
    <div className="doctor-page">
      <header className="doctor-header">
        <div className="brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
          <span className="badge">CLINICAL SUITE</span>
        </div>

        <div className="header-actions">
          {/* Active Chamber Selector Badge in Header */}
          <div
            onClick={() => setShowChamberModal(true)}
            title="Click to switch your consulting room / chamber"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 20,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              background: '#eff6ff',
              color: '#1d4ed8',
              border: '1px solid #bfdbfe',
              transition: 'all 0.15s ease'
            }}
          >
            <span>🚪</span>
            <span>{activeChamber}</span>
            <span style={{ opacity: 0.6, fontSize: 9 }}>▾</span>
          </div>

          {/* Quick Doctor Live Status Badge in Header */}
          <div
            onClick={() => setActiveView('availability')}
            title="Click to manage doctor availability and off days"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 20,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              background: availabilityStatus === 'available' ? '#dcfce7' : availabilityStatus === 'on_break' ? '#fef3c7' : '#fee2e2',
              color: availabilityStatus === 'available' ? '#166534' : availabilityStatus === 'on_break' ? '#92400e' : '#991b1b',
              border: '1px solid currentColor',
              transition: 'all 0.15s ease'
            }}
          >
            <span style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: availabilityStatus === 'available' ? '#22c55e' : availabilityStatus === 'on_break' ? '#f59e0b' : '#ef4444'
            }}></span>
            {availabilityStatus === 'available' ? 'Dr. Available' : availabilityStatus === 'on_break' ? 'Dr. On Break' : 'Dr. Off-Duty'}
            <span style={{ opacity: 0.6, fontSize: 9 }}>⚙</span>
          </div>

          {/* 1-Click Queue Delay Broadcast Button */}
          <div
            onClick={() => setShowDelayModal(true)}
            title="Broadcast emergency delay notice to all waiting patients"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 20,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              background: delayMinutes > 0 ? '#fef3c7' : '#f8fafc',
              color: delayMinutes > 0 ? '#92400e' : '#475569',
              border: `1px solid ${delayMinutes > 0 ? '#fde68a' : '#cbd5e1'}`,
              boxShadow: delayMinutes > 0 ? '0 0 0 2px rgba(245, 158, 11, 0.2)' : 'none',
              transition: 'all 0.15s ease'
            }}
          >
            <span>{delayMinutes > 0 ? '⚠️' : '⏱️'}</span>
            <span>{delayMinutes > 0 ? `Delayed +${delayMinutes}m` : 'Broadcast Delay'}</span>
            {delayMinutes > 0 && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#f59e0b' }}></span>
            )}
          </div>

          {/* Quick Doctor Calendar & Slot Availability Button in Header */}
          <button
            type="button"
            onClick={() => setActiveView('appointments')}
            title="Open Doctor Calendar & View Slot Availability"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              padding: '6px 13px',
              borderRadius: 20,
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
              background: activeView === 'appointments' ? '#059669' : '#ecfdf5',
              color: activeView === 'appointments' ? '#ffffff' : '#047857',
              border: '1px solid #a7f3d0',
              transition: 'all 0.15s ease'
            }}
          >
            <Calendar size={13}/>
            <span>Calendar &amp; Slots</span>
            <span style={{
              background: activeView === 'appointments' ? '#047857' : '#059669',
              color: '#ffffff',
              padding: '1px 6px',
              borderRadius: 10,
              fontSize: 10,
              fontWeight: 800
            }}>
              {availableSlotsCount} Open
            </span>
          </button>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {availableClinics.length > 1 ? (
              <select
                value={clinic?.id || ''}
                onChange={e => switchClinic(e.target.value)}
                style={{
                  padding: '5px 8px',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  fontSize: 12,
                  fontWeight: 600,
                  color: '#0f172a',
                  cursor: 'pointer'
                }}
                title="Switch active clinic facility"
              >
                {availableClinics.map(c => (
                  <option key={c.id} value={c.id}>
                    🏥 {c.name || 'Clinic'} {c.slug ? `(${c.slug})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <span className="clinic-badge" onClick={() => setShowClinic(true)} style={{ cursor: 'pointer' }}>
                {clinic?.name || 'My Clinic'} ({clinic?.openingTime || '09:00'}–{clinic?.closingTime || '17:00'})
              </span>
            )}
            <button className="icon-button" onClick={() => setShowClinic(true)} title="Clinic Settings" style={{ padding: 4 }}>
              ⚙
            </button>
          </div>
          <button className="button secondary" onClick={() => setShowPoster(true)}>
            <Icon name="qr" size={16}/> Standee Poster
          </button>
          <button className="back-button" onClick={signOut}>Sign out</button>
        </div>
      </header>

      <main className="doctor-main">
        <div className="sidebar-nav">
          <button className={`nav-link ${activeView === 'overview' ? 'active' : ''}`} onClick={() => setActiveView('overview')}>
            <Icon name="grid"/> Queue Dashboard
          </button>
          <button
            className={`nav-link ${activeView === 'appointments' ? 'active' : ''}`}
            onClick={() => setActiveView('appointments')}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Calendar size={16}/> Doctor Calendar &amp; Slots
            </span>
            <span style={{
              background: activeView === 'appointments' ? '#059669' : '#ecfdf5',
              color: activeView === 'appointments' ? '#ffffff' : '#047857',
              fontSize: 10,
              fontWeight: 800,
              padding: '2px 7px',
              borderRadius: 10
            }}>
              {availableSlotsCount} open
            </span>
          </button>
          <button className={`nav-link ${activeView === 'prescriptions' ? 'active' : ''}`} onClick={() => setActiveView('prescriptions')}>
            <Icon name="file"/> Prescriptions
          </button>
          <button className={`nav-link ${activeView === 'availability' ? 'active' : ''}`} onClick={() => setActiveView('availability')}>
            <Clock size={16}/> Availability &amp; Off Days
          </button>
        </div>

        <div className="doctor-content">
          <div className="hero-callout">
            <div className="hero-callout-inner">
              <div className="hero-callout-copy">
                <h2>Doctor workspace</h2>
                <p>Real-time queue synchronized live with patients and your reception desk.</p>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: '#475569' }}>
                    Active Room: <strong style={{ color: '#1e40af' }}>🚪 {activeChamber}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowChamberModal(true)}
                    style={{
                      background: '#eff6ff',
                      color: '#1d4ed8',
                      border: '1px solid #bfdbfe',
                      borderRadius: 6,
                      padding: '2px 8px',
                      fontSize: 10,
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    Switch Chamber ▾
                  </button>
                </div>
                {availabilityStatus !== 'available' && (
                  <div style={{
                    marginTop: 8,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '4px 10px',
                    borderRadius: 8,
                    background: availabilityStatus === 'on_break' ? '#fef3c7' : '#fee2e2',
                    color: availabilityStatus === 'on_break' ? '#92400e' : '#991b1b',
                    fontSize: 11,
                    fontWeight: 600
                  }}>
                    <span>{availabilityStatus === 'on_break' ? '🟡 Currently on Break' : '🔴 Currently Off-Duty'}</span>
                    {availabilityNote && <span>· "{availabilityNote}"</span>}
                    <button
                      type="button"
                      onClick={() => updateDoctorStatus('available', '')}
                      style={{
                        background: '#16a34a',
                        color: '#fff',
                        borderRadius: 4,
                        padding: '2px 8px',
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      Resume
                    </button>
                  </div>
                )}
              </div>

              <div className="hero-callout-status">
                {currentPatient ? (
                  <>
                    <span className="live-pill active">NOW IN {activeChamber.toUpperCase()}</span>
                    <strong style={{ fontSize: 18, color: '#0f172a' }}>
                      Token {formatTokenDisplay(currentPatient.tokenNumber || currentPatient.token_number || 1, currentPatient.departmentPrefix)}: {currentPatient.patientName || currentPatient.patient?.full_name || 'Patient'}
                    </strong>
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                      {currentPatient.status === 'called' ? (
                        <>
                          <button className="command-btn primary" onClick={() => updateStatus(currentPatient, 'in_consultation')}>
                            Start Consultation
                          </button>
                          <button
                            className="command-btn secondary"
                            onClick={() => updateStatus(currentPatient, 'on_hold')}
                            style={{
                              background: '#fffbeb',
                              color: '#b45309',
                              borderColor: '#fde68a',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6
                            }}
                            title="Patient away? Put on hold and free chamber for next patient"
                          >
                            ⏸ Hold / Skip
                          </button>
                          {(currentPatient.patientPhone || currentPatient.patient?.phone) && (
                            <a
                              href={getTokenCalledWhatsAppUrl({
                                patientName: currentPatient.patientName || currentPatient.patient?.full_name,
                                patientPhone: currentPatient.patientPhone || currentPatient.patient?.phone,
                                tokenNumber: currentPatient.tokenNumber || currentPatient.token_number || 1,
                                departmentPrefix: currentPatient.departmentPrefix,
                                roomNumber: activeChamber,
                                doctorName: user?.full_name || 'Doctor',
                                clinicName: clinic?.name || 'CareQueue Clinic'
                              })}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="command-btn secondary"
                              style={{
                                background: '#25D366',
                                color: '#fff',
                                borderColor: '#22c55e',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                textDecoration: 'none',
                                fontWeight: 600
                              }}
                              title="Send Token Call Notification to Patient on WhatsApp"
                            >
                              <Icon name="whatsapp" size={14} />
                              WhatsApp Call Alert
                            </a>
                          )}
                        </>
                      ) : (
                        <button className="command-btn primary" onClick={() => updateStatus(currentPatient, 'completed')}>
                          Complete Consultation
                        </button>
                      )}
                      <button className="command-btn secondary" onClick={() => { setSelected(currentPatient); setShowRx(true); }}>
                        Write Prescription
                      </button>
                      <button
                        className="command-btn secondary"
                        style={{ background: '#f0fdf4', color: '#166534', borderColor: '#bbf7d0', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        onClick={() => openDiagnosticsModal(currentPatient)}
                      >
                        🔬 Route to Diagnostics
                      </button>
                    </div>
                  </>
                ) : nextPatient ? (
                  <>
                    <span className="live-pill">READY FOR CALL</span>
                    <strong style={{ fontSize: 18, color: '#0f172a' }}>
                      Next: Token {formatTokenDisplay(nextPatient.tokenNumber || nextPatient.token_number || 1, nextPatient.departmentPrefix)} ({nextPatient.patientName || nextPatient.patient?.full_name || 'Patient'})
                    </strong>
                    <button className="command-btn primary" style={{ marginTop: 10 }} onClick={() => updateStatus(nextPatient, 'called')}>
                      Call to {activeChamber} <Icon name="arrow" size={14}/>
                    </button>
                  </>
                ) : (
                  <div style={{ color: '#64748b', fontSize: 13 }}>No waiting patients right now.</div>
                )}
              </div>
            </div>
          </div>

          {activeView === 'overview' && (
            <section className="dashboard-grid">
              {delayMinutes > 0 && (
                <div style={{
                  gridColumn: '1 / -1',
                  marginBottom: 16,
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
                        Live Queue Delay Broadcast Active: +{delayMinutes} mins
                      </strong>
                      <span style={{ fontSize: 12, color: '#b45309' }}>
                        "{delayReason || 'Doctor attending to an urgent matter'}" · All waiting patient screens &amp; ETAs updated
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
              <div className="queue-card panel">
                <div className="panel-heading">
                  <div>
                    <div className="title-with-dot">
                      <h3>Live queue</h3>
                      <span className="live-dot"></span>
                      <small>Real-time</small>
                    </div>
                    <p>Select a patient to manage visit status or prescribe medications.</p>
                  </div>
                  <div className="filter-pill-group">
                    <button className={`filter-pill ${queueFilter === 'all' ? 'active' : ''}`} onClick={() => setQueueFilter('all')}>
                      All OPD ({queue.length})
                    </button>
                    <button className={`filter-pill ${queueFilter === 'my_chamber' ? 'active' : ''}`} onClick={() => setQueueFilter('my_chamber')}>
                      🚪 My Chamber ({queue.filter(p => p.assignedDoctorId === user?.id || p.assignedChamber === activeChamber || p.calledByDoctorId === user?.id).length})
                    </button>
                    <button className={`filter-pill ${queueFilter === 'pool' ? 'active' : ''}`} onClick={() => setQueueFilter('pool')}>
                      🌐 Pool ({queue.filter(p => !p.assignedDoctorId && !p.calledByDoctorId && !p.assignedChamber).length})
                    </button>
                    <button className={`filter-pill ${queueFilter === 'waiting' ? 'active' : ''}`} onClick={() => setQueueFilter('waiting')}>
                      Waiting ({queue.filter(p => p.status === 'waiting').length})
                    </button>
                    <button
                      className={`filter-pill ${queueFilter === 'on_hold' ? 'active' : ''}`}
                      onClick={() => setQueueFilter('on_hold')}
                      style={queue.filter(p => p.status === 'on_hold').length > 0 ? { borderColor: '#f59e0b', color: '#b45309', background: queueFilter === 'on_hold' ? '#fef3c7' : '#fffbeb' } : {}}
                    >
                      ⏸ On Hold ({queue.filter(p => p.status === 'on_hold').length})
                    </button>
                    <button className={`filter-pill ${queueFilter === 'completed' ? 'active' : ''}`} onClick={() => setQueueFilter('completed')}>
                      Done Today ({completedToday})
                    </button>
                  </div>

                  {/* Department / Specialty Filter Strip */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', paddingBottom: 6, marginTop: 8 }} className="scrollbar-none">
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
                </div>

                <div className="queue-list">
                  {filteredQueue.map(patient => (
                    <div
                      className={`queue-row ${selected?.id === patient.id ? 'selected' : ''}`}
                      key={patient.id}
                      onClick={() => setSelected(patient)}
                    >
                      <span className="queue-number">
                        {formatTokenDisplay(patient.tokenNumber || patient.token_number || 1, patient.departmentPrefix)}
                      </span>
                      <span className="patient-avatar mint">{initials(patient.patientName || patient.patient?.full_name || 'Patient')}</span>
                      <span className="patient-info">
                        <strong>{patient.patientName || patient.patient?.full_name || 'Walk-in Patient'}</strong>
                        <small style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>{patient.visitReason || patient.visit_reason || 'Consultation'}</span>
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
                              🌐 Pool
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
                      <div className="row-actions">
                        {patient.status === 'waiting' && (
                          <button className="button primary" style={{ padding: '6px 10px', fontSize: 10 }} onClick={e => { e.stopPropagation(); updateStatus(patient, 'called'); }}>
                            Call
                          </button>
                        )}
                        {patient.status === 'called' && (
                          <>
                            <button className="button primary" style={{ padding: '6px 10px', fontSize: 10 }} onClick={e => { e.stopPropagation(); updateStatus(patient, 'in_consultation'); }}>
                              Consult
                            </button>
                            <button
                              className="button secondary"
                              style={{ padding: '6px 8px', fontSize: 10, background: '#fffbeb', color: '#b45309', borderColor: '#fde68a' }}
                              onClick={e => { e.stopPropagation(); updateStatus(patient, 'on_hold'); }}
                              title="Patient not present? Hold turn and call next patient"
                            >
                              ⏸ Hold
                            </button>
                            {(patient.patientPhone || patient.patient?.phone) && (
                              <a
                                href={getTokenCalledWhatsAppUrl({
                                  patientName: patient.patientName || patient.patient?.full_name,
                                  patientPhone: patient.patientPhone || patient.patient?.phone,
                                  tokenNumber: patient.tokenNumber || patient.token_number || 1,
                                  departmentPrefix: patient.departmentPrefix,
                                  roomNumber: activeChamber,
                                  doctorName: user?.full_name || 'Doctor',
                                  clinicName: clinic?.name || 'CareQueue Clinic'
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
                                title="Send WhatsApp Call Alert"
                                onClick={e => e.stopPropagation()}
                              >
                                <Icon name="whatsapp" size={11} />
                                WA Alert
                              </a>
                            )}
                          </>
                        )}
                        {patient.status === 'on_hold' && (
                          <>
                            <button
                              className="button primary"
                              style={{ padding: '6px 10px', fontSize: 10, background: '#f59e0b', borderColor: '#d97706' }}
                              onClick={e => { e.stopPropagation(); updateStatus(patient, 'called'); }}
                              title={`Recall patient directly to ${activeChamber}`}
                            >
                              Recall
                            </button>
                            <button
                              className="button secondary"
                              style={{ padding: '6px 8px', fontSize: 10 }}
                              onClick={e => { e.stopPropagation(); updateStatus(patient, 'waiting'); }}
                              title="Return patient to regular waiting queue"
                            >
                              To Queue
                            </button>
                          </>
                        )}
                        {patient.status === 'in_consultation' && (
                          <>
                            <button className="button primary" style={{ padding: '6px 10px', fontSize: 10 }} onClick={e => { e.stopPropagation(); updateStatus(patient, 'completed'); }}>
                              Done
                            </button>
                            <button
                              className="button secondary"
                              style={{ padding: '6px 8px', fontSize: 10, background: '#f0fdf4', color: '#166534', borderColor: '#bbf7d0' }}
                              title="Route to Diagnostics & Lab"
                              onClick={e => { e.stopPropagation(); openDiagnosticsModal(patient); }}
                            >
                              🔬 Diag
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                  {!filteredQueue.length && <div className="empty-state">No patient tokens in this view.</div>}
                </div>

                <div className="queue-footer" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {selected?.status === 'on_hold' ? (
                    <>
                      <button
                        className="button primary"
                        style={{ flex: 1, background: '#f59e0b', borderColor: '#d97706' }}
                        onClick={() => updateStatus(selected, 'called')}
                      >
                        Recall to {activeChamber} <Icon name="arrow" size={14}/>
                      </button>
                      <button
                        className="button secondary"
                        onClick={() => updateStatus(selected, 'waiting')}
                        title="Return patient to regular waiting queue"
                      >
                        To Waiting Queue
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="button primary"
                        disabled={!selected}
                        style={{ flex: 1 }}
                        onClick={() => {
                          if (!selected) return
                          updateStatus(
                            selected,
                            selected.status === 'called' ? 'in_consultation' : selected.status === 'in_consultation' ? 'completed' : 'called'
                          )
                        }}
                      >
                        {selected?.status === 'called' ? 'Start consultation' : selected?.status === 'in_consultation' ? 'Complete visit' : `Call to ${activeChamber}`}
                        {' '}<Icon name="arrow" size={14}/>
                      </button>
                      {selected?.status === 'called' && (
                        <button
                          className="button secondary"
                          style={{ background: '#fffbeb', color: '#b45309', borderColor: '#fde68a' }}
                          onClick={() => updateStatus(selected, 'on_hold')}
                          title="Patient stepped away? Hold turn and free chamber"
                        >
                          ⏸ Hold / Skip
                        </button>
                      )}
                    </>
                  )}
                  <button
                    className="button secondary"
                    disabled={!selected}
                    style={{ background: '#f0fdf4', color: '#166534', borderColor: '#bbf7d0' }}
                    onClick={() => openDiagnosticsModal(selected)}
                  >
                    🔬 Route Diagnostics
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
                <div className="panel checkin-panel">
                  <h3>Doctor walk-in check-in</h3>
                  <p>Add an emergency or immediate patient directly into the live queue.</p>
                  <form onSubmit={checkIn} style={{ display: 'grid', gap: 8 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <input value={walkInName} onChange={e => setWalkInName(e.target.value)} placeholder="Patient name (optional)" />
                      <input value={walkInPhone} onChange={e => setWalkInPhone(e.target.value)} placeholder="Phone number (optional)" type="tel" />
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <select
                        value={walkInChamberAssign}
                        onChange={e => setWalkInChamberAssign(e.target.value)}
                        style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 12, width: '100%' }}
                      >
                        <option value="my_chamber">🚪 Assign to My Chamber ({activeChamber})</option>
                        <option value="pool">🌐 Add to General OPD Pool</option>
                      </select>
                    </div>
                    <input value={reason} onChange={e => setReason(e.target.value)} placeholder="Reason for visit / triage note" required/>
                    <button className="button primary"><Icon name="plus" size={15}/> Add to queue</button>
                  </form>
                </div>

                {/* Doctor Calendar & Available On-Call Slots Card on Overview Dashboard */}
                <div className="panel" style={{ padding: '20px 22px', background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 12 }}>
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
                </div>
              </div>
            </section>
          )}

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
                                      {apt.patientName || 'Patient'}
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
                                    <Phone size={11}/> {apt.patientPhone || 'No phone recorded'}
                                  </div>
                                  {apt.visitReason && (
                                    <div style={{ fontSize: 11, color: '#475569', background: '#f8fafc', padding: '4px 8px', borderRadius: 6, marginTop: 4 }}>
                                      {apt.visitReason}
                                    </div>
                                  )}
                                  <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 2 }}>
                                    Room: {apt.chamber || activeChamber} · Status: <strong>{apt.status?.toUpperCase()}</strong>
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
                                      <CheckCircle2 size={13}/> Admitted (Token {formatTokenDisplay(apt.tokenNumber || 1, apt.departmentPrefix)})
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      className="button primary"
                                      style={{ padding: '5px 10px', fontSize: 11, fontWeight: 700, flex: 1 }}
                                      onClick={() => admitAppointment(apt)}
                                    >
                                      Admit to Live Queue
                                    </button>
                                  )}

                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                    {apt.patientPhone && (
                                      <a
                                        href={getAppointmentConfirmationWhatsAppUrl({
                                          patientName: apt.patientName || 'Patient',
                                          patientPhone: apt.patientPhone,
                                          clinicName: clinic?.name || 'Clinic',
                                          appointmentTime: apt.appointmentAt,
                                          visitReason: apt.visitReason || 'Consultation',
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
                                      onClick={() => cancelClinicAppointment(apt.id, apt.appointmentAt)}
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

              {/* Tab 2: All Bookings List View */}
              {appointmentTab === 'list' && (
                <section className="panel workspace-panel">
                  <div className="panel-heading">
                    <div>
                      <h3 style={{ fontSize: 16, fontWeight: 700 }}>Upcoming &amp; Recorded Appointments</h3>
                      <p>Full roster of patient bookings across online channels, reception desk, and doctor on-call reservations.</p>
                    </div>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>
                      {appointments.length} Total Bookings
                    </span>
                  </div>

                  {appointments.length ? (
                    <div className="appointment-list">
                      {appointments.map(appointment => {
                        const isOnCall = appointment.source === 'on_call' || appointment.type === 'on_call'
                        const isArrived = appointment.status === 'arrived'

                        return (
                          <div className="appointment-row" key={appointment.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', flexWrap: 'wrap', gap: 10 }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                              <div style={{
                                width: 36,
                                height: 36,
                                borderRadius: '50%',
                                background: isOnCall ? '#dcfce7' : '#e0f2fe',
                                color: isOnCall ? '#166534' : '#0369a1',
                                display: 'grid',
                                placeItems: 'center',
                                fontWeight: 800,
                                fontSize: 12,
                                flexShrink: 0
                              }}>
                                {isOnCall ? '📞' : initials(appointment.patientName || 'Patient')}
                              </div>

                              <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <strong>{appointment.patientName || appointment.patient_name || 'Patient'}</strong>
                                  <span style={{
                                    background: isOnCall ? '#dcfce7' : '#e0f2fe',
                                    color: isOnCall ? '#166534' : '#0369a1',
                                    padding: '2px 8px',
                                    borderRadius: 12,
                                    fontSize: 10,
                                    fontWeight: 700
                                  }}>
                                    {isOnCall ? 'ON-CALL' : 'ONLINE'}
                                  </span>
                                  <span style={{
                                    background: isArrived ? '#d1fae5' : '#f1f5f9',
                                    color: isArrived ? '#065f46' : '#475569',
                                    padding: '2px 8px',
                                    borderRadius: 12,
                                    fontSize: 10,
                                    fontWeight: 600
                                  }}>
                                    {appointment.status?.toUpperCase()}
                                  </span>
                                </div>
                                <small style={{ color: '#64748b', fontSize: 11, display: 'block', marginTop: 2 }}>
                                  {appointment.patientPhone || appointment.patient_phone || 'No phone'} · {appointment.visitReason || appointment.visit_reason || 'Consultation'}
                                </small>
                                <span style={{ fontSize: 10, color: '#94a3b8' }}>
                                  Room: {appointment.chamber || activeChamber} {appointment.slotTimeFrame ? `· Frame: ${appointment.slotTimeFrame}` : ''}
                                </span>
                              </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <span style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
                                {new Date(appointment.appointmentAt || appointment.appointment_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                              </span>

                              {!isArrived && appointment.status !== 'completed' && (
                                <button
                                  className="button primary"
                                  style={{ padding: '6px 12px', fontSize: 11, fontWeight: 700 }}
                                  onClick={() => admitAppointment(appointment)}
                                >
                                  Admit to Live Queue
                                </button>
                              )}

                              {appointment.patientPhone && (
                                <a
                                  href={getAppointmentConfirmationWhatsAppUrl({
                                    patientName: appointment.patientName || 'Patient',
                                    patientPhone: appointment.patientPhone,
                                    clinicName: clinic?.name || 'Clinic',
                                    appointmentTime: appointment.appointmentAt,
                                    visitReason: appointment.visitReason || 'Consultation',
                                    clinicSlug: clinic?.slug
                                  })}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="icon-button"
                                  title="Send WhatsApp confirmation"
                                  style={{ color: '#059669' }}
                                >
                                  <Icon name="whatsapp" size={14}/>
                                </a>
                              )}

                              <button
                                type="button"
                                onClick={() => cancelClinicAppointment(appointment.id, appointment.appointmentAt)}
                                style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', padding: 4 }}
                                title="Cancel appointment"
                              >
                                <Trash2 size={15}/>
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="empty-state">No appointments recorded yet.</div>
                  )}
                </section>
              )}
            </div>
          )}

          {activeView === 'prescriptions' && (
            <section className="panel workspace-panel">
              <div className="panel-heading">
                <div>
                  <h3>Shared prescriptions</h3>
                  <p>Prescriptions shared directly with patients.</p>
                </div>
              </div>
              {prescriptions.length ? prescriptions.map(rx => (
                <article className="prescription-item" key={rx.id}>
                  <div>
                    <strong>{rx.patientName || 'Patient'}</strong>
                    <small>{new Date(rx.createdAt?.toMillis ? rx.createdAt.toMillis() : rx.createdAt || Date.now()).toLocaleDateString()} · {rx.diagnosis}</small>
                  </div>
                  <span>{rx.medicines?.map(item => item.name).join(', ')}</span>
                </article>
              )) : <div className="empty-state">No prescriptions created yet.</div>}
            </section>
          )}

          {/* NEW: Doctor Availability & Off Days Management View */}
          {activeView === 'availability' && (
            <section className="dashboard-grid" style={{ gridTemplateColumns: '1.2fr 1fr', gap: 16 }}>
              {/* Left Column: Live status & Weekly recurring schedule */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* 1. Live Consultation Status Card */}
                <div className="panel" style={{ padding: 22 }}>
                  <div className="panel-heading" style={{ padding: 0, marginBottom: 16 }}>
                    <div>
                      <h3 style={{ fontSize: 16, fontWeight: 700 }}>Live Consultation Status</h3>
                      <p>Update your real-time status. Patients in waiting room and front desk will see this instantly.</p>
                    </div>
                    <span style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 12px',
                      borderRadius: 20,
                      fontSize: 11,
                      fontWeight: 700,
                      background: availabilityStatus === 'available' ? '#dcfce7' : availabilityStatus === 'on_break' ? '#fef3c7' : '#fee2e2',
                      color: availabilityStatus === 'available' ? '#166534' : availabilityStatus === 'on_break' ? '#92400e' : '#991b1b',
                      border: '1px solid currentColor'
                    }}>
                      <span style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: availabilityStatus === 'available' ? '#22c55e' : availabilityStatus === 'on_break' ? '#f59e0b' : '#ef4444'
                      }}></span>
                      {availabilityStatus === 'available' ? 'AVAILABLE' : availabilityStatus === 'on_break' ? 'ON BREAK' : 'OFF-DUTY'}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 16 }}>
                    <button
                      type="button"
                      onClick={() => updateDoctorStatus('available', '')}
                      style={{
                        padding: '14px 10px',
                        borderRadius: 10,
                        border: `2px solid ${availabilityStatus === 'available' ? '#16a34a' : '#e2e8f0'}`,
                        background: availabilityStatus === 'available' ? '#f0fdf4' : '#fff',
                        textAlign: 'center',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <div style={{ fontSize: 20, marginBottom: 4 }}>🟢</div>
                      <strong style={{ display: 'block', fontSize: 13, color: '#166534' }}>Available</strong>
                      <small style={{ color: '#64748b', fontSize: 10 }}>In room &amp; consulting</small>
                    </button>

                    <button
                      type="button"
                      onClick={() => updateDoctorStatus('on_break', availabilityNote || 'Short break')}
                      style={{
                        padding: '14px 10px',
                        borderRadius: 10,
                        border: `2px solid ${availabilityStatus === 'on_break' ? '#f59e0b' : '#e2e8f0'}`,
                        background: availabilityStatus === 'on_break' ? '#fffbeb' : '#fff',
                        textAlign: 'center',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <div style={{ fontSize: 20, marginBottom: 4 }}>🟡</div>
                      <strong style={{ display: 'block', fontSize: 13, color: '#b45309' }}>On Break</strong>
                      <small style={{ color: '#64748b', fontSize: 10 }}>15–30 min pause</small>
                    </button>

                    <button
                      type="button"
                      onClick={() => updateDoctorStatus('off_duty', availabilityNote || 'Consultations ended for today')}
                      style={{
                        padding: '14px 10px',
                        borderRadius: 10,
                        border: `2px solid ${availabilityStatus === 'off_duty' ? '#dc2626' : '#e2e8f0'}`,
                        background: availabilityStatus === 'off_duty' ? '#fef2f2' : '#fff',
                        textAlign: 'center',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <div style={{ fontSize: 20, marginBottom: 4 }}>🔴</div>
                      <strong style={{ display: 'block', fontSize: 13, color: '#991b1b' }}>Off-Duty</strong>
                      <small style={{ color: '#64748b', fontSize: 10 }}>Not seeing patients</small>
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label style={{ fontSize: 11, fontWeight: 600, color: '#475569' }}>
                      Status Note / Expected Return Time (Shown live to waiting patients &amp; staff)
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        value={availabilityNote}
                        onChange={e => setAvailabilityNote(e.target.value)}
                        placeholder="E.g., Back at 2:30 PM · In emergency rounds · Lunch break"
                        style={{
                          flex: 1,
                          padding: '10px 12px',
                          border: '1px solid #cbd5e1',
                          borderRadius: 8,
                          fontSize: 12
                        }}
                      />
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => updateDoctorStatus(availabilityStatus, availabilityNote)}
                        style={{ whiteSpace: 'nowrap' }}
                      >
                        Update Note
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. Weekly Recurring Off Days */}
                <div className="panel" style={{ padding: 22 }}>
                  <div className="panel-heading" style={{ padding: 0, marginBottom: 14 }}>
                    <div>
                      <h3 style={{ fontSize: 16, fontWeight: 700 }}>Weekly Recurring Off Days</h3>
                      <p>Select which days of the week you do not take appointments or consultations.</p>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(90px, 1fr))', gap: 8 }}>
                    {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(day => {
                      const isOff = weeklyOffDays.includes(day)
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => toggleWeeklyOffDay(day)}
                          style={{
                            padding: '12px 6px',
                            borderRadius: 10,
                            textAlign: 'center',
                            border: isOff ? '2px solid #ef4444' : '1px solid #cbd5e1',
                            background: isOff ? '#fef2f2' : '#f8fafc',
                            color: isOff ? '#991b1b' : '#334155',
                            cursor: 'pointer',
                            transition: 'all 0.15s ease'
                          }}
                        >
                          <span style={{ display: 'block', fontSize: 12, fontWeight: 700 }}>{day.slice(0, 3)}</span>
                          <span style={{
                            display: 'inline-block',
                            marginTop: 4,
                            fontSize: 10,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: 6,
                            background: isOff ? '#fee2e2' : '#e2e8f0',
                            color: isOff ? '#b91c1c' : '#64748b'
                          }}>
                            {isOff ? 'OFF' : 'ACTIVE'}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <p style={{ fontSize: 11, color: '#64748b', marginTop: 12 }}>
                    💡 Patient online appointment booking will automatically block time slots on marked off days.
                  </p>
                </div>
              </div>

              {/* Right Column: Planned Leaves / Specific Off Dates */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* 3. Mark Specific Off Dates / Calendar Leave */}
                <div className="panel" style={{ padding: 22 }}>
                  <div className="panel-heading" style={{ padding: 0, marginBottom: 14 }}>
                    <div>
                      <h3 style={{ fontSize: 16, fontWeight: 700 }}>Planned Leaves &amp; Specific Off Dates</h3>
                      <p>Schedule one-off leaves, holidays, conferences, or emergency off dates.</p>
                    </div>
                  </div>

                  <form onSubmit={handleAddOffDate} style={{ display: 'grid', gap: 10, marginBottom: 18 }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
                        Select Date to Mark Off
                      </label>
                      <input
                        type="date"
                        required
                        min={new Date().toISOString().slice(0, 10)}
                        value={newOffDate}
                        onChange={e => setNewOffDate(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '10px 12px',
                          border: '1px solid #cbd5e1',
                          borderRadius: 8,
                          fontSize: 12
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#475569', marginBottom: 4 }}>
                        Reason / Note (Optional)
                      </label>
                      <input
                        placeholder="E.g., Medical Conference, Annual Leave, Holiday"
                        value={newOffReason}
                        onChange={e => setNewOffReason(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '10px 12px',
                          border: '1px solid #cbd5e1',
                          borderRadius: 8,
                          fontSize: 12
                        }}
                      />
                    </div>
                    <button type="submit" className="button primary" style={{ justifyContent: 'center' }}>
                      <Plus size={14} /> Schedule Off Date
                    </button>
                  </form>

                  <h4 style={{ fontSize: 12, fontWeight: 700, color: '#334155', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 8 }}>
                    Scheduled Off Days ({offDates.length})
                  </h4>

                  {offDates.length === 0 ? (
                    <div style={{ padding: '24px 16px', textAlign: 'center', background: '#f8fafc', borderRadius: 10, border: '1px dashed #cbd5e1', color: '#64748b', fontSize: 12 }}>
                      No specific off dates scheduled. You are available on all active clinic days.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
                      {offDates.map(item => {
                        const dateStr = typeof item === 'string' ? item : item.date
                        const reasonStr = typeof item === 'object' && item.reason ? item.reason : 'Leave'
                        const formattedDate = new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-US', {
                          weekday: 'short',
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric'
                        })

                        return (
                          <div
                            key={dateStr}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '10px 14px',
                              borderRadius: 8,
                              background: '#fef2f2',
                              border: '1px solid #fecaca'
                            }}
                          >
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <strong style={{ fontSize: 12, color: '#991b1b' }}>{formattedDate}</strong>
                                <span style={{ fontSize: 10, background: '#fee2e2', color: '#b91c1c', padding: '1px 6px', borderRadius: 4, fontWeight: 600 }}>
                                  OFF
                                </span>
                              </div>
                              <small style={{ color: '#7f1d1d', fontSize: 11, display: 'block', marginTop: 2 }}>{reasonStr}</small>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveOffDate(dateStr)}
                              title="Remove off day"
                              style={{
                                background: 'transparent',
                                color: '#b91c1c',
                                padding: 6,
                                borderRadius: 6,
                                display: 'grid',
                                placeItems: 'center',
                                cursor: 'pointer'
                              }}
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* 4. Consultation Hours Summary Card */}
                <div className="panel" style={{ padding: 22 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Standard Hours &amp; Slot Duration</h3>
                  <p style={{ color: '#64748b', fontSize: 11, margin: '0 0 14px' }}>
                    Configured in Clinic Setup: {clinic?.openingTime || '09:00'} to {clinic?.closingTime || '17:00'} ({clinic?.slotDurationMinutes || 30} mins per visit)
                  </p>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => setShowClinic(true)}
                    style={{ width: '100%', justifyContent: 'center' }}
                  >
                    ⚙ Modify Clinic Operating Hours
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>
      </main>

      {/* On-Call Tele-Consult Booking Drawer */}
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
                📞 DOCTOR TELE-CONSULT &amp; CALENDAR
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
                  Directly schedule a telephonic patient consultation into an OPD slot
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
                  Assigned Consulting Chamber
                </span>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#064e3b' }}>
                  🚪 {activeChamber} · {clinic?.name || 'Clinic'}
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
                DIRECT TELE-BOOKING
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
                  WhatsApp confirmation will be available directly to send to this number.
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

              {/* Visit Reason / Clinical Notes */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: 4, display: 'block' }}>
                  Clinical Note / Reason for Call
                </label>
                <textarea
                  rows={2}
                  value={onCallReason}
                  onChange={e => setOnCallReason(e.target.value)}
                  placeholder="E.g., Follow-up lab report discussion, persistent symptoms, medication review..."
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

      {/* Prescription Drawer */}
      {showRx && (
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
          onClick={() => setShowRx(false)}
        >
          <div
            className="drawer"
            style={{
              position: 'relative',
              zIndex: 1000000,
              width: 480,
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
                💊 DIGITAL DISPENSARY ROUTING
              </span>
              <button
                type="button"
                onClick={() => setShowRx(false)}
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
                aria-label="Close prescription drawer"
              >
                ✕ Close Drawer
              </button>
            </div>

            <div className="drawer-header" style={{ marginBottom: 16 }}>
              <div>
                <h2>Send to Pharmacy</h2>
                <small style={{ color: '#64748b', fontSize: 12 }}>
                  Prescribe medications to route directly to pharmacy desk
                </small>
              </div>
            </div>

            <div className="patient-select">
              <span className="patient-avatar mint">{initials(selected?.patientName || 'Patient')}</span>
              <div>
                <small>Prescribing for · Token {formatTokenDisplay(selected?.tokenNumber || 1, selected?.departmentPrefix)}</small>
                <strong>{selected?.patientName || 'Patient'}</strong>
              </div>
            </div>

            <div className="drawer-body">
              <label>
                Diagnosis / Clinical Findings
                <textarea rows={2} value={diagnosis} onChange={e => setDiagnosis(e.target.value)} placeholder="E.g., Acute viral pharyngitis" required />
              </label>
              <label>
                Medicines (one per line)
                <textarea rows={4} value={medicine} onChange={e => setMedicine(e.target.value)} placeholder="Amoxicillin 500mg&#10;Paracetamol 650mg" required />
              </label>
              <label>
                Dosage Schedule
                <input value={rxDosage} onChange={e => setRxDosage(e.target.value)} placeholder="1 tablet twice daily after meals" />
              </label>
              <label>
                Follow-up visit
                <input value={followUp} onChange={e => setFollowUp(e.target.value)} placeholder="After 5 days" />
              </label>
              <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setShowRx(false)}
                  style={{ flex: 1, justifyContent: 'center' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button primary auth-submit"
                  onClick={savePrescription}
                  style={{ flex: 2, justifyContent: 'center', margin: 0 }}
                >
                  <Icon name="check" size={16}/> Send to Pharmacy Staff
                </button>
              </div>
              <p style={{ fontSize: 11, color: '#64748b', textAlign: 'center', margin: '8px 0 0' }}>
                Medicines will be routed directly to staff desk for dispensing.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Diagnostics & Lab Routing Drawer */}
      {showDiagnostics && (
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
          onClick={() => setShowDiagnostics(false)}
        >
          <div
            className="drawer"
            style={{
              position: 'relative',
              zIndex: 1000000,
              width: 540,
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
                🔬 DUAL-QUEUE CLINICAL STREAM
              </span>
              <button
                type="button"
                onClick={() => setShowDiagnostics(false)}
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
                aria-label="Close diagnostics drawer"
              >
                ✕ Close
              </button>
            </div>

            <div className="drawer-header" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ fontSize: 18 }}>Route to Diagnostics &amp; Lab</h2>
              </div>
            </div>

            <div className="patient-select" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
              <span className="patient-avatar mint" style={{ background: '#059669', color: '#fff' }}>
                {initials(selected?.patientName || 'Patient')}
              </span>
              <div>
                <small style={{ color: '#047857' }}>Token {formatTokenDisplay(selected?.tokenNumber || 1, selected?.departmentPrefix)} · Patient Routing</small>
                <strong style={{ color: '#064e3b' }}>{selected?.patientName || 'Patient'}</strong>
              </div>
            </div>

            <form onSubmit={saveDiagnosticsOrder} className="drawer-body" style={{ gap: 14 }}>
              {/* Category Pills */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6, display: 'block' }}>
                  Diagnostic Modality
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6 }}>
                  {DIAGNOSTIC_PRESETS.map(preset => (
                    <button
                      key={preset.category}
                      type="button"
                      onClick={() => handleCategoryChange(preset.category)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 10,
                        fontSize: 11,
                        fontWeight: 600,
                        border: diagCategory === preset.category ? '2px solid #059669' : '1px solid #e2e8f0',
                        background: diagCategory === preset.category ? '#ecfdf5' : '#ffffff',
                        color: diagCategory === preset.category ? '#065f46' : '#334155',
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                    >
                      <span style={{ fontSize: 16 }}>{preset.icon}</span>
                      <span>{preset.label.split(' ')[0]} {preset.label.split(' ')[1] || ''}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Test Name Selector */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4, display: 'block' }}>
                  Procedure / Scan Ordered
                </label>
                <select
                  value={diagTest}
                  onChange={e => handleTestChange(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    fontSize: 13,
                    fontWeight: 600,
                    background: '#fff'
                  }}
                >
                  {DIAGNOSTIC_PRESETS.find(p => p.category === diagCategory)?.tests.map(t => (
                    <option key={t.name} value={t.name}>{t.name}</option>
                  ))}
                </select>
              </div>

              {/* Room & Priority Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4, display: 'block' }}>
                    Target Scan Room
                  </label>
                  <select
                    value={diagRoom}
                    onChange={e => setDiagRoom(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '9px 10px',
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      fontSize: 12,
                      fontWeight: 600,
                      background: '#fff'
                    }}
                  >
                    {DIAGNOSTIC_PRESETS.find(p => p.category === diagCategory)?.rooms.map(rm => (
                      <option key={rm} value={rm}>{rm}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4, display: 'block' }}>
                    Clinical Priority
                  </label>
                  <select
                    value={diagPriority}
                    onChange={e => setDiagPriority(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '9px 10px',
                      borderRadius: 8,
                      border: diagPriority === 'urgent' ? '2px solid #dc2626' : '1px solid #cbd5e1',
                      fontSize: 12,
                      fontWeight: 700,
                      background: diagPriority === 'urgent' ? '#fef2f2' : '#fff',
                      color: diagPriority === 'urgent' ? '#991b1b' : '#334155'
                    }}
                  >
                    <option value="routine">Routine</option>
                    <option value="urgent">🚨 Urgent / STAT</option>
                  </select>
                </div>
              </div>

              {/* Pre-Procedure Preparation Instructions */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4, display: 'block' }}>
                  Pre-Scan Preparation Instructions (Pushed to Patient Mobile Pass)
                </label>
                <textarea
                  rows={2}
                  value={diagInstructions}
                  onChange={e => setDiagInstructions(e.target.value)}
                  placeholder="E.g., Full bladder required: Drink 4-5 glasses of water 1 hour prior to scan."
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    fontSize: 12,
                    lineHeight: '1.4',
                    background: '#f8fafc'
                  }}
                  required
                />
                <span style={{ fontSize: 10, color: '#64748b', display: 'block', marginTop: 3 }}>
                  💡 This warning guideline will flash prominently on the patient's phone and alert front-desk technicians.
                </span>
              </div>

              {/* Dual-Queue Auto Transfer Checkbox */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 8,
                background: '#f1f5f9',
                fontSize: 12,
                color: '#334155'
              }}>
                <input
                  type="checkbox"
                  id="auto_complete_consultation"
                  checked={diagAutoComplete}
                  onChange={e => setDiagAutoComplete(e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: '#059669', cursor: 'pointer' }}
                />
                <label htmlFor="auto_complete_consultation" style={{ cursor: 'pointer', margin: 0, fontWeight: 600 }}>
                  Mark doctor consultation complete &amp; transfer patient to Diagnostic Stream
                </label>
              </div>

              {/* Submission Action */}
              <div style={{ marginTop: 6 }}>
                <button
                  type="submit"
                  disabled={savingDiagnostics}
                  className="button primary"
                  style={{ width: '100%', padding: '12px', fontSize: 13, fontWeight: 700, background: '#059669', borderColor: '#047857' }}
                >
                  {savingDiagnostics ? 'Routing Patient...' : `🔬 Route Token to ${diagRoom}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable Clinic Standee Poster */}
      {showPoster && (
        <div
          className="modal-backdrop qr-modal-backdrop"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 999999,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            WebkitBackdropFilter: 'blur(4px)'
          }}
          onClick={() => setShowPoster(false)}
        >
          <div className="prescription-slip printable-poster" style={{ maxWidth: 440, width: '92%', textAlign: 'center', padding: '36px 30px', position: 'relative', zIndex: 1000000 }} onClick={e => e.stopPropagation()}>
            <div className="brand" style={{ justifyContent: 'center', marginBottom: 10, padding: 0 }}>
              <div className="brand-mark">+</div>
              <span>care<span>queue</span></span>
            </div>
            <h2 style={{ fontSize: 24, margin: '8px 0 4px', fontFamily: 'Manrope, sans-serif' }}>{clinic?.name || 'Clinic'}</h2>
            <p style={{ color: '#64748b', fontSize: 12, margin: '0 0 20px' }}>Skip the waiting room. Scan with phone camera to join queue &amp; track your visit live.</p>

            <div style={{ background: '#f8fafc', padding: 16, borderRadius: 16, display: 'inline-block', border: '2px solid #e2e8f0', margin: '0 auto 16px' }}>
              <QRCodeCanvas value={checkInUrl} size={220} includeMargin />
            </div>

            <p style={{ fontSize: 12, fontWeight: 600, color: '#047857', wordBreak: 'break-all' }}>{checkInUrl}</p>
            <p style={{ fontSize: 10, color: '#94a3b8', margin: '14px 0 24px' }}>Scan with camera or mobile browser · Live token status on your phone</p>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              <button className="button primary" onClick={() => window.print()}>
                Print Reception Poster
              </button>
              <button className="button secondary" onClick={() => setShowPoster(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clinic setup drawer */}
      {showClinic && (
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
          onClick={() => setShowClinic(false)}
        >
          <div
            className="clinic-drawer"
            style={{
              position: 'relative',
              zIndex: 1000000,
              width: 480,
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
                ⚙ CLINIC CONFIGURATION
              </span>
              <button
                type="button"
                onClick={() => setShowClinic(false)}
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
                aria-label="Close clinic setup drawer"
              >
                ✕ Close
              </button>
            </div>

            <div className="drawer-header" style={{ marginBottom: 12 }}>
              <div>
                <h2>Your clinic</h2>
              </div>
            </div>
            <form onSubmit={saveClinic} noValidate>
              {availableClinics.length > 1 && (
                <div style={{ marginBottom: 14, padding: '10px 12px', background: '#eff6ff', borderRadius: 8, border: '1px solid #bfdbfe' }}>
                  <label style={{ margin: 0, fontSize: 12, fontWeight: 700, color: '#1e40af' }}>
                    Active Clinic Facility:
                    <select
                      value={clinic?.id || ''}
                      onChange={e => switchClinic(e.target.value)}
                      style={{ width: '100%', marginTop: 6, padding: '8px 10px', borderRadius: 6, border: '1px solid #93c5fd', background: '#fff', fontSize: 13, fontWeight: 600, color: '#0f172a' }}
                    >
                      {availableClinics.map(c => (
                        <option key={c.id} value={c.id}>
                          🏥 {c.name || 'Unnamed Clinic'} ({c.slug})
                        </option>
                      ))}
                    </select>
                  </label>
                  <small style={{ display: 'block', marginTop: 4, fontSize: 10, color: '#3b82f6' }}>
                    Switching clinic will connect your consultation chamber and live queue to this facility.
                  </small>
                </div>
              )}
              <p className="field-help">Update your clinic name, hours, and staff code, then click Save clinic.</p>
              <label>
                Clinic name
                <input value={clinicName} onChange={e => setClinicName(e.target.value)} autoComplete="off" />
              </label>
              <label>
                Public check-in slug
                <input value={clinicSlug} onChange={e => setClinicSlug(e.target.value)} autoComplete="off" />
                <small className="field-help">Patients use /check-in/{clinicSlug || 'your-clinic'}.</small>
              </label>
              <label>
                Staff access code
                <input value={staffAccessCode} onChange={e => setStaffAccessCode(e.target.value.toUpperCase())} placeholder="E.g. FRONTDESK-2026" />
                <small className="field-help">Share this code privately with trusted front-desk staff.</small>
              </label>
              <button className="button secondary" type="button" onClick={saveStaffCode}>Save staff code</button>

              {/* Connected Front Desk Staff Roster */}
              <div style={{ marginTop: 14, padding: '12px', background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                    Connected Staff Team ({linkedStaff.length})
                  </span>
                  <span style={{ fontSize: 10, color: '#64748b' }}>
                    {linkedStaff.length > 0 ? 'Active Front Desk' : 'No staff yet'}
                  </span>
                </div>
                {linkedStaff.length === 0 ? (
                  <p style={{ margin: 0, fontSize: 11, color: '#64748b', lineHeight: 1.4 }}>
                    Share your staff access code with front-desk receptionists or pharmacists to link them to this clinic.
                  </p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {linkedStaff.map(member => (
                      <div key={member.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 8px', background: '#ffffff', borderRadius: 6, border: '1px solid #cbd5e1' }}>
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 600, color: '#0f172a' }}>{member.memberName}</div>
                          <div style={{ fontSize: 10, color: '#64748b' }}>
                            {member.role || 'Reception'} {member.memberPhone ? `· ${member.memberPhone}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeStaffMember(member.id, member.memberName)}
                          style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: 11, fontWeight: 600, padding: '2px 6px' }}
                          title="Remove staff member from clinic"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12 }}>
                <label>
                  Opening time
                  <input type="time" value={openingTime} onChange={e => setOpeningTime(e.target.value)} />
                </label>
                <label>
                  Closing time
                  <input type="time" value={closingTime} onChange={e => setClosingTime(e.target.value)} />
                </label>
              </div>
              <label>
                Slot duration (minutes)
                <input type="number" min="5" max="120" step="5" value={slotDuration} onChange={e => setSlotDuration(e.target.value)} />
                <small className="field-help">Length of each appointment booking slot for patients.</small>
              </label>
              {qrUsesLocalAddress && <div className="form-error">Set NEXT_PUBLIC_APP_URL to a public HTTPS URL before scanning.</div>}
              <div id="clinic-qr" className="clinic-qr">
                <QRCodeCanvas value={checkInUrl} size={180} includeMargin />
              </div>
              <p className="qr-caption">{checkInUrl}</p>
              <div className="drawer-footer">
                <button className="button secondary" type="button" onClick={downloadQr}>Download QR</button>
                <button className="button primary">Save clinic</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Chamber Switcher & Multi-Doctor Coordination Modal */}
      {showChamberModal && (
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
          onClick={() => setShowChamberModal(false)}
        >
          <div
            className="drawer"
            style={{
              position: 'relative',
              zIndex: 1000000,
              width: 520,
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
              background: '#eff6ff',
              border: '1px solid #bfdbfe',
              borderRadius: 8,
              marginBottom: 16
            }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: '#1d4ed8', display: 'flex', alignItems: 'center', gap: 6 }}>
                🚪 MULTI-DOCTOR OPD &amp; CHAMBERS
              </span>
              <button
                type="button"
                onClick={() => setShowChamberModal(false)}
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
                aria-label="Close chamber selector drawer"
              >
                ✕ Close
              </button>
            </div>

            <div className="drawer-header" style={{ marginBottom: 12 }}>
              <div>
                <h2 style={{ fontSize: 18 }}>Select Consulting Chamber</h2>
              </div>
            </div>

            <div className="drawer-body" style={{ gap: 16 }}>
              {/* Active Chamber Highlight */}
              <div style={{
                padding: '14px 16px',
                borderRadius: 12,
                background: '#eff6ff',
                border: '1px solid #bfdbfe',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}>
                <div>
                  <span style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', color: '#1d4ed8', letterSpacing: '0.05em' }}>
                    Current Active Room
                  </span>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#1e3a8a', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>🚪</span>
                    <span>{activeChamber}</span>
                  </div>
                  <small style={{ color: '#3b82f6', fontSize: 11 }}>
                    All called patients and tokens will be routed here.
                  </small>
                </div>
                <span style={{
                  background: '#2563eb',
                  color: '#fff',
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '4px 10px',
                  borderRadius: 20
                }}>
                  ACTIVE
                </span>
              </div>

              {/* Chamber Picker Grid */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 8, display: 'block' }}>
                  Available Clinic Chambers
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                  {(clinic?.chambers || DEFAULT_CHAMBERS).map(chamberName => {
                    const isSelected = activeChamber === chamberName
                    // Check if another doctor is in this room
                    const otherDocEntry = clinic?.activeChambers && Object.entries(clinic.activeChambers).find(
                      ([docId, info]) => docId !== user?.id && info?.chamber === chamberName
                    )
                    const otherDoc = otherDocEntry ? otherDocEntry[1] : null

                    return (
                      <button
                        key={chamberName}
                        type="button"
                        onClick={() => {
                          switchChamber(chamberName)
                          setShowChamberModal(false)
                        }}
                        style={{
                          padding: '12px 14px',
                          borderRadius: 10,
                          textAlign: 'left',
                          border: isSelected ? '2px solid #2563eb' : '1px solid #e2e8f0',
                          background: isSelected ? '#eff6ff' : '#ffffff',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <strong style={{ fontSize: 13, color: isSelected ? '#1d4ed8' : '#0f172a' }}>
                            🚪 {chamberName}
                          </strong>
                          {isSelected && <span style={{ color: '#2563eb', fontSize: 14 }}>✓</span>}
                        </div>
                        {otherDoc ? (
                          <div style={{ fontSize: 10, color: '#dc2626', fontWeight: 600, marginTop: 4 }}>
                            Occupied: {otherDoc.doctorName}
                          </div>
                        ) : (
                          <div style={{ fontSize: 10, color: '#059669', fontWeight: 600, marginTop: 4 }}>
                            Available for selection
                          </div>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Add Custom Chamber */}
              <form onSubmit={addNewChamber} style={{ display: 'flex', gap: 8 }}>
                <input
                  value={newChamberInput}
                  onChange={e => setNewChamberInput(e.target.value)}
                  placeholder="E.g. Room 104, Chamber 4, USG OPD"
                  style={{ flex: 1, fontSize: 12, padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1' }}
                />
                <button type="submit" className="button secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                  + Add &amp; Switch
                </button>
              </form>

              {/* Clinical Specialty Focus */}
              <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Specialty OPD Focus
                  </label>
                  <span style={{ fontSize: 10, color: '#64748b' }}>Filters your live queue stream</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setDepartmentFilter('all')
                      setDoctorSpecialty('all')
                      if (typeof window !== 'undefined') localStorage.setItem('carequeue_doctor_specialty', 'all')
                    }}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: departmentFilter === 'all' ? 700 : 500,
                      border: departmentFilter === 'all' ? '2px solid #059669' : '1px solid #cbd5e1',
                      background: departmentFilter === 'all' ? '#ecfdf5' : '#ffffff',
                      color: departmentFilter === 'all' ? '#065f46' : '#475569',
                      cursor: 'pointer',
                      textAlign: 'center'
                    }}
                  >
                    All Specialties
                  </button>
                  {DEFAULT_DEPARTMENTS.map(dept => {
                    const isSel = departmentFilter === dept.id
                    return (
                      <button
                        key={dept.id}
                        type="button"
                        onClick={() => {
                          setDepartmentFilter(dept.id)
                          setDoctorSpecialty(dept.id)
                          if (typeof window !== 'undefined') localStorage.setItem('carequeue_doctor_specialty', dept.id)
                        }}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 8,
                          fontSize: 11,
                          fontWeight: isSel ? 700 : 500,
                          border: isSel ? `2px solid ${dept.color}` : '1px solid #cbd5e1',
                          background: isSel ? dept.bg : '#ffffff',
                          color: isSel ? dept.color : '#475569',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 2
                        }}
                      >
                        <span style={{ fontSize: 14 }}>{dept.icon}</span>
                        <span style={{ fontSize: 10, lineHeight: 1.2 }}>{dept.shortName}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Multi-Doctor Coordination Live Overview */}
              {clinic?.activeChambers && Object.keys(clinic.activeChambers).length > 0 && (
                <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
                  <h4 style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', marginBottom: 8 }}>
                    Other Doctors in OPD Today
                  </h4>
                  <div style={{ display: 'grid', gap: 6 }}>
                    {Object.entries(clinic.activeChambers).map(([docId, info]) => {
                      if (docId === user?.id) return null
                      return (
                        <div key={docId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: '#f8fafc', borderRadius: 8, border: '1px solid #e2e8f0', fontSize: 12 }}>
                          <div>
                            <strong style={{ color: '#0f172a' }}>{info?.doctorName || 'Doctor'}</strong>
                            <span style={{ color: '#64748b', marginLeft: 6 }}>· 🚪 {info?.chamber || 'Chamber'}</span>
                          </div>
                          <span style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 12,
                            background: info?.status === 'in_consultation' ? '#e0f2fe' : info?.status === 'called' ? '#dcfce7' : info?.status === 'on_break' ? '#fef3c7' : '#f1f5f9',
                            color: info?.status === 'in_consultation' ? '#0369a1' : info?.status === 'called' ? '#166534' : info?.status === 'on_break' ? '#92400e' : '#475569'
                          }}>
                            {info?.status === 'in_consultation' ? `Serving Token ${formatTokenDisplay(info?.currentToken || 1, info?.departmentPrefix)}` : info?.status === 'called' ? 'Calling Patient' : info?.status === 'on_break' ? 'On Break' : 'Available'}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="drawer-footer">
              <button type="button" className="button secondary" onClick={() => setShowChamberModal(false)} style={{ width: '100%' }}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 📢 1-Click Doctor Delay Broadcast Modal */}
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
              {delayMinutes > 0 ? (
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
                  {broadcastingDelay ? 'Broadcasting...' : `📢 Broadcast +${customDelayInput || selectedDelayPreset}m Delay`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="toast">
          <span className="toast-check"><Icon name="check" size={15}/></span>
          {toast}
        </div>
      )}
    </div>
  )
}
