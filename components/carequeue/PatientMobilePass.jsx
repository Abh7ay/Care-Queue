'use client'

import React, { useEffect, useState, useRef } from 'react'
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  getDoc,
  setDoc,
  addDoc,
  updateDoc,
  getDocs,
  serverTimestamp,
  limit
} from 'firebase/firestore'
import { db } from '../../lib/firebase'
import { generateNextToken, getClinicBySlug, getTodayDateString } from '../../lib/db'
import {
  buildQueueLookupId,
  generateCancelSecret,
  registerCancelSecret,
  syncQueueMirror,
  syncQueueStatusUpdate
} from '../../lib/queueStatusSync'
import PushNotificationPrompt from './PushNotificationPrompt'
import QueueJourneyStepper from './QueueJourneyStepper'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  formatTokenDisplay,
  suggestDepartmentFromReason
} from '../../lib/departments'

export default function PatientMobilePass({ clinicSlug, onStaffSignIn }) {
  const [clinic, setClinic] = useState(null)
  const [loadingClinic, setLoadingClinic] = useState(true)
  const [patientName, setPatientName] = useState('')
  const [patientPhone, setPatientPhone] = useState('')
  const [visitReason, setVisitReason] = useState('')
  const [customReason, setCustomReason] = useState('')
  const [selectedDepartmentId, setSelectedDepartmentId] = useState('general')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [botTrap, setBotTrap] = useState('')
  const formLoadTimeRef = useRef(Date.now())

  // Active token state
  const [activeTokenId, setActiveTokenId] = useState(null)
  const [activeEntry, setActiveEntry] = useState(null)
  const [queueMeta, setQueueMeta] = useState({
    nowServing: null,
    peopleAhead: 0,
    estimatedWait: 0
  })

  // Auth mode: 'appointment' (Booked Online Self Check-In), 'new' (Walk-in Token), or 'lookup' (Reception Token)
  const [authMode, setAuthMode] = useState('appointment')
  const [lookupPhone, setLookupPhone] = useState('')
  const [lookupTokenNum, setLookupTokenNum] = useState('')
  const [lookupLoading, setLookupLoading] = useState(false)

  // Online Appointment Self Check-In State
  const [aptPhone, setAptPhone] = useState('')
  const [aptSearching, setAptSearching] = useState(false)
  const [foundAppointment, setFoundAppointment] = useState(null)
  const [aptNotFound, setAptNotFound] = useState(false)
  const [aptCheckInLoading, setAptCheckInLoading] = useState(false)

  // Device utilities
  const [wakeLockActive, setWakeLockActive] = useState(false)
  const wakeLockRef = useRef(null)
  const prevStatusRef = useRef(null)
  const proximityAlertFiredRef = useRef(false)

  // Confidentiality & Diagnostics State
  const [confidentialMode, setConfidentialMode] = useState(false)
  const [activeDiagOrder, setActiveDiagOrder] = useState(null)

  // DPDP Act 2023 Compliance State (Consent, Minor protection, Grievance modal)
  const [dpdpConsent, setDpdpConsent] = useState(false)
  const [whatsappConsent, setWhatsappConsent] = useState(true)
  const [isMinor, setIsMinor] = useState(false)
  const [parentConsent, setParentConsent] = useState(false)
  const [consentLang, setConsentLang] = useState('en') // 'en' | 'hi'
  const [showPrivacyModal, setShowPrivacyModal] = useState(false)

  const storageKey = `carequeue_token_${clinicSlug || 'default'}`

  // Pure silent haptic vibration patterns (zero sound / no chime)
  const triggerVibration = (pattern = 'called') => {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        if (pattern === 'called') {
          // Gentle triple pocket buzz: Buzz - Pause - Buzz - Pause - Long Buzz
          navigator.vibrate([350, 140, 350, 140, 500])
        } else if (pattern === 'proximity') {
          // Subtle double buzz: "2-3 tokens ahead"
          navigator.vibrate([180, 90, 180])
        } else if (pattern === 'confirm') {
          // Crisp soft tactile click
          navigator.vibrate([70])
        } else if (Array.isArray(pattern)) {
          navigator.vibrate(pattern)
        }
      } catch { }
    }
  }

  // Toggle Screen Wake Lock
  const toggleWakeLock = async () => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      alert('Screen Wake Lock is not supported on this mobile browser.')
      return
    }
    try {
      if (!wakeLockActive) {
        wakeLockRef.current = await navigator.wakeLock.request('screen')
        setWakeLockActive(true)
        wakeLockRef.current.addEventListener('release', () => {
          setWakeLockActive(false)
        })
      } else {
        if (wakeLockRef.current) {
          await wakeLockRef.current.release()
          wakeLockRef.current = null
        }
        setWakeLockActive(false)
      }
    } catch (err) {
      console.warn('Wake lock error:', err)
      setWakeLockActive(false)
    }
  }

  // 1. Fetch clinic details & restore active token from localStorage
  useEffect(() => {
    let isMounted = true

    const init = async () => {
      try {
        let clinicData = null
        if (clinicSlug) {
          clinicData = await getClinicBySlug(clinicSlug)
        }
        if (!clinicData && db) {
          const snap = await getDocs(query(collection(db, 'clinics'), limit(1)))
          if (!snap.empty) {
            clinicData = { id: snap.docs[0].id, ...snap.docs[0].data() }
          }
        }

        if (isMounted) {
          setClinic(clinicData)
          setLoadingClinic(false)
        }

        // Restore active token from localStorage or from URL search params (e.g. from WhatsApp live pass link)
        const savedTokenId = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null
        if (savedTokenId && isMounted) {
          setActiveTokenId(savedTokenId)
        } else if (clinicData?.id && typeof window !== 'undefined') {
          const urlParams = new URLSearchParams(window.location.search)
          const urlToken = urlParams.get('token')
          const urlPhone = urlParams.get('phone')
          if (urlToken && urlPhone) {
            const parsedNum = Number(String(urlToken).replace(/[^0-9]/g, ''))
            const cleanPhone = String(urlPhone).replace(/[^0-9]/g, '')
            if (parsedNum && cleanPhone) {
              setLookupTokenNum(String(urlToken))
              setLookupPhone(String(urlPhone))
              try {
                const lookupKey = buildQueueLookupId(clinicData.id, cleanPhone, parsedNum, getTodayDateString())
                if (lookupKey) {
                  const lookupSnap = await getDoc(doc(db, 'queue_lookups', lookupKey))
                  const qEntryId = lookupSnap.exists() ? lookupSnap.data()?.queueEntryId : null
                  if (qEntryId && isMounted) {
                    localStorage.setItem(storageKey, qEntryId)
                    setActiveTokenId(qEntryId)
                  }
                }
              } catch (e) {
                console.warn('Auto token lookup notice:', e.message)
              }
            }
          }
        }
      } catch (err) {
        console.error('Error fetching clinic:', err)
        if (isMounted) setLoadingClinic(false)
      }
    }

    init()
    return () => {
      isMounted = false
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => { })
      }
    }
  }, [clinicSlug, storageKey])

  // 2. Real-time listener for patient's active entry
  useEffect(() => {
    if (!db || !activeTokenId) {
      setActiveEntry(null)
      return
    }

    const unsubEntry = onSnapshot(doc(db, 'queue_entries', activeTokenId), snap => {
      if (snap.exists()) {
        const data = { id: snap.id, ...snap.data() }
        setActiveEntry(data)

        // Check if status changed to 'called'
        if (data.status === 'called' && prevStatusRef.current && prevStatusRef.current !== 'called') {
          triggerVibration('called')
        }
        prevStatusRef.current = data.status
      } else {
        // Document deleted or invalid
        localStorage.removeItem(storageKey)
        setActiveTokenId(null)
        setActiveEntry(null)
      }
    }, err => {
      console.warn('Active token listener error:', err)
    })

    return () => unsubEntry()
  }, [activeTokenId, storageKey])

  // 3. Real-time listener for zero-PII clinic queue status mirror to count people ahead & now serving
  useEffect(() => {
    if (!db || !clinic?.id || !activeEntry?.tokenNumber) return

    const todayStr = activeEntry?.entryDate || getTodayDateString()
    const q = query(
      collection(db, 'queue_status'),
      where('clinicId', '==', clinic.id)
    )

    const unsubQueue = onSnapshot(q, snap => {
      let ahead = 0
      let currentServingToken = null

      snap.forEach(docSnap => {
        const d = docSnap.data()
        // Ignore records from different calendar days if entryDate is recorded
        if (d.entryDate && d.entryDate !== todayStr) return
        const tNum = d.tokenNumber || 0

        const myDept = activeEntry.department
        const isSameDept = !myDept || !d.department || d.department === myDept

        // Find who is currently in consultation or called
        if (d.status === 'in_consultation' || d.status === 'called') {
          if (isSameDept) {
            if (!currentServingToken || tNum > currentServingToken) {
              currentServingToken = tNum
            }
          }
        }

        // Count active tokens ahead of current patient in this department
        if (
          ['waiting', 'called', 'in_consultation'].includes(d.status) &&
          tNum < activeEntry.tokenNumber &&
          isSameDept
        ) {
          ahead++
        }
      })

      // Proximity alert trigger when 1-3 people ahead
      if (ahead <= 3 && ahead > 0 && !proximityAlertFiredRef.current) {
        triggerVibration('proximity')
        proximityAlertFiredRef.current = true
      } else if (ahead > 3) {
        proximityAlertFiredRef.current = false
      }

      const waitMins = ahead * (clinic.averageConsultationMinutes || 10) + (Number(clinic.delayMinutes) || 0)
      setQueueMeta({
        nowServing: currentServingToken,
        peopleAhead: ahead,
        estimatedWait: waitMins
      })
    })

    return () => unsubQueue()
  }, [clinic?.id, activeEntry?.tokenNumber, clinic?.averageConsultationMinutes, clinic?.delayMinutes])

// 4. Real-time listener for patient's diagnostic order
useEffect(() => {
  if (!db || !activeTokenId) {
    setActiveDiagOrder(null)
    return
  }

  const qDiag = query(
    collection(db, 'diagnostics_orders'),
    where('queueEntryId', '==', activeTokenId),
    limit(1)
  )

  const unsubDiag = onSnapshot(qDiag, snap => {
    if (!snap.empty) {
      setActiveDiagOrder({ id: snap.docs[0].id, ...snap.docs[0].data() })
    } else {
      setActiveDiagOrder(null)
    }
  }, err => console.warn('Pass Diag listener notice:', err.message))

  return () => unsubDiag()
}, [activeTokenId])

const getMaskedPatientId = (name, tokenNum, reason) => {
  const cleanReason = (reason || '').toLowerCase()
  let prefix = 'OPD'
  if (cleanReason.includes('mtp') || cleanReason.includes('abortion')) prefix = 'MTP'
  else if (cleanReason.includes('gyn') || cleanReason.includes('pregnancy') || cleanReason.includes('antenatal')) prefix = 'GYN'
  else if (cleanReason.includes('usg') || cleanReason.includes('ultrasound') || cleanReason.includes('scan')) prefix = 'USG'
  else if (cleanReason.includes('ct') || cleanReason.includes('xray')) prefix = 'RAD'
  else if (cleanReason.includes('cardio') || cleanReason.includes('ecg')) prefix = 'CRD'
  else if (cleanReason.includes('blood') || cleanReason.includes('lab')) prefix = 'LAB'

  const initial = name ? name.trim().charAt(0).toUpperCase() : 'P'
  const padNum = String(tokenNum || 1).padStart(3, '0')
  return `${prefix}-${initial}${padNum}`
}

const shareTokenWhatsApp = () => {
  if (!activeEntry || typeof window === 'undefined') return
  const tokenFormatted = formatTokenDisplay(activeEntry.tokenNumber || 1, activeEntry.departmentPrefix)
  const clinicTitle = clinic?.name || 'Clinic'
  const statusText = (activeEntry.status || 'waiting').replace('_', ' ').toUpperCase()
  const waitText = queueMeta.peopleAhead > 0
    ? `There are ${queueMeta.peopleAhead} patient(s) ahead (~${queueMeta.estimatedWait} mins wait).`
    : `Your turn is coming up right now!`

  const delayNotice = clinic?.delayMinutes > 0
    ? `\n⚠️ *Notice:* Doctor queue delayed by ~${clinic.delayMinutes} mins (${clinic.delayReason || 'Attending urgent case'}).`
    : ''
  const msg = `🏥 *CareQueue Live Token Pass*\n*Clinic:* ${clinicTitle}\n*Token:* ${tokenFormatted}\n*Status:* ${statusText}\n${waitText}${delayNotice}\n\nTrack your live queue position here:\n${window.location.href}`

  window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`, '_blank')
}

// Handle new check-in submission
const handleCheckIn = async e => {
  e.preventDefault()
  setErrorMessage('')

  // Anti-bot honeypot check (hidden field filled only by automated bots)
  if (botTrap) {
    return setErrorMessage('Verification error. Please refresh the page.')
  }

  // Sub-second automated submission check (humans take at least 1.2s to fill the form)
  if (Date.now() - formLoadTimeRef.current < 1200) {
    return setErrorMessage('Please take a moment before submitting.')
  }

  const cleanName = patientName.trim()
  const cleanPhone = patientPhone.trim()
  const finalReason = customReason.trim() || visitReason || 'General Consultation'

  if (!cleanName) return setErrorMessage('Please enter your full name.')
  if (!cleanPhone || cleanPhone.replace(/[^0-9]/g, '').length < 8) {
    return setErrorMessage('Please enter a valid mobile phone number.')
  }
  if (!clinic?.id) return setErrorMessage('Clinic is not available for check-in.')

  // DPDP Act 2023 Section 6: Explicit Consent Validation
  if (!dpdpConsent) {
    return setErrorMessage(
      consentLang === 'hi'
        ? 'कृपया जारी रखने के लिए डेटा प्रसंस्करण सहमति स्वीकार करें।'
        : 'Please accept the data processing consent to generate your token.'
    )
  }

  // DPDP Act 2023 Section 9: Children's Data Protection (<18 years requires verifiable parental consent)
  if (isMinor && !parentConsent) {
    return setErrorMessage(
      consentLang === 'hi'
        ? 'नाबालिग (<18) मरीज के लिए माता-पिता/अभिभावक की सहमति अनिवार्य है।'
        : 'Parental/Guardian consent is required for patients under 18 years of age.'
    )
  }

  // Anti-abuse cooldown check (30 seconds between token requests per device)
  const lastCheckIn = typeof window !== 'undefined' ? localStorage.getItem('carequeue_last_checkin_ts') : null
  if (lastCheckIn && Date.now() - Number(lastCheckIn) < 30000) {
    const waitSecs = Math.ceil((30000 - (Date.now() - Number(lastCheckIn))) / 1000)
    return setErrorMessage(`Please wait ${waitSecs}s before generating another token.`)
  }

  setIsSubmitting(true)
  try {
    const deptObj = getDepartmentById(selectedDepartmentId) || DEFAULT_DEPARTMENTS[0]
    const nextNum = await generateNextToken(clinic.id, deptObj.id)

    const walkInPayload = {
      clinicId: clinic.id,
      patientName: cleanName,
      patientPhone: cleanPhone,
      visitReason: finalReason,
      department: deptObj.id,
      departmentName: deptObj.shortName,
      departmentPrefix: deptObj.prefix,
      departmentIcon: deptObj.icon,
      departmentColor: deptObj.color,
      departmentBg: deptObj.bg,
      departmentBorder: deptObj.border,
      assignedChamber: deptObj.defaultChamber,
      tokenNumber: nextNum,
      status: 'waiting',
      entryDate: getTodayDateString(),
      checkedInAt: serverTimestamp(),
      source: 'qr_mobile',
      // Verifiable DPDP Consent Audit Trail
      consentRecord: {
        dpdpAgreed: true,
        consentedAt: new Date().toISOString(),
        whatsappOptIn: Boolean(whatsappConsent),
        isMinor: Boolean(isMinor),
        parentConsent: Boolean(parentConsent),
        noticeVersion: 'DPDP-2026.1',
        language: consentLang,
        dataFiduciary: clinic.name || 'Clinic',
        dataProcessor: 'CareQueue'
      }
    }
    const docRef = doc(collection(db, 'queue_entries'))
    const cancelSecret = generateCancelSecret()
    await registerCancelSecret(db, docRef.id, clinic.id, cancelSecret)
    await setDoc(docRef, walkInPayload)
    await syncQueueMirror(db, docRef.id, walkInPayload)

    localStorage.setItem(storageKey, docRef.id)
    localStorage.setItem(`${storageKey}_secret`, cancelSecret)
    localStorage.setItem('carequeue_last_checkin_ts', Date.now().toString())
    setActiveTokenId(docRef.id)
    triggerVibration('confirm')
  } catch (err) {
    setErrorMessage(err?.message || 'Check-in failed. Please try again.')
  } finally {
    setIsSubmitting(false)
  }
}

// Handle token lookup & verification for patients who received a staff-generated token
const handleLookup = async e => {
  e.preventDefault()
  setErrorMessage('')

  const parsedNum = Number(String(lookupTokenNum).replace(/[^0-9]/g, ''))
  const cleanPhone = lookupPhone.replace(/[^0-9]/g, '')

  if (!parsedNum || parsedNum < 1) {
    return setErrorMessage('Please enter a valid token number (e.g. 14 or A-014).')
  }
  if (!cleanPhone || cleanPhone.length < 6) {
    return setErrorMessage('Please enter the phone number you gave to clinic staff.')
  }
  if (!clinic?.id) {
    return setErrorMessage('Clinic workspace is loading. Please wait a moment.')
  }

  setLookupLoading(true)
  try {
    // Deterministic lookup via zero-enumeration queue_lookups index (no collection list scan)
    const lookupKey = buildQueueLookupId(clinic.id, cleanPhone, parsedNum, getTodayDateString())
    if (!lookupKey) {
      setErrorMessage('Enter a valid 10-digit phone number and token number.')
      setLookupLoading(false)
      return
    }

    const lookupSnap = await getDoc(doc(db, 'queue_lookups', lookupKey))
    if (!lookupSnap.exists() || !lookupSnap.data()?.queueEntryId) {
      setErrorMessage(`Token ${String(parsedNum).padStart(3, '0')} was not found for this phone number today. Please confirm your token and phone number with reception.`)
      setLookupLoading(false)
      return
    }

    const qEntryId = lookupSnap.data().queueEntryId
    const matchDoc = await getDoc(doc(db, 'queue_entries', qEntryId))
    if (!matchDoc.exists()) {
      setErrorMessage(`Token ${String(parsedNum).padStart(3, '0')} was not found in clinic records.`)
      setLookupLoading(false)
      return
    }

    const data = matchDoc.data()
    const entryPhone = (data.patientPhone || '').replace(/[^0-9]/g, '')
    if (entryPhone && cleanPhone.length >= 7 && entryPhone.slice(-10) !== cleanPhone.slice(-10)) {
      setErrorMessage(`Verification failed: The phone number does not match clinic records for Token ${String(parsedNum).padStart(3, '0')}.`)
      setLookupLoading(false)
      return
    }

    // Verification successful! Save to local storage for automatic reconnection
    localStorage.setItem(storageKey, matchDoc.id)
    setActiveTokenId(matchDoc.id)
    triggerVibration('confirm')
  } catch (err) {
    setErrorMessage(err?.message || 'Verification failed. Please try again.')
  } finally {
    setLookupLoading(false)
  }
}

// Handle Appointment Search by Phone
const handleAppointmentSearch = async e => {
  if (e && e.preventDefault) e.preventDefault()
  setErrorMessage('')
  setAptNotFound(false)
  setFoundAppointment(null)

  const cleanPhone = aptPhone.replace(/[^0-9]/g, '').slice(-10)
  if (!cleanPhone || cleanPhone.length < 10) {
    return setErrorMessage('Please enter a valid 10-digit mobile number.')
  }
  if (!clinic?.id) {
    return setErrorMessage('Clinic workspace is loading. Please wait a moment.')
  }

  setAptSearching(true)
  try {
    const todayStr = getTodayDateString()
    const checkInKey = `${clinic.id}_${cleanPhone}_${todayStr}`

    let checkInSnap = null
    try {
      checkInSnap = await getDoc(doc(db, 'appointment_checkins', checkInKey))
    } catch (err) {
      console.warn('appointment_checkins lookup notice:', err.message)
    }

    if (checkInSnap && checkInSnap.exists()) {
      const data = checkInSnap.data()
      // If already arrived/checked in today, auto-reconnect to active token!
      if (data.status === 'arrived' && data.queueEntryId) {
        localStorage.setItem(storageKey, data.queueEntryId)
        setActiveTokenId(data.queueEntryId)
        triggerVibration('confirm')
        return
      }

      setFoundAppointment({
        id: data.appointmentId || checkInSnap.id,
        checkInKey,
        ...data
      })
      triggerVibration('confirm')
    } else {
      // Fallback: check appointments collection directly for matches today
      try {
        const qApt = query(
          collection(db, 'appointments'),
          where('clinicId', '==', clinic.id),
          where('patientPhone', '==', cleanPhone),
          limit(5)
        )
        const aptSnap = await getDocs(qApt)
        const matches = aptSnap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .filter(a => {
            const dateStr = (a.appointmentAt || a.appointment_at || '').slice(0, 10)
            return (dateStr === todayStr || !dateStr) && ['scheduled', 'confirmed'].includes(a.status)
          })

        if (matches.length > 0) {
          const match = matches[0]
          setFoundAppointment({
            id: match.id,
            checkInKey,
            appointmentId: match.id,
            clinicId: clinic.id,
            patientName: match.patientName || match.patient_name || 'Patient',
            patientPhone: cleanPhone,
            appointmentAt: match.appointmentAt || match.appointment_at,
            doctorName: match.doctorName || null,
            visitReason: match.visitReason || match.visit_reason || 'Doctor Consultation',
            status: match.status
          })
          triggerVibration('confirm')
        } else {
          setAptNotFound(true)
        }
      } catch {
        setAptNotFound(true)
      }
    }
  } catch (err) {
    setErrorMessage(err?.message || 'Failed to search for appointment. Please try again.')
  } finally {
    setAptSearching(false)
  }
}

// Handle Self Check-In for Found Appointment
const handleAppointmentCheckIn = async () => {
  if (!foundAppointment || !clinic?.id) return
  setErrorMessage('')
  setAptCheckInLoading(true)

  try {
    const aptDept = getDepartmentById(foundAppointment.department || suggestDepartmentFromReason(foundAppointment.visitReason)) || DEFAULT_DEPARTMENTS[0]
    const nextNum = await generateNextToken(clinic.id, aptDept.id)

    // Add to live queue entries stream & zero-PII mirrors
    const aptQueuePayload = {
      clinicId: clinic.id,
      patientName: foundAppointment.patientName || 'Patient',
      patientPhone: foundAppointment.patientPhone || aptPhone.replace(/[^0-9]/g, ''),
      visitReason: foundAppointment.visitReason || 'Booked Appointment',
      department: aptDept.id,
      departmentName: aptDept.shortName,
      departmentPrefix: aptDept.prefix,
      departmentIcon: aptDept.icon,
      departmentColor: aptDept.color,
      departmentBg: aptDept.bg,
      departmentBorder: aptDept.border,
      assignedChamber: foundAppointment.chamber || aptDept.defaultChamber,
      tokenNumber: nextNum,
      status: 'waiting',
      isAppointment: true,
      source: 'website_appointment',
      appointmentId: foundAppointment.appointmentId || foundAppointment.id || null,
      assignedDoctorName: foundAppointment.doctorName || null,
      entryDate: getTodayDateString(),
      checkedInAt: serverTimestamp(),
      consentRecord: {
        dpdpAgreed: true,
        consentedAt: new Date().toISOString(),
        whatsappOptIn: Boolean(whatsappConsent),
        source: 'qr_self_check_in',
        language: consentLang,
        dataFiduciary: clinic.name || 'Clinic',
        dataProcessor: 'CareQueue'
      }
    }
    const docRef = doc(collection(db, 'queue_entries'))
    const cancelSecret = generateCancelSecret()
    await registerCancelSecret(db, docRef.id, clinic.id, cancelSecret)
    await setDoc(docRef, aptQueuePayload)
    await syncQueueMirror(db, docRef.id, aptQueuePayload)

    // Update appointment_checkins record with strictly allowed transition fields
    if (foundAppointment.checkInKey) {
      try {
        await updateDoc(doc(db, 'appointment_checkins', foundAppointment.checkInKey), {
          status: 'arrived',
          tokenNumber: nextNum,
          queueEntryId: docRef.id,
          arrivedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        })
      } catch (e) {
        console.warn('appointment_checkins update notice:', e.message)
      }
    }

    // Update appointments document status to arrived
    const aptId = foundAppointment.appointmentId || foundAppointment.id
    if (aptId) {
      try {
        await updateDoc(doc(db, 'appointments', aptId), {
          status: 'arrived',
          tokenNumber: nextNum,
          queueEntryId: docRef.id,
          arrivedAt: serverTimestamp()
        })
      } catch (aptErr) {
        console.warn('appointments update notice:', aptErr.message)
      }
    }

    // Update clinic_slots status cleanly
    if (foundAppointment.appointmentAt) {
      try {
        const slotKey = `${clinic.id}_${foundAppointment.appointmentAt.replace(/[:.]/g, '-')}`
        await updateDoc(doc(db, 'clinic_slots', slotKey), {
          status: 'arrived',
          updatedAt: serverTimestamp()
        })
      } catch { }
    }

    localStorage.setItem(storageKey, docRef.id)
    localStorage.setItem(`${storageKey}_secret`, cancelSecret)
    localStorage.setItem('carequeue_last_checkin_ts', Date.now().toString())
    setActiveTokenId(docRef.id)
    triggerVibration('confirm')
  } catch (err) {
    setErrorMessage(err?.message || 'Check-in failed. Please try again or visit reception.')
  } finally {
    setAptCheckInLoading(false)
  }
}

// Cancel or leave queue
const handleLeaveQueue = async () => {
  if (!activeTokenId) return
  const confirmLeave = window.confirm('Are you sure you want to cancel your token and leave the queue?')
  if (!confirmLeave) return

  const cancelSecret = typeof window !== 'undefined' ? localStorage.getItem(`${storageKey}_secret`) : null
  try {
    await updateDoc(doc(db, 'queue_entries', activeTokenId), {
      status: 'cancelled',
      cancelledAt: serverTimestamp(),
      ...(cancelSecret ? { cancelSecret } : {})
    })
    if (activeEntry) {
      await syncQueueStatusUpdate(db, activeEntry, { status: 'cancelled' })
    }
    localStorage.removeItem(storageKey)
    localStorage.removeItem(`${storageKey}_secret`)
    setActiveTokenId(null)
    setActiveEntry(null)
  } catch (err) {
    setErrorMessage('To cancel from a different device, please inform the clinic reception desk.')
  }
}

// Reset to join queue again
const handleCheckInAgain = () => {
  localStorage.removeItem(storageKey)
  setActiveTokenId(null)
  setActiveEntry(null)
  setPatientName('')
  setPatientPhone('')
  setVisitReason('')
  setCustomReason('')
  setAptPhone('')
  setFoundAppointment(null)
  setAptNotFound(false)
}

const commonReasons = [
  'General Consultation',
  'Fever / Cold / Flu',
  'Routine Follow-up',
  'Report Review',
  'Blood Pressure / Sugar Check'
]

if (loadingClinic) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-stone-50 p-6">
      <div className="w-8 h-8 border-3 border-emerald-600 border-t-transparent rounded-full animate-spin mb-3"></div>
      <p className="text-stone-600 text-xs font-medium">Opening live mobile queue...</p>
    </div>
  )
}

return (
  <div className="min-h-screen bg-gradient-to-b from-stone-50 via-emerald-50/20 to-stone-100 flex flex-col items-center px-4 py-6 font-sans">
    {/* Header with Clinic Branding */}
    <header className="w-full max-w-md flex items-center justify-between pb-4 mb-4 border-b border-stone-200/80">
      <div className="flex items-center gap-2">
        <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-lg shadow-sm">
          +
        </div>
        <div>
          <span className="font-extrabold text-stone-900 tracking-tight text-base">
            care<span className="text-emerald-600">queue</span>
          </span>
          <p className="text-[11px] text-stone-500 font-medium leading-none mt-0.5">
            {clinic?.name || 'Medical Clinic'}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 px-2.5 py-1 bg-emerald-100/70 text-emerald-800 text-[11px] font-semibold rounded-full">
        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
        <span>Live Queue</span>
      </div>
    </header>

    {/* Doctor Status Banner for patients in QR mode */}
    {clinic?.availabilityStatus && clinic.availabilityStatus !== 'available' && (
      <div className="w-full max-w-md mx-auto mb-3 p-3 rounded-2xl flex items-center gap-3 border text-xs" style={{
        background: clinic.availabilityStatus === 'on_break' ? '#fffbeb' : '#fef2f2',
        borderColor: clinic.availabilityStatus === 'on_break' ? '#fde68a' : '#fecaca',
        color: clinic.availabilityStatus === 'on_break' ? '#92400e' : '#991b1b'
      }}>
        <span className="text-lg">{clinic.availabilityStatus === 'on_break' ? '☕' : '🚪'}</span>
        <div>
          <strong className="block font-semibold">
            {clinic.availabilityStatus === 'on_break' ? 'Doctor is on a short break' : 'Doctor is currently off-duty'}
          </strong>
          <span className="text-[11px] opacity-90">
            {clinic.availabilityNote ? `"${clinic.availabilityNote}". ` : ''}
            {clinic.availabilityStatus === 'on_break' ? 'Consultations resuming shortly.' : 'Consultations will resume during regular clinic hours.'}
          </span>
        </div>
      </div>
    )}

    {/* Live Doctor Delay Broadcast Banner */}
    {Number(clinic?.delayMinutes) > 0 && (
      <div className="w-full max-w-md mx-auto mb-3 p-3.5 rounded-2xl flex items-start gap-3 border text-xs bg-amber-50 border-amber-300 text-amber-950 shadow-xs animate-in fade-in">
        <span className="text-xl">⚠️</span>
        <div className="flex-1">
          <div className="flex items-center justify-between">
            <strong className="block font-bold text-amber-900 text-xs uppercase tracking-wide">
              Doctor Delayed by ~{clinic.delayMinutes} mins
            </strong>
            <span className="text-[10px] font-extrabold bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full">
              Queue Active
            </span>
          </div>
          <p className="text-xs text-amber-900 font-medium mt-1">
            "{clinic.delayReason || 'Doctor is attending to an urgent clinical case. Thank you for your patience.'}"
          </p>
          <p className="text-[11px] text-amber-800 mt-1 leading-relaxed">
            Your queue position is safely locked. Estimated wait times have been updated. Feel free to wait comfortably outside.
          </p>
        </div>
      </div>
    )}

    {/* Main Content Area */}
    <main className="w-full max-w-md flex-1 flex flex-col justify-center">
      {errorMessage && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center justify-between">
          <span>{errorMessage}</span>
          <button onClick={() => setErrorMessage('')} className="text-red-500 font-bold ml-2">×</button>
        </div>
      )}

      {/* ============================================================== */}
      {/* CASE 1: ACTIVE LIVE TOKEN CARD ON PATIENT'S DEVICE */}
      {/* ============================================================== */}
      {activeEntry ? (
        <div className="space-y-4 animate-in fade-in duration-300">
          {/* Free Web Push Alert Activation Card */}
          <PushNotificationPrompt
            clinicId={clinic?.id}
            queueEntryId={activeEntry.id}
            tokenNumber={activeEntry.tokenNumber}
            patientId={activeEntry.patientId}
            patientPhone={activeEntry.patientPhone}
          />

          {/* CALL ALERT BANNER (If Doctor called the token) */}
          {activeEntry.status === 'called' && (
            <div className="p-4 bg-emerald-600 text-white rounded-2xl shadow-lg ring-4 ring-emerald-300 animate-bounce text-center">
              <div className="text-2xl mb-1">🔔</div>
              <h2 className="text-lg font-black tracking-tight">DOCTOR IS READY FOR YOU!</h2>
              <div className="my-2 inline-flex items-center gap-2 bg-emerald-700/90 px-4 py-1.5 rounded-xl border border-emerald-400 font-bold text-sm tracking-wide shadow-xs">
                <span>🚪 {activeEntry.calledChamber || activeEntry.assignedChamber || 'Chamber 1'}</span>
                {activeEntry.calledByDoctorName && <span>· {activeEntry.calledByDoctorName}</span>}
              </div>
              <p className="text-xs text-emerald-100 mt-1 font-medium">
                Please proceed directly to {activeEntry.calledChamber || activeEntry.assignedChamber || 'the consultation room'} now.
              </p>
            </div>
          )}

          {/* ON-HOLD ALERT BANNER */}
          {activeEntry.status === 'on_hold' && (
            <div className="p-4 bg-amber-500 text-white rounded-2xl shadow-lg ring-4 ring-amber-200 text-center animate-in fade-in">
              <div className="text-2xl mb-1">⏸</div>
              <h2 className="text-lg font-black tracking-tight">YOUR TURN IS TEMPORARILY ON HOLD</h2>
              <div className="my-2 inline-flex items-center gap-2 bg-amber-600/90 px-4 py-1.5 rounded-xl border border-amber-300 font-bold text-xs tracking-wide shadow-xs">
                <span>🚪 {activeEntry.calledChamber || activeEntry.assignedChamber || 'Chamber'}</span>
                <span>· Step Away Notice</span>
              </div>
              <p className="text-xs text-amber-50 mt-1 font-medium">
                You weren't present when your token was called. Your appointment is safe — please alert the reception desk when you are back so they can recall your token immediately.
              </p>
            </div>
          )}

          {/* MAIN TOKEN PASS */}
          <div className="bg-white rounded-3xl border border-stone-200/80 shadow-md p-6 text-center relative overflow-hidden">
            {/* Top Accent Strip */}
            <div className={`absolute top-0 left-0 right-0 h-2 ${activeEntry.status === 'called'
                ? 'bg-emerald-500 animate-pulse'
                : activeEntry.status === 'on_hold'
                  ? 'bg-amber-400'
                  : activeEntry.status === 'in_consultation'
                    ? 'bg-blue-500'
                    : activeEntry.status === 'completed'
                      ? 'bg-emerald-600'
                      : 'bg-emerald-500'
              }`} />

            <div className="flex items-center justify-between text-xs text-stone-400 mb-2 font-semibold uppercase tracking-wider">
              <span>{clinic?.name || 'Clinic'}</span>
              <button
                type="button"
                onClick={() => setConfidentialMode(!confidentialMode)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold transition shadow-xs ${confidentialMode
                    ? 'bg-purple-100 text-purple-900 border border-purple-300'
                    : 'bg-stone-100 text-stone-600 hover:bg-stone-200 border border-stone-200'
                  }`}
                title="Mask full name for clinical confidentiality"
              >
                <span>{confidentialMode ? '🔒 Shield ON' : '🔓 Shield: OFF'}</span>
              </button>
            </div>

            {/* TOKEN NUMBER DISPLAY */}
            <div className="my-3 py-2">
              <span className="text-xs font-bold text-stone-500 uppercase tracking-widest block mb-1">
                Your Token Number
              </span>
              {activeEntry.departmentName && (
                <div className="mb-2">
                  <span
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border shadow-xs"
                    style={{
                      backgroundColor: activeEntry.departmentBg || '#ecfdf5',
                      color: activeEntry.departmentColor || '#059669',
                      borderColor: activeEntry.departmentBorder || '#a7f3d0'
                    }}
                  >
                    <span>{activeEntry.departmentIcon || '🩺'}</span>
                    <span>{activeEntry.departmentName}</span>
                  </span>
                </div>
              )}
              <span className="text-6xl font-black text-stone-900 tracking-tighter block font-mono">
                {formatTokenDisplay(activeEntry.tokenNumber || 1, activeEntry.departmentPrefix)}
              </span>
              {confidentialMode ? (
                <div className="mt-1">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-purple-50 text-purple-900 font-mono text-xs font-bold border border-purple-200 shadow-xs">
                    🔒 Masked ID: {getMaskedPatientId(activeEntry.patientName, activeEntry.tokenNumber, activeEntry.visitReason || activeEntry.visit_reason)}
                  </span>
                  <span className="text-[10px] text-purple-700/80 block mt-0.5 font-medium">
                    Privacy-First Shield: Identity masked on waiting screens
                  </span>
                </div>
              ) : (
                <span className="text-sm font-semibold text-stone-700 mt-1 block">
                  {activeEntry.patientName || 'Patient'}
                </span>
              )}

              {/* Assigned or Called Chamber Tag */}
              {(activeEntry.calledChamber || activeEntry.assignedChamber) && (
                <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-900 text-xs font-bold shadow-xs">
                  <span>🚪</span>
                  <span>{activeEntry.calledChamber || activeEntry.assignedChamber}</span>
                  {activeEntry.calledByDoctorName && (
                    <span className="text-blue-700 font-semibold">· {activeEntry.calledByDoctorName}</span>
                  )}
                </div>
              )}
            </div>

            {/* STATUS PILL */}
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-bold my-2 shadow-sm border border-stone-100">
              {activeEntry.status === 'called' && (
                <span className="bg-emerald-100 text-emerald-800 flex items-center gap-1.5 px-3 py-1 rounded-full">
                  <span className="w-2 h-2 rounded-full bg-emerald-600 animate-ping"></span>
                  Called · Proceed to {activeEntry.calledChamber || activeEntry.assignedChamber || 'Chamber'}
                </span>
              )}
              {activeEntry.status === 'on_hold' && (
                <span className="bg-amber-100 text-amber-900 border border-amber-300 flex items-center gap-1.5 px-3 py-1 rounded-full">
                  <span className="w-2 h-2 rounded-full bg-amber-600"></span>
                  ⏸ Turn On Hold · Please check in with Front Desk
                </span>
              )}
              {activeEntry.status === 'in_consultation' && (
                <span className="bg-blue-100 text-blue-800 flex items-center gap-1.5 px-3 py-1 rounded-full">
                  <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse"></span>
                  In Consultation with Doctor
                </span>
              )}
              {activeEntry.status === 'waiting' && (
                <span className="bg-amber-100 text-amber-800 flex items-center gap-1.5 px-3 py-1 rounded-full">
                  <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                  Waiting in Queue
                </span>
              )}
              {activeEntry.status === 'completed' && (
                <span className="bg-emerald-100 text-emerald-800 flex items-center gap-1.5 px-3 py-1 rounded-full">
                  <span className="w-2 h-2 rounded-full bg-emerald-600"></span>
                  Consultation Completed
                </span>
              )}
            </div>

            {/* PROXIMITY ALERT BANNER (WHEN 1 TO 3 TOKENS AWAY) */}
            {activeEntry.status === 'waiting' && queueMeta.peopleAhead <= 3 && queueMeta.peopleAhead >= 0 && (
              <div className="mt-3 p-3.5 bg-gradient-to-r from-amber-500 to-orange-500 text-white rounded-2xl text-left shadow-md">
                <div className="flex items-center gap-2 font-black text-xs tracking-wider uppercase">
                  <span className="text-base animate-bounce">🔔</span>
                  <span>PROXIMITY ALERT · YOUR TURN IS COMING UP!</span>
                </div>
                <p className="text-xs text-amber-50 mt-1 font-medium leading-relaxed">
                  {queueMeta.peopleAhead === 0
                    ? `Doctor is ready for you! Please step forward to ${activeEntry.assignedChamber || activeEntry.calledChamber || "the doctor's chamber"}.`
                    : `You are only ${queueMeta.peopleAhead} token${queueMeta.peopleAhead === 1 ? '' : 's'} away! Please head towards ${activeEntry.assignedChamber || activeEntry.calledChamber || "the doctor's chamber"}.`}
                </p>
              </div>
            )}

            {/* LIVE METRICS (Only if Waiting or Called) */}
            {activeEntry.status === 'waiting' && (
              <div className="grid grid-cols-2 gap-3 mt-4 pt-4 border-t border-stone-100 bg-stone-50/60 rounded-2xl p-3">
                <div className="text-center border-r border-stone-200/60">
                  <span className="text-[10px] uppercase font-bold text-stone-400 block tracking-wider">
                    Now Serving
                  </span>
                  <strong className="text-xl font-black text-stone-800 font-mono">
                    {queueMeta.nowServing ? formatTokenDisplay(queueMeta.nowServing, activeEntry.departmentPrefix) : 'Starting'}
                  </strong>
                </div>
                <div className="text-center">
                  <span className="text-[10px] uppercase font-bold text-stone-400 block tracking-wider">
                    Ahead of You
                  </span>
                  <strong className="text-xl font-black text-emerald-700">
                    {queueMeta.peopleAhead === 0 ? 'You\'re next!' : `${queueMeta.peopleAhead} patient${queueMeta.peopleAhead === 1 ? '' : 's'}`}
                  </strong>
                </div>
              </div>
            )}

            {/* ESTIMATED WAIT TIME BANNER */}
            {activeEntry.status === 'waiting' && (
              <div className="mt-3 text-xs text-stone-500 font-medium">
                {queueMeta.peopleAhead > 0
                  ? `Estimated wait time: ~${queueMeta.estimatedWait} mins${Number(clinic?.delayMinutes) > 0 ? ` (includes +${clinic.delayMinutes}m delay)` : ''}`
                  : 'Get ready, the doctor will call you shortly!'}
              </div>
            )}

            {/* INTERACTIVE VISUAL LIVE QUEUE JOURNEY STEPPER */}
            <QueueJourneyStepper
              status={activeEntry.status}
              tokenNumber={activeEntry.tokenNumber || 1}
              peopleAhead={queueMeta.peopleAhead}
              estimatedWait={queueMeta.estimatedWait}
              delayMinutes={Number(clinic?.delayMinutes) || 0}
              calledChamber={activeEntry.calledChamber || activeEntry.assignedChamber}
              doctorName={activeEntry.calledByDoctorName}
              clinicName={clinic?.name || 'Clinic'}
              departmentName={activeEntry.departmentName}
              departmentPrefix={activeEntry.departmentPrefix}
              departmentIcon={activeEntry.departmentIcon}
            />

            {/* ============================================================== */}
            {/* DUAL-QUEUE ROUTING & DIAGNOSTICS CARD */}
            {/* ============================================================== */}
            {(activeDiagOrder || activeEntry.hasDiagnostics) && (
              <div className="mt-4 p-4 bg-emerald-50 border-2 border-emerald-300 rounded-2xl text-left shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-700 text-white flex items-center justify-center font-bold text-lg flex-shrink-0 mt-0.5">
                    🔬
                  </div>
                  <div className="flex-1">
                    <span className="text-[10px] font-black uppercase tracking-wider text-emerald-800 bg-emerald-200/60 px-2 py-0.5 rounded-md inline-block mb-1">
                      CLINICAL TRANSFER · DIAGNOSTIC STREAM
                    </span>
                    <h4 className="font-extrabold text-stone-900 text-sm">
                      Proceed to {activeDiagOrder?.roomName || activeEntry.diagnosticRoom || 'Diagnostic Scan Suite'}
                    </h4>
                    <p className="text-xs font-semibold text-emerald-900 mt-1">
                      Test: <strong>{activeDiagOrder?.testName || activeEntry.diagnosticTest || 'Diagnostic Scan'}</strong>
                    </p>

                    {/* Mandatory Preparation Guidelines Box */}
                    <div className="mt-2.5 p-2.5 bg-amber-50 border border-amber-300/80 rounded-xl">
                      <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider block">
                        ⚠️ Mandatory Scan Preparation:
                      </span>
                      <p className="text-xs text-amber-900 font-medium mt-0.5">
                        {activeDiagOrder?.instructions || activeEntry.diagnosticInstructions || 'Please confirm preparation with front desk technician.'}
                      </p>
                    </div>

                    {/* Diagnostic Status Progression Badge */}
                    <div className="mt-3">
                      <span className={`text-xs font-bold px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 ${(activeDiagOrder?.status || activeEntry.diagnosticStatus) === 'completed'
                          ? 'bg-emerald-600 text-white'
                          : (activeDiagOrder?.status || activeEntry.diagnosticStatus) === 'in_scan'
                            ? 'bg-blue-600 text-white animate-pulse'
                            : 'bg-amber-100 text-amber-900'
                        }`}>
                        {(activeDiagOrder?.status || activeEntry.diagnosticStatus) === 'completed'
                          ? '✅ Scan Completed & Uploaded'
                          : (activeDiagOrder?.status || activeEntry.diagnosticStatus) === 'in_scan'
                            ? '▶️ In Scan Chamber'
                            : '⏳ Waiting for Scan Room'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* POST-CONSULTATION INSTRUCTION (MEDICINE SENT TO PHARMACY) */}
            {/* ============================================================== */}
            {activeEntry.status === 'completed' && !activeDiagOrder && !activeEntry.hasDiagnostics && (
              <div className="mt-4 p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-left">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold text-lg flex-shrink-0 mt-0.5">
                    💊
                  </div>
                  <div>
                    <h4 className="font-bold text-stone-900 text-sm">
                      Prescription Sent to Pharmacy Desk
                    </h4>
                    <p className="text-xs text-stone-600 mt-1 leading-relaxed">
                      Your doctor has sent your prescription directly to the clinic staff counter for medicine preparation.
                    </p>
                    <div className="mt-2 text-xs font-semibold text-emerald-800 bg-emerald-100/70 px-2.5 py-1 rounded-lg inline-block">
                      👉 Show Token <strong>{formatTokenDisplay(activeEntry.tokenNumber, activeEntry.departmentPrefix)}</strong> at the pharmacy desk to collect your medicines.
                    </div>
                  </div>
                </div>

                <button
                  onClick={handleCheckInAgain}
                  className="w-full mt-4 py-2.5 bg-stone-900 text-white font-semibold text-xs rounded-xl hover:bg-stone-800 transition"
                >
                  Done / Check in again
                </button>
              </div>
            )}
          </div>

          {/* WAITING ROOM FREEDOM: SHARE LIVE TOKEN ON WHATSAPP */}
          <div className="bg-white rounded-2xl border border-stone-200/80 p-3 text-center">
            <button
              type="button"
              onClick={shareTokenWhatsApp}
              className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl transition flex items-center justify-center gap-2 shadow-sm"
            >
              <span>📲</span>
              <span>Share Token via WhatsApp / Wait in Car</span>
            </button>
            <span className="text-[10px] text-stone-400 block mt-1.5 font-medium">
              Wait comfortably outside or in vehicle · Track live token updates in real-time
            </span>
          </div>

          {/* DEVICE UTILITIES: Screen Awake + Haptic Test + Leave Queue */}
          {activeEntry.status !== 'completed' && (
            <div className="bg-white rounded-2xl border border-stone-200/80 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleWakeLock}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium transition ${wakeLockActive ? 'bg-emerald-100 text-emerald-800' : 'bg-stone-100 text-stone-700'
                    }`}
                >
                  <span>{wakeLockActive ? '💡 Awake: ON' : '💤 Screen Awake'}</span>
                </button>

                {typeof navigator !== 'undefined' && 'vibrate' in navigator && (
                  <button
                    type="button"
                    onClick={() => triggerVibration('called')}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 transition"
                    title="Test how the gentle triple pocket buzz feels"
                  >
                    <span>📳 Test Buzz</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleLeaveQueue}
                className="text-stone-400 hover:text-red-600 font-medium px-2 py-1 ml-auto"
              >
                Cancel Token
              </button>
            </div>
          )}
          {/* Utility buttons */}
          <div className="flex items-center justify-center gap-4 pt-1">
            <button
              type="button"
              onClick={handleCheckInAgain}
              className="text-xs text-stone-400 hover:text-stone-700 font-medium underline"
            >
              Look up another token
            </button>
          </div>
        </div>
      ) : (
        /* ============================================================== */
        /* PATIENT ENTRY MODES: TRACK STAFF TOKEN OR NEW CHECK-IN */
        /* ============================================================== */
        <div className="bg-white rounded-3xl border border-stone-200/80 shadow-md p-6">
          {/* Top Mode Switcher Tabs */}
          <div className="grid grid-cols-3 gap-1 bg-stone-100 p-1 rounded-2xl mb-5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => { setAuthMode('appointment'); setErrorMessage(''); }}
              className={`py-2 px-1 rounded-xl transition flex flex-col items-center justify-center gap-0.5 ${authMode === 'appointment'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-stone-500 hover:text-stone-800'
                }`}
            >
              <span>📅 Booked</span>
              <span className="text-[9px] font-normal opacity-75">Self Check-In</span>
            </button>
            <button
              type="button"
              onClick={() => { setAuthMode('new'); setErrorMessage(''); }}
              className={`py-2 px-1 rounded-xl transition flex flex-col items-center justify-center gap-0.5 ${authMode === 'new'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-stone-500 hover:text-stone-800'
                }`}
            >
              <span>+ Walk-In</span>
              <span className="text-[9px] font-normal opacity-75">New Token</span>
            </button>
            <button
              type="button"
              onClick={() => { setAuthMode('lookup'); setErrorMessage(''); }}
              className={`py-2 px-1 rounded-xl transition flex flex-col items-center justify-center gap-0.5 ${authMode === 'lookup'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-stone-500 hover:text-stone-800'
                }`}
            >
              <span>🎫 Reception</span>
              <span className="text-[9px] font-normal opacity-75">Track Token</span>
            </button>
          </div>

          {/* TAB: SELF CHECK-IN FOR WEBSITE / ONLINE APPOINTMENTS */}
          {authMode === 'appointment' ? (
            <div>
              <span className="text-[10px] uppercase font-bold text-emerald-700 tracking-wider bg-emerald-50 px-2.5 py-1 rounded-md">
                Express Self Check-In
              </span>
              <h2 className="text-xl font-black text-stone-900 tracking-tight mt-2 mb-1">
                Booked Online?
              </h2>
              <p className="text-xs text-stone-500 mb-5 leading-relaxed">
                Skip reception lines. Enter your mobile number to confirm your arrival and unlock your live queue pass immediately.
              </p>

              {foundAppointment ? (
                <div className="space-y-4">
                  <div className="p-4 bg-emerald-50/80 border border-emerald-200 rounded-2xl text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider bg-emerald-200/80 text-emerald-900 px-2 py-0.5 rounded">
                        Appointment Found
                      </span>
                      <span className="text-xs font-bold text-emerald-800">
                        {foundAppointment.appointmentAt ? new Date(foundAppointment.appointmentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Today'}
                      </span>
                    </div>
                    <h3 className="font-extrabold text-stone-900 text-base">
                      {foundAppointment.patientName || 'Patient'}
                    </h3>
                    <p className="text-xs text-stone-600 mt-1">
                      {foundAppointment.doctorName ? `Doctor: ${foundAppointment.doctorName} · ` : ''}
                      Reason: <strong>{foundAppointment.visitReason || 'General Consultation'}</strong>
                    </p>
                    <div className="mt-3 pt-3 border-t border-emerald-200/60 flex items-center justify-between text-xs text-stone-500">
                      <span>Clinic: <strong>{clinic?.name || 'Clinic'}</strong></span>
                      <span className="font-mono text-emerald-700 font-bold bg-emerald-100/60 px-2 py-0.5 rounded">Ready to Admit</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleAppointmentCheckIn}
                    disabled={aptCheckInLoading}
                    className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition shadow-md shadow-emerald-600/25 flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {aptCheckInLoading ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                        Generating Live Pass...
                      </span>
                    ) : (
                      <span>✅ Confirm Arrival &amp; Get Live Token</span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setFoundAppointment(null)}
                    className="w-full text-center text-xs text-stone-400 hover:text-stone-600 font-medium py-1"
                  >
                    ← Search with another number
                  </button>
                </div>
              ) : (
                <form onSubmit={handleAppointmentSearch} className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-stone-700 uppercase tracking-wider block mb-1">
                      Registered Mobile Phone Number
                    </label>
                    <div className="relative">
                      <span className="absolute left-3.5 top-3 text-sm font-semibold text-stone-400">+91</span>
                      <input
                        type="tel"
                        required
                        maxLength={15}
                        placeholder="98765 43210"
                        value={aptPhone}
                        onChange={e => { setAptPhone(e.target.value); setAptNotFound(false); }}
                        className="w-full pl-12 pr-3.5 py-2.5 text-base rounded-xl border border-stone-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-stone-800 font-medium"
                      />
                    </div>
                    <small className="text-[11px] text-stone-400 block mt-1">
                      The phone number entered when booking on our website
                    </small>
                  </div>

                  {aptNotFound && (
                    <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-left">
                      <div className="flex items-start gap-2">
                        <span className="text-base mt-0.5">ℹ️</span>
                        <div>
                          <strong className="block text-xs font-bold text-amber-900">
                            No appointment found for today
                          </strong>
                          <p className="text-[11px] text-amber-800 mt-0.5 leading-relaxed">
                            We couldn't find a scheduled appointment for this number today. Would you like to get a walk-in token instead?
                          </p>
                          <button
                            type="button"
                            onClick={() => { setAuthMode('new'); setPatientPhone(aptPhone); }}
                            className="mt-2 text-xs font-bold text-emerald-800 bg-emerald-100 hover:bg-emerald-200 px-3 py-1.5 rounded-lg transition inline-flex items-center gap-1"
                          >
                            <span>👉 Get Walk-In Token Now</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={aptSearching}
                    className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition shadow-md shadow-emerald-600/25 flex items-center justify-center gap-2 disabled:opacity-50 mt-3"
                  >
                    {aptSearching ? 'Searching appointments...' : '🔍 Find My Appointment'}
                  </button>

                  <div className="p-3 bg-stone-50 rounded-xl border border-stone-100 flex items-center gap-2 mt-4">
                    <span className="text-sm">⚡</span>
                    <span className="text-[11px] text-stone-500 leading-tight">
                      <strong>Instant Check-In:</strong> Admitted appointments get prioritized queue entry with silent pocket buzz alerts.
                    </span>
                  </div>
                </form>
              )}
            </div>
          ) : authMode === 'lookup' ? (
            <div>
              <span className="text-[10px] uppercase font-bold text-emerald-700 tracking-wider bg-emerald-50 px-2.5 py-1 rounded-md">
                Reception Token Verification
              </span>
              <h2 className="text-xl font-black text-stone-900 tracking-tight mt-2 mb-1">
                Track Your Token
              </h2>
              <p className="text-xs text-stone-500 mb-5 leading-relaxed">
                Got a token from reception? Enter your token number and mobile number to verify and get live updates directly on your device.
              </p>

              <form onSubmit={handleLookup} className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-stone-700 uppercase tracking-wider block mb-1">
                    Token Number
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. 14 or A-014"
                    value={lookupTokenNum}
                    onChange={e => setLookupTokenNum(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-base rounded-xl border border-stone-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono font-bold text-stone-800"
                  />
                  <small className="text-[11px] text-stone-400 block mt-1">
                    The token number assigned to you by front desk staff
                  </small>
                </div>

                <div>
                  <label className="text-xs font-bold text-stone-700 uppercase tracking-wider block mb-1">
                    Registered Mobile Phone Number
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="e.g. 9876543210"
                    value={lookupPhone}
                    onChange={e => setLookupPhone(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-base rounded-xl border border-stone-200 focus:outline-none focus:ring-2 focus:ring-emerald-500 text-stone-800"
                  />
                  <small className="text-[11px] text-stone-400 block mt-1">
                    Phone number provided at reception (used to verify your identity)
                  </small>
                </div>

                <button
                  type="submit"
                  disabled={lookupLoading}
                  className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition shadow-md shadow-emerald-600/25 flex items-center justify-center gap-2 disabled:opacity-50 mt-3"
                >
                  {lookupLoading ? 'Verifying with clinic...' : '🔍 Verify & Access Live Status'}
                </button>

                <div className="p-3 bg-stone-50 rounded-xl border border-stone-100 flex items-center gap-2 mt-4">
                  <span className="text-sm">🔒</span>
                  <span className="text-[11px] text-stone-500 leading-tight">
                    <strong>Secure Lookup:</strong> Verifies your phone against clinic records to ensure only you can view this token.
                  </span>
                </div>
              </form>
            </div>
          ) : (
            /* TAB 2: SELF CHECK-IN (NEW TOKEN) */
            <div>
              <span className="text-[10px] uppercase font-bold text-emerald-700 tracking-wider bg-emerald-50 px-2.5 py-1 rounded-md">
                Walk-In Check-In
              </span>
              <h2 className="text-xl font-black text-stone-900 tracking-tight mt-2 mb-1">
                Join Live Queue
              </h2>
              <p className="text-xs text-stone-500 mb-5 leading-relaxed">
                Haven't been to reception? Enter your details to generate a digital queue token immediately.
              </p>

              <form onSubmit={handleCheckIn} className="space-y-4">
                <div>
                  <label className="text-xs font-bold text-stone-700 uppercase tracking-wider block mb-1">
                    Your Full Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Rahul Sharma"
                    value={patientName}
                    onChange={e => setPatientName(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-stone-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-stone-700 uppercase tracking-wider block mb-1">
                    Mobile Phone Number
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="e.g. 9876543210"
                    value={patientPhone}
                    onChange={e => setPatientPhone(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-stone-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-stone-700 uppercase tracking-wider block mb-1.5">
                    Reason for Visit
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {commonReasons.map(r => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setVisitReason(r)
                          setCustomReason('')
                          const auto = suggestDepartmentFromReason(r)
                          if (auto) setSelectedDepartmentId(auto.id)
                        }}
                        className={`text-[11px] font-medium px-2.5 py-1 rounded-lg border transition ${visitReason === r && !customReason
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-stone-50 text-stone-600 border-stone-200 hover:bg-stone-100'
                          }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    placeholder="Or type specific symptoms (e.g. fever, toothache, pregnancy check)..."
                    value={customReason}
                    onChange={e => {
                      const val = e.target.value
                      setCustomReason(val)
                      setVisitReason('')
                      const auto = suggestDepartmentFromReason(val)
                      if (auto) setSelectedDepartmentId(auto.id)
                    }}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-stone-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                {/* Department / Specialty Selector */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-xs font-bold text-stone-700 uppercase tracking-wider">
                      Department / Specialty
                    </label>
                    <span className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-100">
                      Auto-triaged from symptoms
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 max-h-48 overflow-y-auto p-1 bg-stone-50/70 rounded-xl border border-stone-200/80">
                    {DEFAULT_DEPARTMENTS.map(dept => {
                      const isSel = selectedDepartmentId === dept.id
                      return (
                        <button
                          key={dept.id}
                          type="button"
                          onClick={() => setSelectedDepartmentId(dept.id)}
                          className={`flex flex-col items-center text-center p-2 rounded-lg border text-xs transition ${
                            isSel
                              ? 'border-emerald-600 bg-emerald-50 text-emerald-950 font-bold shadow-xs ring-1 ring-emerald-500'
                              : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-100/80 font-medium'
                          }`}
                        >
                          <span className="text-base mb-0.5">{dept.icon}</span>
                          <span className="line-clamp-1 leading-tight text-[11px]">{dept.shortName}</span>
                          <span className="text-[9px] text-stone-400 font-mono mt-0.5">{dept.prefix}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Anti-Bot Honeypot field (hidden from real users, filled by bots) */}
                <div style={{ position: 'absolute', left: '-9999px', opacity: 0, height: 0, overflow: 'hidden' }} aria-hidden="true">
                  <input
                    type="text"
                    name="patient_extra_code"
                    tabIndex={-1}
                    autoComplete="off"
                    value={botTrap}
                    onChange={e => setBotTrap(e.target.value)}
                  />
                </div>

                {/* DPDP Act 2023 Compliant Consent & Notice Block */}
                <div className="bg-stone-50 border border-stone-200/90 rounded-2xl p-3.5 space-y-3 text-left">
                  {/* Header + Language Switcher */}
                  <div className="flex items-center justify-between border-b border-stone-200 pb-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-stone-800">
                      <span>🛡️</span>
                      <span>{consentLang === 'hi' ? 'डेटा गोपनीयता एवं सहमति' : 'Data Privacy & Consent'}</span>
                    </div>
                    <div className="inline-flex items-center bg-stone-200/70 p-0.5 rounded-lg text-[10px] font-bold">
                      <button
                        type="button"
                        onClick={() => setConsentLang('en')}
                        className={`px-2 py-0.5 rounded-md transition ${consentLang === 'en' ? 'bg-white text-emerald-800 shadow-xs' : 'text-stone-600'}`}
                      >
                        EN
                      </button>
                      <button
                        type="button"
                        onClick={() => setConsentLang('hi')}
                        className={`px-2 py-0.5 rounded-md transition ${consentLang === 'hi' ? 'bg-white text-emerald-800 shadow-xs' : 'text-stone-600'}`}
                      >
                        हिंदी
                      </button>
                    </div>
                  </div>

                  {/* Plain Language Summary */}
                  <p className="text-[11px] text-stone-600 leading-relaxed">
                    {consentLang === 'hi' ? (
                      <>
                        <strong>{clinic?.name || 'क्लिनिक'}</strong> (डेटा फिड्यूशरी) और <strong>CareQueue</strong> (डेटा प्रोसेसर) आपके नाम व मोबाइल नंबर का उपयोग केवल ओपीडी टोकन आवंटन एवं कतार ट्रैकिंग के लिए करेंगे। डेटा भारत में सुरक्षित रखा जाता है।
                      </>
                    ) : (
                      <>
                        <strong>{clinic?.name || 'The Clinic'}</strong> (Data Fiduciary) and <strong>CareQueue</strong> (Data Processor) process your name & mobile strictly for OPD token generation & queue alerts. Encrypted in India.
                      </>
                    )}
                  </p>

                  {/* Consent Checkbox 1: Mandatory Privacy Consent */}
                  <label className="flex items-start gap-2 text-[11px] text-stone-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={dpdpConsent}
                      onChange={e => setDpdpConsent(e.target.checked)}
                      className="mt-0.5 rounded border-stone-300 text-emerald-600 focus:ring-emerald-500"
                      required
                    />
                    <span>
                      {consentLang === 'hi'
                        ? 'मैं ओपीडी टोकन आवंटन एवं क्लिनिक परामर्श हेतु अपने डेटा प्रसंस्करण की सहमति देता/देती हूँ। (अनिवार्य)'
                        : 'I consent to the processing of my name & mobile number for OPD token generation & visit queue. (Required)'}
                    </span>
                  </label>

                  {/* Consent Checkbox 2: WhatsApp Opt-in */}
                  <label className="flex items-start gap-2 text-[11px] text-stone-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={whatsappConsent}
                      onChange={e => setWhatsappConsent(e.target.checked)}
                      className="mt-0.5 rounded border-stone-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span>
                      {consentLang === 'hi'
                        ? 'व्हाट्सएप पर रियल-टाइम टोकन कॉलिंग और कतार की स्थिति के संदेश प्राप्त करें।'
                        : 'Receive real-time token calling and waiting time updates on WhatsApp.'}
                    </span>
                  </label>

                  {/* Section 9: Minor / Child Protection Toggle */}
                  <div className="pt-1 border-t border-stone-200/60">
                    <label className="flex items-center gap-2 text-[11px] text-stone-600 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isMinor}
                        onChange={e => {
                          setIsMinor(e.target.checked)
                          if (!e.target.checked) setParentConsent(false)
                        }}
                        className="rounded border-stone-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>
                        {consentLang === 'hi' ? 'मरीज नाबालिग है (18 वर्ष से कम)' : 'Patient is under 18 years old (Minor)'}
                      </span>
                    </label>

                    {isMinor && (
                      <div className="mt-2 pl-5 animate-in fade-in duration-200">
                        <label className="flex items-start gap-2 text-[10px] text-purple-900 bg-purple-50 p-2 rounded-xl border border-purple-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={parentConsent}
                            onChange={e => setParentConsent(e.target.checked)}
                            className="mt-0.5 rounded border-purple-300 text-purple-600 focus:ring-purple-500"
                            required={isMinor}
                          />
                          <span>
                            {consentLang === 'hi'
                              ? 'मैं पुष्टि करता/करती हूँ कि मैं इस नाबालिग मरीज का माता-पिता या कानूनी अभिभावक हूँ और सत्यापन योग्य सहमति देता/देती हूँ।'
                              : 'I verify that I am the parent or legal guardian providing consent on behalf of this minor.'}
                          </span>
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Patient Rights & Grievance Officer Trigger */}
                  <div className="pt-1 text-center">
                    <button
                      type="button"
                      onClick={() => setShowPrivacyModal(true)}
                      className="text-[10px] text-emerald-700 hover:text-emerald-800 font-semibold underline"
                    >
                      {consentLang === 'hi' ? 'गोपनीयता अधिकार एवं शिकायत अधिकारी विवरण देखें' : 'View Patient Rights & Grievance Officer Details'}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition shadow-md shadow-emerald-600/25 flex items-center justify-center gap-2 disabled:opacity-50 mt-2"
                >
                  {isSubmitting ? 'Generating Token...' : '🎫 Get My Live Token'}
                </button>
              </form>
            </div>
          )}
        </div>
      )}
    </main>

    {/* Patient Footer */}
    <footer className="w-full max-w-md pt-6 pb-2 text-center text-[11px] text-stone-400">
      <div className="flex items-center justify-center gap-3 mb-1">
        <span>CareQueue · Real-time Patient Queue Management</span>
        <span>·</span>
        <button
          type="button"
          onClick={() => setShowPrivacyModal(true)}
          className="text-emerald-700 underline hover:text-emerald-800 font-medium"
        >
          Privacy Notice
        </button>
      </div>
      <p className="text-[10px] text-stone-400">
        Compliant with Digital Personal Data Protection (DPDP) Act 2023
      </p>
    </footer>

    {/* DPDP Statutory Rights & Grievance Officer Modal */}
    {showPrivacyModal && (
      <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
        <div className="bg-white rounded-3xl max-w-md w-full max-h-[88vh] overflow-y-auto p-6 shadow-2xl border border-stone-200 text-left">
          <div className="flex items-center justify-between pb-3 border-b border-stone-200">
            <div className="flex items-center gap-2">
              <span className="text-xl">🛡️</span>
              <h3 className="font-extrabold text-stone-900 text-base">
                {consentLang === 'hi' ? 'गोपनीयता सूचना एवं अधिकार' : 'DPDP Privacy Notice & Rights'}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowPrivacyModal(false)}
              className="w-8 h-8 rounded-full bg-stone-100 text-stone-600 flex items-center justify-center font-bold hover:bg-stone-200"
            >
              ×
            </button>
          </div>

          <div className="space-y-4 py-4 text-xs text-stone-600 leading-relaxed">
            <section>
              <h4 className="font-bold text-stone-900 mb-1">
                1. Roles & Responsibility
              </h4>
              <p>
                <strong>Data Fiduciary:</strong> {clinic?.name || 'Your Clinic'}. The clinic determines the purpose of managing OPD visits.<br />
                <strong>Data Processor:</strong> CareQueue Technologies processes token generation and real-time waiting stream on behalf of the clinic.
              </p>
            </section>

            <section>
              <h4 className="font-bold text-stone-900 mb-1">
                2. Data Collected & Purpose (Data Minimisation)
              </h4>
              <p>
                We collect strictly your <strong>Full Name</strong> and <strong>Mobile Phone Number</strong>. We do not store clinical diagnoses on public passes. This data is exclusively used to issue your OPD token, display live queue position, and alert you when your doctor is ready.
              </p>
            </section>

            <section>
              <h4 className="font-bold text-stone-900 mb-1">
                3. Your Statutory Rights (Rule 14)
              </h4>
              <ul className="list-disc pl-4 space-y-1 mt-1">
                <li><strong>Right to Access:</strong> View your active token status and data summary.</li>
                <li><strong>Right to Correction:</strong> Request clinic staff to update your contact number.</li>
                <li><strong>Right to Erasure / Consent Withdrawal:</strong> You may click "Cancel Token" anytime to end your session. Queue logs are automatically purged after 90 days.</li>
              </ul>
            </section>

            <section>
              <h4 className="font-bold text-stone-900 mb-1">
                4. Children's Data Protection (Section 9)
              </h4>
              <p>
                For patients under 18 years, verifiable consent of the parent or lawful guardian is obtained prior to token allocation. No tracking or behavioural profiling of minors is undertaken.
              </p>
            </section>

            <section className="bg-stone-50 p-3 rounded-2xl border border-stone-200">
              <h4 className="font-bold text-stone-900 mb-1 flex items-center gap-1.5">
                <span>📬</span> Grievance Redressal Officer
              </h4>
              <p className="text-[11px]">
                For any privacy concerns or to exercise your rights under DPDP Act 2023, contact:<br />
                <strong>Officer:</strong> Data Protection Officer, CareQueue<br />
                <strong>Email:</strong> <a href="mailto:privacy@carequeue.health" className="text-emerald-700 underline font-semibold">privacy@carequeue.health</a><br />
                <strong>Resolution Timeline:</strong> Within 7 working days.
              </p>
            </section>
          </div>

          <div className="pt-3 border-t border-stone-200 text-center">
            <button
              type="button"
              onClick={() => setShowPrivacyModal(false)}
              className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs transition"
            >
              Close & Return
            </button>
          </div>
        </div>
      </div>
    )}
  </div>
)
}
