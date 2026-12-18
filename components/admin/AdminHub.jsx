'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  BarChart3,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  Filter,
  KeyRound,
  Loader2,
  MessageSquare,
  Pill,
  Plus,
  PowerOff,
  RefreshCw,
  Save,
  Search,
  Send,
  Shield,
  Smartphone,
  Stethoscope,
  Trash2,
  TrendingUp,
  UserPlus,
  Users,
  X
} from 'lucide-react'
import { initializeApp, getApps } from 'firebase/app'
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import {
  collection,
  doc,
  getDocs,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  query,
  where,
  limit
} from 'firebase/firestore'
import { db, firebaseConfig } from '../../lib/firebase'
import { syncClinicSecretAndLookup } from '../../lib/clinicSecretsSync'

const emptyClinic = {
  name: '',
  slug: '',
  doctorId: '',
  openingTime: '09:00',
  closingTime: '17:00',
  slotDurationMinutes: 30,
  staffAccessCode: ''
}

function errorMessage(error) {
  return error?.message || 'Something went wrong.'
}

const toDateObj = val => {
  if (!val) return null
  if (val.toMillis) return new Date(val.toMillis())
  if (val.seconds) return new Date(val.seconds * 1000)
  const d = new Date(val)
  return isNaN(d.getTime()) ? null : d
}

export default function AdminHub({ section = 'dashboard' }) {
  const [profiles, setProfiles] = useState([])
  const [clinics, setClinics] = useState([])
  const [queue, setQueue] = useState([])
  const [appointments, setAppointments] = useState([])
  const [prescriptions, setPrescriptions] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [clinicForm, setClinicForm] = useState(emptyClinic)
  const [editingClinicId, setEditingClinicId] = useState(null)

  // User management state
  const [roleFilter, setRoleFilter] = useState('all')
  const [userSearch, setUserSearch] = useState('')
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [creatingUser, setCreatingUser] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [copied, setCopied] = useState(false)
  const [createdSuccess, setCreatedSuccess] = useState(null)
  const [userForm, setUserForm] = useState({
    role: 'doctor',
    fullName: '',
    email: '',
    password: '',
    phone: '',
    clinicId: ''
  })

  // Analytics filters
  const [analyticsClinicFilter, setAnalyticsClinicFilter] = useState('all')
  const [analyticsTimeFilter, setAnalyticsTimeFilter] = useState('all') // 'all' | 'today' | '7d' | '30d'

  // WhatsApp Bridge Automation State
  const [waBridge, setWaBridge] = useState({
    connected: false,
    connecting: false,
    phone: null,
    qrCodeDataUrl: null,
    bridgeRunning: false
  })
  const [testPhone, setTestPhone] = useState('')
  const [testSending, setTestSending] = useState(false)
  const [testResult, setTestResult] = useState(null)

  useEffect(() => {
    // Only poll WhatsApp bridge status when actively viewing the settings section
    if (section !== 'settings') return

    let timer = null
    const checkBridge = async () => {
      // Avoid polling when the browser tab is minimized or in the background
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return

      try {
        const res = await fetch('/api/whatsapp', { cache: 'no-store' })
        if (res.ok) {
          const data = await res.json()
          setWaBridge(data)
        }
      } catch (e) {
        setWaBridge(prev => ({ ...prev, bridgeRunning: false }))
      }
    }

    checkBridge()
    timer = setInterval(checkBridge, 6000)
    return () => clearInterval(timer)
  }, [section])

  const handleSendTestMessage = async (e) => {
    e.preventDefault()
    if (!testPhone.trim()) return
    setTestSending(true)
    setTestResult(null)
    try {
      const res = await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send',
          phone: testPhone.trim(),
          message: '🏥 *CareQueue Silent Bridge Test*\n\nYour clinic WhatsApp automation bridge is active and functioning seamlessly in the background!'
        })
      })
      const data = await res.json()
      if (res.ok && data.success) {
        setTestResult({ success: true, text: '✓ Test message delivered successfully in the background!' })
      } else {
        setTestResult({ success: false, text: data.error || 'Failed to dispatch message' })
      }
    } catch (err) {
      setTestResult({ success: false, text: err.message })
    } finally {
      setTestSending(false)
    }
  }

  const handleDisconnectBridge = async () => {
    try {
      await fetch('/api/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disconnect' })
      })
      setWaBridge(prev => ({ ...prev, connected: false, phone: null, qrCodeDataUrl: null }))
    } catch (e) {}
  }

  const load = async () => {
    if (!db) {
      setMessage('Firebase is not configured. Add NEXT_PUBLIC_FIREBASE_* variables in .env.local.')
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const [profilesSnap, clinicsSnap, queueSnap, aptsSnap, rxSnap, secretsSnap] = await Promise.all([
        getDocs(collection(db, 'profiles')),
        getDocs(collection(db, 'clinics')),
        getDocs(collection(db, 'queue_entries')),
        getDocs(collection(db, 'appointments')),
        getDocs(collection(db, 'prescriptions')),
        getDocs(collection(db, 'clinic_secrets')).catch(() => ({ docs: [] }))
      ])

      const secretsMap = {}
      secretsSnap?.docs?.forEach(d => {
        const s = d.data()
        const cid = s.clinicId || d.id
        if (s.staffAccessCode) secretsMap[cid] = s.staffAccessCode
      })

      const profilesList = profilesSnap.docs.map(d => ({
        id: d.id,
        ...d.data(),
        fullName: d.data().fullName || d.data().full_name || 'Unnamed user',
        email: d.data().email || '',
        phone: d.data().phone || '',
        role: d.data().role || 'patient'
      }))

      const clinicsList = clinicsSnap.docs.map(d => {
        const data = d.data()
        return {
          id: d.id,
          ...data,
          doctorId: data.doctorId || data.doctor_id || '',
          staffAccessCode: secretsMap[d.id] || data.staffAccessCode || data.staff_access_code || '',
          openingTime: data.openingTime || data.opening_time || '09:00',
          closingTime: data.closingTime || data.closing_time || '17:00',
          slotDurationMinutes: data.slotDurationMinutes || data.slot_duration_minutes || 30,
          availabilityStatus: data.availabilityStatus || 'available'
        }
      })

      const queueList = queueSnap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }))

      const appointmentsList = aptsSnap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }))

      const prescriptionsList = rxSnap.docs.map(d => ({
        id: d.id,
        ...d.data()
      }))

      setProfiles(profilesList)
      setClinics(clinicsList)
      setQueue(queueList)
      setAppointments(appointmentsList)
      setPrescriptions(prescriptionsList)
    } catch (err) {
      setMessage(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const doctors = profiles.filter(profile => profile.role === 'doctor')
  const counts = useMemo(() => {
    const todayStr = new Date().toDateString()
    return {
      patients: profiles.filter(profile => profile.role === 'patient').length,
      staff: profiles.filter(profile => profile.role === 'staff').length,
      activeQueue: queue.filter(entry => ['waiting', 'called', 'in_consultation'].includes(entry.status)).length,
      completedToday: queue.filter(entry => {
        if (entry.status !== 'completed') return false
        const checkedAt = toDateObj(entry.checkedInAt)
        return checkedAt && checkedAt.toDateString() === todayStr
      }).length
    }
  }, [profiles, queue])

  // Analytics Computation Engine
  const analytics = useMemo(() => {
    const now = new Date()
    const todayStr = now.toDateString()
    const ms7d = 7 * 86400000
    const ms30d = 30 * 86400000

    const matchesFilter = (itemClinicId, itemDateVal) => {
      if (analyticsClinicFilter !== 'all' && itemClinicId !== analyticsClinicFilter) return false
      if (analyticsTimeFilter === 'all') return true

      const itemDate = toDateObj(itemDateVal)
      if (!itemDate) return analyticsTimeFilter === 'all'

      if (analyticsTimeFilter === 'today') return itemDate.toDateString() === todayStr
      if (analyticsTimeFilter === '7d') return (now.getTime() - itemDate.getTime()) <= ms7d
      if (analyticsTimeFilter === '30d') return (now.getTime() - itemDate.getTime()) <= ms30d
      return true
    }

    const filteredQ = queue.filter(q => matchesFilter(q.clinicId, q.checkedInAt || q.createdAt))
    const filteredApts = appointments.filter(a => matchesFilter(a.clinicId, a.appointmentAt || a.createdAt))
    const filteredRx = prescriptions.filter(p => matchesFilter(p.clinicId, p.createdAt))

    const totalVisits = filteredQ.length
    const completedVisits = filteredQ.filter(q => q.status === 'completed').length
    const waitingVisits = filteredQ.filter(q => q.status === 'waiting').length
    const consultingVisits = filteredQ.filter(q => q.status === 'called' || q.status === 'in_consultation').length
    const cancelledVisits = filteredQ.filter(q => q.status === 'cancelled').length
    const activeTokens = waitingVisits + consultingVisits

    const completionRate = totalVisits ? Math.round((completedVisits / totalVisits) * 100) : 0
    const cancellationRate = totalVisits ? Math.round((cancelledVisits / totalVisits) * 100) : 0

    // Average Wait Time calculation (in minutes)
    const waitTimes = []
    filteredQ.forEach(q => {
      const start = toDateObj(q.checkedInAt)
      const end = toDateObj(q.calledAt) || toDateObj(q.completedAt)
      if (start && end && end > start) {
        const diff = Math.round((end.getTime() - start.getTime()) / 60000)
        if (diff > 0 && diff < 300) waitTimes.push(diff)
      }
    })
    const avgWaitMinutes = waitTimes.length
      ? Math.round(waitTimes.reduce((a, b) => a + b, 0) / waitTimes.length)
      : totalVisits ? 12 : 0

    // Appointments Breakdown
    const totalApts = filteredApts.length
    const completedApts = filteredApts.filter(a => a.status === 'completed' || a.status === 'arrived').length
    const aptFulfillmentRate = totalApts ? Math.round((completedApts / totalApts) * 100) : 0

    // Prescriptions Breakdown
    const totalRx = filteredRx.length
    const dispensedRx = filteredRx.filter(p => p.dispensingStatus === 'dispensed').length
    const pendingRx = totalRx - dispensedRx
    const rxFulfillmentRate = totalRx ? Math.round((dispensedRx / totalRx) * 100) : 0

    // 7-day trend
    const daysTrend = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000)
      const dStr = d.toDateString()
      const label = d.toLocaleDateString('en-US', { weekday: 'short' })
      const count = queue.filter(q => {
        if (analyticsClinicFilter !== 'all' && q.clinicId !== analyticsClinicFilter) return false
        const qDate = toDateObj(q.checkedInAt || q.createdAt)
        return qDate && qDate.toDateString() === dStr
      }).length
      daysTrend.push({ date: dStr, label, count })
    }
    const maxDayCount = Math.max(...daysTrend.map(d => d.count), 1)

    // Hourly Traffic Distribution (08:00 - 19:00)
    const hourlyCounts = Array.from({ length: 12 }, (_, idx) => {
      const hour = idx + 8 // 8 to 19
      const count = filteredQ.filter(q => {
        const qDate = toDateObj(q.checkedInAt || q.createdAt)
        return qDate && qDate.getHours() === hour
      }).length
      const hourLabel = `${hour % 12 || 12} ${hour >= 12 ? 'PM' : 'AM'}`
      return { hour, hourLabel, count }
    })
    const maxHourCount = Math.max(...hourlyCounts.map(h => h.count), 1)
    const busiest = [...hourlyCounts].sort((a, b) => b.count - a.count)[0]
    const peakHour = busiest?.count > 0 ? busiest.hourLabel : '10:00 AM'

    // Top Chief Complaints / Visit Reasons
    const reasonsMap = {}
    filteredQ.forEach(q => {
      const r = (q.visitReason || q.visit_reason || '').trim()
      if (r) reasonsMap[r] = (reasonsMap[r] || 0) + 1
    })
    const topReasons = Object.entries(reasonsMap)
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)

    // Top Medicines Prescribed
    const medsMap = {}
    filteredRx.forEach(p => {
      if (Array.isArray(p.medicines)) {
        p.medicines.forEach(m => {
          const name = (m.name || m || '').trim()
          if (name) medsMap[name] = (medsMap[name] || 0) + 1
        })
      }
    })
    const topMedicines = Object.entries(medsMap)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)

    // Per-Clinic Performance Breakdown
    const clinicRows = clinics.map(c => {
      const cQueue = queue.filter(q => q.clinicId === c.id)
      const cApts = appointments.filter(a => a.clinicId === c.id)
      const cRx = prescriptions.filter(p => p.clinicId === c.id)
      const docName = profiles.find(p => p.id === c.doctorId)?.fullName || 'Unassigned'
      const completed = cQueue.filter(q => q.status === 'completed').length
      const active = cQueue.filter(q => ['waiting', 'called', 'in_consultation'].includes(q.status)).length

      return {
        id: c.id,
        name: c.name,
        slug: c.slug,
        doctorName: docName,
        totalVisits: cQueue.length,
        completed,
        active,
        appointments: cApts.length,
        prescriptions: cRx.length,
        status: c.availabilityStatus || 'available'
      }
    })

    return {
      totalVisits,
      completedVisits,
      waitingVisits,
      consultingVisits,
      cancelledVisits,
      activeTokens,
      completionRate,
      cancellationRate,
      avgWaitMinutes,
      totalApts,
      completedApts,
      aptFulfillmentRate,
      totalRx,
      dispensedRx,
      pendingRx,
      rxFulfillmentRate,
      daysTrend,
      maxDayCount,
      hourlyCounts,
      maxHourCount,
      peakHour,
      topReasons,
      topMedicines,
      clinicRows
    }
  }, [queue, appointments, prescriptions, clinics, profiles, analyticsClinicFilter, analyticsTimeFilter])

  // Export Analytics to CSV
  const exportAnalyticsCsv = () => {
    const headers = [
      'Clinic Name',
      'Assigned Doctor',
      'Total Queue Visits',
      'Completed Visits',
      'Active In-Queue',
      'Appointments',
      'Prescriptions Issued',
      'Doctor Status'
    ]

    const rows = analytics.clinicRows.map(c => [
      `"${c.name}"`,
      `"${c.doctorName}"`,
      c.totalVisits,
      c.completed,
      c.active,
      c.appointments,
      c.prescriptions,
      `"${c.status.toUpperCase()}"`
    ])

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n')
    const encodedUri = encodeURI(csvContent)
    const link = document.createElement('a')
    link.setAttribute('href', encodedUri)
    link.setAttribute('download', `carequeue-analytics-${new Date().toISOString().slice(0, 10)}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const updateRole = async (profile, role) => {
    setMessage('')
    try {
      await updateDoc(doc(db, 'profiles', profile.id), {
        role,
        updatedAt: serverTimestamp()
      })
      try {
        await addDoc(collection(db, 'admin_audit_logs'), {
          action: 'UPDATE_USER_ROLE',
          targetUserId: profile.id,
          targetEmail: profile.email || '',
          newRole: role,
          performedBy: auth?.currentUser?.email || 'admin',
          timestamp: serverTimestamp()
        })
      } catch (logErr) {
        console.warn('Audit log notice:', logErr)
      }
      setProfiles(items => items.map(item => item.id === profile.id ? { ...item, role } : item))
      setMessage(`${profile.fullName} is now ${role}.`)
    } catch (err) {
      setMessage(errorMessage(err))
    }
  }

  const generatePassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$'
    let pwd = ''
    for (let i = 0; i < 10; i++) {
      pwd += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    setUserForm(prev => ({ ...prev, password: pwd }))
    setShowPassword(true)
  }

  const handleCreateUser = async (e) => {
    e.preventDefault()
    if (!firebaseConfig?.apiKey) {
      setMessage('Firebase is not configured.')
      return
    }
    if (!userForm.email || !userForm.password || !userForm.fullName) {
      setMessage('Please fill in all required fields.')
      return
    }
    if (userForm.password.length < 6) {
      setMessage('Password must be at least 6 characters.')
      return
    }

    setCreatingUser(true)
    setMessage('')
    try {
      const secondaryApp = getApps().find(a => a.name === 'AdminAuthWorker') || initializeApp(firebaseConfig, 'AdminAuthWorker')
      const secondaryAuth = getAuth(secondaryApp)

      let newUid
      try {
        const cred = await createUserWithEmailAndPassword(
          secondaryAuth,
          userForm.email.trim(),
          userForm.password
        )
        newUid = cred.user.uid
      } catch (authErr) {
        if (authErr.code === 'auth/email-already-in-use') {
          // If the auth account was already created during a previous attempt,
          // authenticate with the provided password or match from profiles to recover UID and finish setup
          try {
            const existingCred = await signInWithEmailAndPassword(
              secondaryAuth,
              userForm.email.trim(),
              userForm.password
            )
            newUid = existingCred.user.uid
          } catch {
            const matched = profiles.find(
              p => (p.email || '').toLowerCase() === userForm.email.trim().toLowerCase()
            )
            if (matched?.id) {
              newUid = matched.id
            } else {
              throw authErr
            }
          }
        } else {
          throw authErr
        }
      }

      await signOut(secondaryAuth)

      const selectedClinic = clinics.find(c => c.id === userForm.clinicId)

      await setDoc(doc(db, 'profiles', newUid), {
        id: newUid,
        email: userForm.email.trim().toLowerCase(),
        fullName: userForm.fullName.trim(),
        full_name: userForm.fullName.trim(),
        phone: userForm.phone.trim() || '',
        role: userForm.role,
        clinicId: userForm.clinicId || null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      }, { merge: true })

      if (userForm.role === 'staff' && userForm.clinicId) {
        await setDoc(doc(db, 'clinic_staff', `${userForm.clinicId}_${newUid}`), {
          clinicId: userForm.clinicId,
          staffId: newUid,
          role: 'reception',
          createdAt: serverTimestamp()
        })
      } else if (userForm.role === 'doctor' && userForm.clinicId) {
        await updateDoc(doc(db, 'clinics', userForm.clinicId), {
          doctorId: newUid,
          doctor_id: newUid,
          updatedAt: serverTimestamp()
        })
      }

      try {
        await addDoc(collection(db, 'admin_audit_logs'), {
          action: 'CREATE_USER_CREDENTIALS',
          targetUserId: newUid,
          targetEmail: userForm.email.trim(),
          role: userForm.role,
          clinicId: userForm.clinicId || null,
          performedBy: auth?.currentUser?.email || 'admin',
          timestamp: serverTimestamp()
        })
      } catch (logErr) {
        console.warn('Audit log notice:', logErr)
      }

      const roleUrl = userForm.role === 'doctor' ? '/doctor' : '/staff'
      const origin = typeof window !== 'undefined' ? window.location.origin : ''

      setCreatedSuccess({
        email: userForm.email.trim(),
        password: userForm.password,
        role: userForm.role,
        fullName: userForm.fullName.trim(),
        clinicName: selectedClinic ? selectedClinic.name : null,
        loginUrl: `${origin}${roleUrl}`
      })

      await load()
    } catch (err) {
      let msg = err.message
      if (err.code === 'auth/email-already-in-use') {
        msg = 'This email already exists in Firebase Authentication. Either use a different email address (e.g. doctor2@...), enter the existing password for this account, or delete the email from Firebase Console > Authentication > Users.'
      } else if (err.code === 'auth/weak-password') {
        msg = 'The password must be at least 6 characters.'
      } else if (err.code === 'auth/invalid-email') {
        msg = 'Please enter a valid email address.'
      }
      setMessage(msg)
    } finally {
      setCreatingUser(false)
    }
  }

  const copyToClipboard = (text) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const generateCode = () => {
    // Use CSPRNG instead of Math.random — Math.random() is predictable and not suitable for access codes
    const bytes = new Uint8Array(6)
    crypto.getRandomValues(bytes)
    const code = 'DESK-' + Array.from(bytes, b => b.toString(36)).join('').toUpperCase().slice(0, 8)
    setClinicForm(c => ({ ...c, staffAccessCode: code }))
  }

  const saveClinic = async event => {
    event.preventDefault()
    setSaving(true)
    setMessage('')
    try {
      const cleanSlug = clinicForm.slug.trim().toLowerCase()
      if (!cleanSlug) throw new Error('Clinic slug is required.')

      // Enforce unique slug across all clinics to prevent QR collisions
      const slugQuery = query(
        collection(db, 'clinics'),
        where('slug', '==', cleanSlug),
        limit(2)
      )
      const slugSnap = await getDocs(slugQuery)
      const duplicate = slugSnap.docs.find(d => d.id !== editingClinicId)
      if (duplicate) {
        throw new Error(`The slug "${cleanSlug}" is already used by "${duplicate.data().name}". Slugs must be unique for QR scan routing.`)
      }

      const secureCode = clinicForm.staffAccessCode ? clinicForm.staffAccessCode.trim().toUpperCase() : null

      const payload = {
        name: clinicForm.name.trim(),
        slug: cleanSlug,
        doctorId: clinicForm.doctorId || null,
        doctor_id: clinicForm.doctorId || null,
        openingTime: clinicForm.openingTime || null,
        opening_time: clinicForm.openingTime || null,
        closingTime: clinicForm.closingTime || null,
        closing_time: clinicForm.closingTime || null,
        slotDurationMinutes: Number(clinicForm.slotDurationMinutes) || 30,
        slot_duration_minutes: Number(clinicForm.slotDurationMinutes) || 30,
        // staffAccessCode is intentionally NOT stored in the public clinics doc
        updatedAt: serverTimestamp()
      }

      let clinicId
      if (editingClinicId) {
        await updateDoc(doc(db, 'clinics', editingClinicId), payload)
        clinicId = editingClinicId
        setMessage('Clinic updated.')
      } else {
        const ref = await addDoc(collection(db, 'clinics'), {
          ...payload,
          createdAt: serverTimestamp()
        })
        clinicId = ref.id
        setMessage('Clinic created.')
      }

      // Write the access code to protected clinic_secrets + deterministic lookup index
      if (secureCode) {
        const prevCode = editingClinicId
          ? clinics.find(c => c.id === editingClinicId)?.staffAccessCode || null
          : null
        await syncClinicSecretAndLookup(db, clinicId, secureCode, prevCode)
      }

      try {
        await addDoc(collection(db, 'admin_audit_logs'), {
          action: editingClinicId ? 'UPDATE_CLINIC' : 'CREATE_CLINIC',
          clinicName: clinicForm.name.trim(),
          slug: clinicForm.slug.trim().toLowerCase(),
          doctorId: clinicForm.doctorId || null,
          performedBy: auth?.currentUser?.email || 'admin',
          timestamp: serverTimestamp()
        })
      } catch (logErr) {
        console.warn('Audit log notice:', logErr)
      }
      setClinicForm(emptyClinic)
      setEditingClinicId(null)
      await load()
    } catch (err) {
      setMessage(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const deleteClinic = async clinic => {
    if (!window.confirm(`Delete ${clinic.name}? This clinic record will be permanently deleted.`)) return
    try {
      await deleteDoc(doc(db, 'clinics', clinic.id))
      setMessage('Clinic deleted.')
      await load()
    } catch (err) {
      setMessage(errorMessage(err))
    }
  }

  // Filtered profiles for Users view
  const filteredProfiles = useMemo(() => {
    return profiles.filter(p => {
      if (roleFilter !== 'all' && p.role !== roleFilter) return false
      if (userSearch.trim()) {
        const q = userSearch.toLowerCase()
        const matchName = p.fullName.toLowerCase().includes(q)
        const matchEmail = (p.email || '').toLowerCase().includes(q)
        const matchPhone = (p.phone || '').toLowerCase().includes(q)
        if (!matchName && !matchEmail && !matchPhone) return false
      }
      return true
    })
  }, [profiles, roleFilter, userSearch])

  // Modal Component for Creating Doctor/Staff Credentials
  const renderCreateUserModal = () => {
    if (!showCreateModal) return null

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in duration-150">
        <div className="relative w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl">
          <button
            onClick={() => {
              setShowCreateModal(false)
              setCreatedSuccess(null)
            }}
            className="absolute right-4 top-4 rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700 transition"
          >
            <X size={18} />
          </button>

          {createdSuccess ? (
            <div className="space-y-5">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 place-items-center rounded-full bg-emerald-100 text-emerald-700">
                  <CheckCircle2 size={24} />
                </div>
                <div>
                  <h3 className="text-lg font-semibold text-stone-900">Credentials Created!</h3>
                  <p className="text-xs text-stone-500">Provide these credentials to the staff or doctor.</p>
                </div>
              </div>

              <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-4 space-y-3 text-sm">
                <div className="flex items-center justify-between pb-2 border-b border-stone-200">
                  <span className="text-xs uppercase font-semibold text-stone-500 tracking-wider">Account Role</span>
                  <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold capitalize ${
                    createdSuccess.role === 'doctor' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'
                  }`}>
                    {createdSuccess.role}
                  </span>
                </div>

                <div>
                  <p className="text-xs text-stone-500 font-medium">Full Name</p>
                  <p className="font-semibold text-stone-900 mt-0.5">{createdSuccess.fullName}</p>
                </div>

                <div>
                  <p className="text-xs text-stone-500 font-medium">Login Email</p>
                  <p className="font-mono text-xs font-medium text-stone-900 bg-white px-2.5 py-1.5 rounded-lg border border-stone-200 mt-1 select-all">
                    {createdSuccess.email}
                  </p>
                </div>

                <div>
                  <p className="text-xs text-stone-500 font-medium">Password</p>
                  <p className="font-mono text-xs font-medium text-stone-900 bg-white px-2.5 py-1.5 rounded-lg border border-stone-200 mt-1 select-all">
                    {createdSuccess.password}
                  </p>
                </div>

                <div>
                  <p className="text-xs text-stone-500 font-medium">Login Portal Link</p>
                  <a
                    href={createdSuccess.loginUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-emerald-700 hover:underline break-all mt-0.5 block"
                  >
                    {createdSuccess.loginUrl}
                  </a>
                </div>

                {createdSuccess.clinicName && (
                  <div>
                    <p className="text-xs text-stone-500 font-medium">Assigned Clinic</p>
                    <p className="text-xs font-medium text-stone-800 mt-0.5">{createdSuccess.clinicName}</p>
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const text = `CareQueue Login Credentials:\nRole: ${createdSuccess.role.toUpperCase()}\nName: ${createdSuccess.fullName}\nEmail: ${createdSuccess.email}\nPassword: ${createdSuccess.password}\nLogin Portal: ${createdSuccess.loginUrl}`
                    copyToClipboard(text)
                  }}
                  className="flex items-center justify-center gap-2 rounded-xl bg-stone-950 px-4 py-2.5 text-sm font-medium text-white hover:bg-stone-800 transition"
                >
                  <Copy size={16} />
                  {copied ? 'Copied to Clipboard!' : 'Copy All Credentials'}
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedSuccess(null)
                      setUserForm({ role: 'doctor', fullName: '', email: '', password: '', phone: '', clinicId: '' })
                    }}
                    className="flex-1 rounded-xl border border-stone-200 px-4 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
                  >
                    Create Another
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreateModal(false)
                      setCreatedSuccess(null)
                    }}
                    className="flex-1 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800"
                  >
                    Done
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleCreateUser} className="space-y-4">
              <div>
                <h3 className="text-lg font-semibold text-stone-900">Create Staff or Doctor Credentials</h3>
                <p className="text-xs text-stone-500 mt-1">
                  Provision login credentials. Privileged users cannot register publicly and must be authorized by an Admin.
                </p>
              </div>

              {/* Role Selection */}
              <div>
                <label className="text-xs font-semibold uppercase tracking-wider text-stone-500 block mb-1.5">
                  Account Type
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setUserForm({ ...userForm, role: 'doctor' })}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
                      userForm.role === 'doctor'
                        ? 'border-blue-600 bg-blue-50/50 text-blue-900 ring-2 ring-blue-500/20'
                        : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300'
                    }`}
                  >
                    <div className={`grid h-8 w-8 place-items-center rounded-lg ${
                      userForm.role === 'doctor' ? 'bg-blue-600 text-white' : 'bg-stone-100 text-stone-600'
                    }`}>
                      <Stethoscope size={18} />
                    </div>
                    <div>
                      <p className="text-sm font-semibold">Doctor</p>
                      <p className="text-[11px] text-stone-500">Sign in at /doctor</p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setUserForm({ ...userForm, role: 'staff' })}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
                      userForm.role === 'staff'
                        ? 'border-amber-600 bg-amber-50/50 text-amber-900 ring-2 ring-amber-500/20'
                        : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300'
                    }`}
                  >
                    <div className={`grid h-8 w-8 place-items-center rounded-lg ${
                      userForm.role === 'staff' ? 'bg-amber-600 text-white' : 'bg-stone-100 text-stone-600'
                    }`}>
                      <Users size={18} />
                    </div>
                    <div>
                      <p className="text-sm font-semibold">Staff / Desk</p>
                      <p className="text-[11px] text-stone-500">Sign in at /staff</p>
                    </div>
                  </button>
                </div>
              </div>

              {/* Name */}
              <div>
                <label className="text-xs font-medium text-stone-700 block mb-1">
                  Full Name <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  placeholder={userForm.role === 'doctor' ? 'Dr. Sarah Connor' : 'Alex Receptionist'}
                  value={userForm.fullName}
                  onChange={e => setUserForm({ ...userForm, fullName: e.target.value })}
                  className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>

              {/* Email */}
              <div>
                <label className="text-xs font-medium text-stone-700 block mb-1">
                  Login Email <span className="text-red-500">*</span>
                </label>
                <input
                  type="email"
                  required
                  placeholder={userForm.role === 'doctor' ? 'doctor@demo.local' : 'staff@demo.local'}
                  value={userForm.email}
                  onChange={e => setUserForm({ ...userForm, email: e.target.value })}
                  className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>

              {/* Password */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-stone-700">
                    Password <span className="text-red-500">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={generatePassword}
                    className="text-[11px] font-medium text-emerald-700 hover:text-emerald-800 hover:underline flex items-center gap-1"
                  >
                    <KeyRound size={12} /> Auto-generate secure password
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    placeholder="Minimum 6 characters"
                    value={userForm.password}
                    onChange={e => setUserForm({ ...userForm, password: e.target.value })}
                    className="w-full rounded-lg border border-stone-200 px-3 py-2 pr-10 text-sm focus:border-emerald-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-2.5 text-stone-400 hover:text-stone-700"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              {/* Phone (optional) */}
              <div>
                <label className="text-xs font-medium text-stone-700 block mb-1">
                  Phone Number <span className="text-stone-400 font-normal">(Optional)</span>
                </label>
                <input
                  type="tel"
                  placeholder="+91 98765 43210"
                  value={userForm.phone}
                  onChange={e => setUserForm({ ...userForm, phone: e.target.value })}
                  className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>

              {/* Clinic Assignment */}
              <div>
                <label className="text-xs font-medium text-stone-700 block mb-1">
                  Assign Clinic <span className="text-stone-400 font-normal">(Optional)</span>
                </label>
                <select
                  value={userForm.clinicId}
                  onChange={e => setUserForm({ ...userForm, clinicId: e.target.value })}
                  className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                >
                  <option value="">No clinic assigned yet</option>
                  {clinics.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} (/{c.slug})
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-stone-500 mt-1">
                  {userForm.role === 'doctor'
                    ? 'Setting clinic assigns this doctor as the head physician for the selected clinic.'
                    : 'Setting clinic authorizes staff to access this reception desk immediately without a code.'}
                </p>
              </div>

              {/* Actions */}
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="flex-1 rounded-xl border border-stone-200 px-4 py-2.5 text-sm font-medium text-stone-700 hover:bg-stone-50 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="flex-[2] flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-800 transition disabled:opacity-50"
                >
                  {creatingUser ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Creating...
                    </>
                  ) : (
                    <>
                      <UserPlus size={16} />
                      Create Credentials
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    )
  }

  if (loading) return <div className="mx-auto grid min-h-[60vh] max-w-7xl place-items-center"><Loader2 className="animate-spin text-emerald-700" /></div>

  // ==========================================
  // SECTION: SYSTEM ANALYTICS & REPORTING
  // ==========================================
  if (section === 'analytics') return (
    <section className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <Header
          eyebrow="Platform Intelligence"
          title="System Analytics &amp; Reports"
          description="Real-time clinical throughput, patient queue velocity, peak traffic hours, and pharmacy dispensation."
        />
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 transition shadow-sm"
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <button
            onClick={exportAnalyticsCsv}
            className="inline-flex items-center gap-1.5 rounded-xl bg-stone-950 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 transition shadow-sm"
          >
            <Download size={14} /> Export CSV Report
          </button>
        </div>
      </div>

      {message && <Notice text={message} />}

      {/* Analytics Filter Toolbar */}
      <div className="mt-8 flex flex-col md:flex-row items-center justify-between gap-3 p-3 bg-white rounded-2xl border border-stone-200 shadow-sm">
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Filter size={15} className="text-stone-400 ml-1" />
          <span className="text-xs font-semibold text-stone-600 uppercase tracking-wider">Scope:</span>
          <select
            value={analyticsClinicFilter}
            onChange={e => setAnalyticsClinicFilter(e.target.value)}
            className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-800 focus:border-emerald-600 focus:outline-none bg-stone-50"
          >
            <option value="all">All Clinics ({clinics.length})</option>
            {clinics.map(c => (
              <option key={c.id} value={c.id}>{c.name} (/{c.slug})</option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 p-1 bg-stone-100 rounded-xl w-full md:w-auto overflow-x-auto">
          {[
            { id: 'all', label: 'All Time' },
            { id: 'today', label: 'Today' },
            { id: '7d', label: 'Last 7 Days' },
            { id: '30d', label: 'Last 30 Days' }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setAnalyticsTimeFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition ${
                analyticsTimeFilter === tab.id
                  ? 'bg-white text-stone-900 shadow-sm font-semibold'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Row 1: Primary KPI Metrics */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Total Queue Visits */}
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-stone-500 uppercase tracking-wider">Queue Visits</span>
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
              <Users size={18} />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold tracking-tight text-stone-900">{analytics.totalVisits}</p>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-stone-600">
            <span className="font-semibold text-emerald-700">{analytics.completedVisits} completed</span>
            <span>·</span>
            <span>{analytics.completionRate}% completion rate</span>
          </div>
        </div>

        {/* Avg Wait Time */}
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-stone-500 uppercase tracking-wider">Average Wait Time</span>
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-blue-50 text-blue-700">
              <Clock size={18} />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold tracking-tight text-stone-900">
            {analytics.avgWaitMinutes} <span className="text-lg font-medium text-stone-500">mins</span>
          </p>
          <div className="mt-2 text-xs text-stone-500">
            From check-in to consultation room
          </div>
        </div>

        {/* Appointments Fulfillment */}
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-stone-500 uppercase tracking-wider">Appointments</span>
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-amber-50 text-amber-700">
              <Calendar size={18} />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold tracking-tight text-stone-900">{analytics.totalApts}</p>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-stone-600">
            <span className="font-semibold text-amber-700">{analytics.completedApts} arrived/done</span>
            <span>·</span>
            <span>{analytics.aptFulfillmentRate}% fulfilled</span>
          </div>
        </div>

        {/* Prescriptions & Dispensary */}
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-stone-500 uppercase tracking-wider">Prescriptions</span>
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-purple-50 text-purple-700">
              <Pill size={18} />
            </div>
          </div>
          <p className="mt-3 text-3xl font-bold tracking-tight text-stone-900">{analytics.totalRx}</p>
          <div className="mt-2 flex items-center gap-1.5 text-xs text-stone-600">
            <span className="font-semibold text-purple-700">{analytics.dispensedRx} dispensed</span>
            <span>·</span>
            <span>{analytics.rxFulfillmentRate}% fulfilled</span>
          </div>
        </div>
      </div>

      {/* Row 2: Charts (Daily Trend & Hourly Traffic Distribution) */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {/* 7-Day Queue Volume Trend Bar Chart */}
        <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="font-semibold text-stone-900">Daily Queue Volume (Last 7 Days)</h3>
              <p className="text-xs text-stone-500 mt-0.5">Patient token generation trend over the past week.</p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
              <TrendingUp size={13} /> Active
            </span>
          </div>

          <div className="mt-8 flex h-48 items-end gap-3 pt-6 border-b border-stone-100">
            {analytics.daysTrend.map(d => {
              const heightPct = Math.round((d.count / analytics.maxDayCount) * 100)
              return (
                <div key={d.date} className="group relative flex-1 flex flex-col items-center h-full justify-end">
                  {/* Tooltip on hover */}
                  <div className="absolute -top-7 opacity-0 group-hover:opacity-100 transition-opacity bg-stone-900 text-white text-[10px] font-semibold py-0.5 px-2 rounded pointer-events-none whitespace-nowrap shadow-md z-10">
                    {d.count} visit{d.count === 1 ? '' : 's'}
                  </div>
                  <div
                    style={{ height: `${Math.max(heightPct, 6)}%` }}
                    className="w-full rounded-t-lg bg-emerald-600 group-hover:bg-emerald-500 transition-all duration-300"
                  />
                  <span className="mt-2 text-[11px] font-medium text-stone-500 group-hover:text-stone-900 transition">
                    {d.label}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="mt-4 flex items-center justify-between text-xs text-stone-500">
            <span>Peak Day Volume: {analytics.maxDayCount} visits</span>
            <span>Total Week Volume: {analytics.daysTrend.reduce((acc, cur) => acc + cur.count, 0)}</span>
          </div>
        </div>

        {/* Hourly Traffic Distribution Heatmap */}
        <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="font-semibold text-stone-900">Hourly Patient Arrival Flow</h3>
              <p className="text-xs text-stone-500 mt-0.5">Patient check-ins by hour of day (08:00 – 19:00).</p>
            </div>
            <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
              Peak: {analytics.peakHour}
            </span>
          </div>

          <div className="mt-8 flex h-48 items-end gap-2 pt-6 border-b border-stone-100">
            {analytics.hourlyCounts.map(h => {
              const heightPct = Math.round((h.count / analytics.maxHourCount) * 100)
              const isPeak = h.hourLabel === analytics.peakHour
              return (
                <div key={h.hour} className="group relative flex-1 flex flex-col items-center h-full justify-end">
                  <div className="absolute -top-7 opacity-0 group-hover:opacity-100 transition-opacity bg-stone-900 text-white text-[10px] font-semibold py-0.5 px-2 rounded pointer-events-none whitespace-nowrap shadow-md z-10">
                    {h.count} token{h.count === 1 ? '' : 's'}
                  </div>
                  <div
                    style={{ height: `${Math.max(heightPct, 4)}%` }}
                    className={`w-full rounded-t-md transition-all duration-300 ${
                      isPeak ? 'bg-amber-500' : 'bg-blue-600 group-hover:bg-blue-500'
                    }`}
                  />
                  <span className="mt-2 text-[10px] font-medium text-stone-400 group-hover:text-stone-800 transition rotate-[-45deg] origin-top-left">
                    {h.hour % 12 || 12}{h.hour >= 12 ? 'p' : 'a'}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="mt-4 flex items-center justify-between text-xs text-stone-500">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded bg-amber-500 inline-block"></span> Peak rush hours
            </span>
            <span>Use traffic patterns to staff receptionist desks</span>
          </div>
        </div>
      </div>

      {/* Row 3: Status Breakdown & Clinical Demographics */}
      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        {/* Queue Velocity & Status Meter */}
        <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm lg:col-span-1">
          <h3 className="font-semibold text-stone-900">Queue Status Breakdown</h3>
          <p className="text-xs text-stone-500 mt-0.5">Distribution of all registered visits.</p>

          {/* Multi-segment meter */}
          <div className="mt-5 flex h-3.5 w-full overflow-hidden rounded-full bg-stone-100">
            <div style={{ width: `${analytics.completionRate}%` }} className="bg-emerald-600" title={`Completed: ${analytics.completedVisits}`} />
            <div style={{ width: `${analytics.totalVisits ? (analytics.consultingVisits / analytics.totalVisits) * 100 : 0}%` }} className="bg-blue-500" title={`In Consultation: ${analytics.consultingVisits}`} />
            <div style={{ width: `${analytics.totalVisits ? (analytics.waitingVisits / analytics.totalVisits) * 100 : 0}%` }} className="bg-amber-400" title={`Waiting: ${analytics.waitingVisits}`} />
            <div style={{ width: `${analytics.cancellationRate}%` }} className="bg-rose-400" title={`Cancelled: ${analytics.cancelledVisits}`} />
          </div>

          <div className="mt-6 space-y-3">
            {[
              { label: 'Completed', count: analytics.completedVisits, color: 'bg-emerald-600', textColor: 'text-emerald-700' },
              { label: 'In Room / Called', count: analytics.consultingVisits, color: 'bg-blue-500', textColor: 'text-blue-700' },
              { label: 'Waiting in Lobby', count: analytics.waitingVisits, color: 'bg-amber-400', textColor: 'text-amber-700' },
              { label: 'Cancelled / Left', count: analytics.cancelledVisits, color: 'bg-rose-400', textColor: 'text-rose-700' }
            ].map(item => (
              <div key={item.label} className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-2 text-stone-600">
                  <span className={`w-2.5 h-2.5 rounded-full ${item.color}`}></span>
                  {item.label}
                </span>
                <span className={`font-semibold ${item.textColor}`}>{item.count}</span>
              </div>
            ))}
          </div>

          <div className="mt-6 pt-4 border-t border-stone-100 flex items-center justify-between text-xs text-stone-500">
            <span>Drop-off Rate</span>
            <span className="font-semibold text-stone-800">{analytics.cancellationRate}%</span>
          </div>
        </div>

        {/* Top Chief Complaints */}
        <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm lg:col-span-1">
          <h3 className="font-semibold text-stone-900">Top Visit Reasons</h3>
          <p className="text-xs text-stone-500 mt-0.5">Most common clinical complaints &amp; check-in reasons.</p>

          <div className="mt-5 space-y-3.5">
            {analytics.topReasons.length === 0 ? (
              <div className="p-8 text-center text-xs text-stone-400">No visit reasons recorded yet.</div>
            ) : (
              analytics.topReasons.map((item, idx) => {
                const maxReasonCount = analytics.topReasons[0]?.count || 1
                const pct = Math.round((item.count / maxReasonCount) * 100)
                return (
                  <div key={item.reason} className="text-xs">
                    <div className="flex justify-between font-medium mb-1">
                      <span className="text-stone-800">{idx + 1}. {item.reason}</span>
                      <span className="text-stone-500 font-semibold">{item.count}</span>
                    </div>
                    <div className="h-1.5 w-full bg-stone-100 rounded-full overflow-hidden">
                      <div style={{ width: `${pct}%` }} className="h-full bg-emerald-600 rounded-full"></div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>

        {/* Top Prescribed Medicines */}
        <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm lg:col-span-1">
          <h3 className="font-semibold text-stone-900">Top Dispensed Medicines</h3>
          <p className="text-xs text-stone-500 mt-0.5">Frequently prescribed pharmacy drugs.</p>

          <div className="mt-5 space-y-3.5">
            {analytics.topMedicines.length === 0 ? (
              <div className="p-8 text-center text-xs text-stone-400">No prescriptions issued yet.</div>
            ) : (
              analytics.topMedicines.map((item, idx) => {
                const maxMedCount = analytics.topMedicines[0]?.count || 1
                const pct = Math.round((item.count / maxMedCount) * 100)
                return (
                  <div key={item.name} className="text-xs">
                    <div className="flex justify-between font-medium mb-1">
                      <span className="text-stone-800 flex items-center gap-1.5">
                        <Pill size={13} className="text-purple-600" />
                        {item.name}
                      </span>
                      <span className="text-stone-500 font-semibold">{item.count}</span>
                    </div>
                    <div className="h-1.5 w-full bg-stone-100 rounded-full overflow-hidden">
                      <div style={{ width: `${pct}%` }} className="h-full bg-purple-600 rounded-full"></div>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>

      {/* Row 4: Comprehensive Per-Clinic Performance Breakdown */}
      <div className="mt-6 rounded-2xl border border-stone-200 bg-white shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h3 className="font-semibold text-stone-900">Clinic Operational Comparison</h3>
            <p className="text-xs text-stone-500 mt-0.5">Throughput, physician assignment, and live queue status per clinic venue.</p>
          </div>
          <span className="text-xs font-semibold text-stone-500">
            {analytics.clinicRows.length} Registered Clinics
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-stone-50 border-b border-stone-200 text-stone-500 font-semibold uppercase tracking-wider">
              <tr>
                <th className="px-5 py-3">Clinic</th>
                <th className="px-5 py-3">Attending Doctor</th>
                <th className="px-5 py-3 text-center">Total Visits</th>
                <th className="px-5 py-3 text-center">Completed</th>
                <th className="px-5 py-3 text-center">Active Queue</th>
                <th className="px-5 py-3 text-center">Prescriptions</th>
                <th className="px-5 py-3 text-right">Doctor Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {analytics.clinicRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-stone-400">
                    No clinics available in the database.
                  </td>
                </tr>
              ) : (
                analytics.clinicRows.map(clinic => (
                  <tr key={clinic.id} className="hover:bg-stone-50/50 transition">
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-stone-900">{clinic.name}</p>
                      <p className="text-[11px] text-stone-500 font-mono">/{clinic.slug}</p>
                    </td>
                    <td className="px-5 py-3.5 text-stone-700 font-medium">
                      {clinic.doctorName}
                    </td>
                    <td className="px-5 py-3.5 text-center font-semibold text-stone-900">
                      {clinic.totalVisits}
                    </td>
                    <td className="px-5 py-3.5 text-center text-emerald-700 font-semibold">
                      {clinic.completed}
                    </td>
                    <td className="px-5 py-3.5 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        clinic.active > 0 ? 'bg-amber-100 text-amber-800' : 'bg-stone-100 text-stone-600'
                      }`}>
                        {clinic.active} waiting
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-center font-semibold text-purple-700">
                      {clinic.prescriptions}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold capitalize ${
                        clinic.status === 'available'
                          ? 'bg-emerald-100 text-emerald-800'
                          : clinic.status === 'on_break'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${
                          clinic.status === 'available' ? 'bg-emerald-600' : clinic.status === 'on_break' ? 'bg-amber-600' : 'bg-rose-600'
                        }`}></span>
                        {clinic.status.replace('_', ' ')}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {renderCreateUserModal()}
    </section>
  )

  // ==========================================
  // SECTION: USERS MANAGEMENT
  // ==========================================
  if (section === 'users') return (
    <section className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <Header
          eyebrow="Administration"
          title="Users &amp; Credentials"
          description="Manage accounts, create login credentials for Doctors and Staff, and review system roles."
        />
        <button
          onClick={() => {
            setCreatedSuccess(null)
            setUserForm({ role: 'doctor', fullName: '', email: '', password: '', phone: '', clinicId: '' })
            setShowCreateModal(true)
          }}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800 transition"
        >
          <UserPlus size={16} />
          Create Doctor / Staff
        </button>
      </div>

      {message && <Notice text={message} />}

      {/* Filter and Search Bar */}
      <div className="mt-8 flex flex-col md:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto w-full md:w-auto p-1 bg-stone-100 rounded-xl">
          {[
            { id: 'all', label: 'All Users', count: profiles.length },
            { id: 'doctor', label: 'Doctors', count: doctors.length },
            { id: 'staff', label: 'Staff', count: counts.staff },
            { id: 'patient', label: 'Patients', count: counts.patients },
            { id: 'admin', label: 'Admins', count: profiles.filter(p => p.role === 'admin').length }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setRoleFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition ${
                roleFilter === tab.id
                  ? 'bg-white text-stone-900 shadow-sm font-semibold'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {tab.label} ({tab.count})
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search size={15} className="absolute left-3 top-2.5 text-stone-400" />
          <input
            type="text"
            placeholder="Search by name, email, phone..."
            value={userSearch}
            onChange={e => setUserSearch(e.target.value)}
            className="w-full rounded-xl border border-stone-200 bg-white pl-9 pr-3 py-2 text-xs focus:border-emerald-600 focus:outline-none"
          />
        </div>
      </div>

      {/* Users Table */}
      <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm mt-4">
        <div className="grid grid-cols-[1fr_160px_160px] gap-4 border-b border-stone-200 px-5 py-3 text-xs font-semibold uppercase tracking-wider text-stone-500">
          <span>User &amp; Contact</span>
          <span>Role</span>
          <span>Change Role</span>
        </div>
        {filteredProfiles.length === 0 ? (
          <div className="p-8 text-center text-sm text-stone-500">
            No users found matching your criteria.
          </div>
        ) : (
          filteredProfiles.map(profile => (
            <div className="grid grid-cols-[1fr_160px_160px] items-center gap-4 border-b border-stone-100 px-5 py-4 last:border-0 hover:bg-stone-50/50 transition" key={profile.id}>
              <div>
                <p className="font-medium text-stone-900">{profile.fullName}</p>
                <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-stone-500">
                  {profile.email && <span className="font-mono">{profile.email}</span>}
                  {profile.email && profile.phone && <span>·</span>}
                  {profile.phone && <span>{profile.phone}</span>}
                  {!profile.email && !profile.phone && <span>No contact info</span>}
                </div>
              </div>
              <span className={`w-fit rounded-full px-3 py-1 text-xs font-medium capitalize ${
                profile.role === 'admin'
                  ? 'bg-purple-100 text-purple-800'
                  : profile.role === 'doctor'
                  ? 'bg-blue-100 text-blue-800'
                  : profile.role === 'staff'
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-stone-100 text-stone-700'
              }`}>
                {profile.role}
              </span>
              <select
                className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs focus:border-emerald-600 focus:outline-none bg-white"
                value={profile.role}
                onChange={event => updateRole(profile, event.target.value)}
              >
                <option value="patient">Patient</option>
                <option value="doctor">Doctor</option>
                <option value="staff">Staff</option>
                <option value="admin">Admin</option>
              </select>
            </div>
          ))
        )}
      </div>

      {renderCreateUserModal()}
    </section>
  )

  // ==========================================
  // SECTION: CLINICS / VENUES MANAGEMENT
  // ==========================================
  if (section === 'clinics') return (
    <section className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex items-start justify-between gap-4">
        <Header eyebrow="Administration" title="Clinics &amp; Venues" description="Manage clinics, hours, slugs, slot duration, and staff access codes." />
        <button
          onClick={() => { setClinicForm(emptyClinic); setEditingClinicId(null) }}
          className="flex items-center gap-2 rounded-lg bg-stone-950 px-4 py-2 text-sm font-medium text-white hover:bg-stone-800"
        >
          <Plus size={16} /> New clinic
        </button>
      </div>
      {message && <Notice text={message} />}
      <form onSubmit={saveClinic} className="mt-8 grid gap-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm md:grid-cols-3">
        <input
          required
          placeholder="Clinic name"
          value={clinicForm.name}
          onChange={e => setClinicForm({ ...clinicForm, name: e.target.value })}
          className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
        />
        <input
          required
          placeholder="Unique slug"
          value={clinicForm.slug}
          onChange={e => setClinicForm({ ...clinicForm, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })}
          className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
        />
        <select
          required
          value={clinicForm.doctorId}
          onChange={e => setClinicForm({ ...clinicForm, doctorId: e.target.value })}
          className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
        >
          <option value="">Assign doctor</option>
          {doctors.map(doctor => (
            <option key={doctor.id} value={doctor.id}>{doctor.fullName}</option>
          ))}
        </select>
        <input
          type="time"
          title="Opening time"
          value={clinicForm.openingTime || ''}
          onChange={e => setClinicForm({ ...clinicForm, openingTime: e.target.value })}
          className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
        />
        <input
          type="time"
          title="Closing time"
          value={clinicForm.closingTime || ''}
          onChange={e => setClinicForm({ ...clinicForm, closingTime: e.target.value })}
          className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
        />
        <input
          type="number"
          min="5"
          max="120"
          step="5"
          placeholder="Slot duration (minutes)"
          value={clinicForm.slotDurationMinutes || ''}
          onChange={e => setClinicForm({ ...clinicForm, slotDurationMinutes: e.target.value })}
          className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
        />
        <div className="flex gap-2 md:col-span-2">
          <input
            placeholder="Staff access code"
            value={clinicForm.staffAccessCode || ''}
            onChange={e => setClinicForm({ ...clinicForm, staffAccessCode: e.target.value.toUpperCase() })}
            className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={generateCode}
            className="rounded-lg border border-stone-200 px-3 py-1 text-xs whitespace-nowrap hover:bg-stone-50"
          >
            Generate Code
          </button>
        </div>
        <button
          disabled={saving}
          className="flex items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 md:col-span-3 transition disabled:opacity-50"
        >
          <Save size={16} />{saving ? 'Saving...' : editingClinicId ? 'Update clinic' : 'Create clinic'}
        </button>
      </form>
      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {clinics.map(clinic => (
          <article key={clinic.id} className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="font-semibold">{clinic.name}</h2>
                <p className="text-sm text-stone-500">/{clinic.slug}</p>
              </div>
              <Building2 className="text-emerald-700" size={20} />
            </div>
            <p className="mt-4 text-sm text-stone-600">
              {clinic.openingTime || '—'} to {clinic.closingTime || '—'} · Slot: {clinic.slotDurationMinutes || 30}m · Code: {clinic.staffAccessCode || 'Not set'}
            </p>
            <div className="mt-4 flex gap-2">
              <button
                className="rounded-lg border border-stone-200 px-3 py-2 text-sm hover:bg-stone-50"
                onClick={() => {
                  setEditingClinicId(clinic.id)
                  setClinicForm({
                    name: clinic.name,
                    slug: clinic.slug,
                    doctorId: clinic.doctorId || '',
                    openingTime: clinic.openingTime || '',
                    closingTime: clinic.closingTime || '',
                    slotDurationMinutes: clinic.slotDurationMinutes || 30,
                    staffAccessCode: clinic.staffAccessCode || ''
                  })
                }}
              >
                Edit
              </button>
              <button
                className="flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-sm text-red-700 hover:bg-red-50"
                onClick={() => deleteClinic(clinic)}
              >
                <Trash2 size={14} /> Delete
              </button>
            </div>
          </article>
        ))}
      </div>
      {renderCreateUserModal()}
    </section>
  )

  // ==========================================
  // SECTION: SETTINGS
  // ==========================================
  if (section === 'settings') return (
    <section className="mx-auto max-w-7xl px-6 py-10">
      <Header eyebrow="Administration" title="Settings & WhatsApp Automation" description="Platform configuration, background WhatsApp automation bridge, and operational guidance." />

      {/* WhatsApp Automation Bridge Card */}
      <div className="mt-8 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-stone-100 pb-5">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-50 text-emerald-700">
              <MessageSquare size={20} />
            </div>
            <div>
              <h3 className="font-semibold text-stone-900 text-base">Silent WhatsApp Automation Bridge</h3>
              <p className="text-xs text-stone-500">
                Dispatches token slips, doctor calling alerts, and appointment passes silently in the background at zero per-message cost.
              </p>
            </div>
          </div>
          <div>
            {waBridge.connected ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-xs font-semibold text-emerald-800">
                <span className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse" />
                Active Bridge · Linked to +{waBridge.phone}
              </span>
            ) : waBridge.qrCodeDataUrl ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs font-semibold text-amber-800">
                <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
                Awaiting Device Scan
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-3 py-1 text-xs font-semibold text-stone-600">
                Bridge Offline
              </span>
            )}
          </div>
        </div>

        {/* Dynamic Bridge Body: QR Pairing vs Connected Status */}
        <div className="mt-6">
          {waBridge.connected ? (
            <div className="space-y-6">
              <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-4">
                <div className="flex items-start gap-3">
                  <CheckCircle2 size={18} className="text-emerald-700 mt-0.5 shrink-0" />
                  <div className="text-xs text-stone-700 space-y-1">
                    <p className="font-semibold text-stone-900">Your clinic phone is actively linked to CareQueue</p>
                    <p className="text-stone-600">
                      When staff clicks <strong>Generate Token</strong> or doctors click <strong>Call Next</strong>, WhatsApp notifications will deliver silently to patient phones without opening tabs or disrupting screens.
                    </p>
                  </div>
                </div>
              </div>

              {/* Test Message Dispatcher */}
              <div className="border border-stone-200 rounded-xl p-4 bg-stone-50">
                <h4 className="text-xs font-bold uppercase tracking-wider text-stone-600 mb-2">Send a Live Test Message</h4>
                <form onSubmit={handleSendTestMessage} className="flex flex-col sm:flex-row gap-3 items-center">
                  <div className="relative flex-1 w-full">
                    <Smartphone size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
                    <input
                      type="tel"
                      value={testPhone}
                      onChange={e => setTestPhone(e.target.value)}
                      placeholder="Enter mobile number with country code (e.g. +91 98765 43210)"
                      className="w-full rounded-lg border border-stone-200 bg-white py-2 pl-9 pr-3 text-xs text-stone-800 focus:border-emerald-600 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={testSending || !testPhone.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 transition shrink-0"
                  >
                    {testSending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                    {testSending ? 'Dispatching...' : 'Dispatch Test Alert'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDisconnectBridge}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 transition shrink-0"
                  >
                    <PowerOff size={13} /> Unlink Device
                  </button>
                </form>
                {testResult && (
                  <p className={`mt-2 text-xs font-medium ${testResult.success ? 'text-emerald-700' : 'text-red-600'}`}>
                    {testResult.text}
                  </p>
                )}
              </div>
            </div>
          ) : waBridge.qrCodeDataUrl ? (
            <div className="grid md:grid-cols-2 gap-6 items-center">
              <div>
                <h4 className="font-semibold text-stone-900 text-sm mb-2">Link your clinic phone in 3 easy steps:</h4>
                <ol className="list-decimal list-inside space-y-2.5 text-xs text-stone-600">
                  <li className="leading-relaxed">Open <strong>WhatsApp</strong> on the clinic's reception phone.</li>
                  <li className="leading-relaxed">Tap <strong>Settings</strong> (iOS) or <strong>Three Dots (⋮)</strong> (Android) and select <strong>Linked Devices</strong>.</li>
                  <li className="leading-relaxed">Tap <strong>Link a Device</strong> and point your camera at this QR code.</li>
                </ol>
                <div className="mt-4 p-3 bg-stone-50 rounded-lg text-xs text-stone-500">
                  ⚡ <em>Once scanned, your phone session will persist automatically. Neither doctors nor staff will have tabs opening when sending patient alerts.</em>
                </div>
              </div>
              <div className="flex flex-col items-center justify-center p-4 bg-stone-50 rounded-2xl border border-stone-200">
                <img
                  src={waBridge.qrCodeDataUrl}
                  alt="WhatsApp Pairing QR Code"
                  className="w-52 h-52 rounded-xl bg-white p-2 shadow-sm border border-stone-200"
                />
                <span className="mt-2 text-[11px] text-stone-400 font-medium">QR updates automatically every 20 seconds</span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-stone-200 bg-stone-50 p-6 text-center">
              <Loader2 size={24} className="mx-auto text-stone-400 animate-spin mb-2" />
              <p className="text-xs font-semibold text-stone-700">Connecting to WhatsApp Bridge Service...</p>
              <p className="text-xs text-stone-500 mt-1">
                Make sure the background bridge service is running via <code className="bg-stone-200 px-1 py-0.5 rounded text-[11px]">npm run whatsapp:bridge</code>.
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <Info icon={<Shield size={20} />} title="Role protection" text="Privileged roles (Doctor, Staff, Admin) can only be provisioned by an Admin. Self-registration is restricted to patients." />
        <Info icon={<Check size={20} />} title="Appointment protection" text="Real-time Firestore listeners safeguard queue entries and schedule slots against conflicts." />
        <Info icon={<BarChart3 size={20} />} title="System reporting" text="Real-time analytics engine tracks wait times, queue throughput, and medicine dispensing across all clinics." />
        <Info icon={<Users size={20} />} title="Staff access" text="Reception staff join clinics using admin-created credentials or unique staff access codes generated in Clinics." />
      </div>
      {renderCreateUserModal()}
    </section>
  )


  // ==========================================
  // SECTION: OVERVIEW DASHBOARD
  // ==========================================
  return (
    <section className="mx-auto max-w-7xl px-6 py-10">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <Header eyebrow="Overview" title="Admin dashboard" description="Monitor CareQueue clinical operations, active waiting queues, and staffing." />
        <div className="flex flex-wrap items-center gap-2.5">
          <a
            href="/admin/analytics"
            className="inline-flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm font-semibold text-stone-800 shadow-sm hover:bg-stone-50 transition"
          >
            <BarChart3 size={16} className="text-emerald-700" />
            Full Analytics
          </a>
          <button
            onClick={() => {
              setCreatedSuccess(null)
              setUserForm({ role: 'doctor', fullName: '', email: '', password: '', phone: '', clinicId: '' })
              setShowCreateModal(true)
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-800 transition"
          >
            <UserPlus size={16} />
            Create Doctor / Staff
          </button>
        </div>
      </div>

      {message && <Notice text={message} />}

      {/* Top Overview KPI Cards */}
      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ['Registered Venues', clinics.length, Building2, `${analytics.clinicRows.filter(c => c.status === 'available').length} online now`],
          ['Doctors On-Staff', doctors.length, Shield, `${analytics.clinicRows.filter(c => c.status === 'available').length} available in room`],
          ['Registered Patients', counts.patients, Users, `${queue.length} total visits logged`],
          ['Active Waiting Queue', counts.activeQueue, Clock, `${counts.completedToday} completed today`]
        ].map(([label, value, Icon, subtext]) => (
          <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm" key={label}>
            <div className="flex items-center justify-between">
              <Icon className="text-emerald-700" size={20} />
              <span className="text-xs text-stone-400 font-medium">{subtext}</span>
            </div>
            <p className="mt-4 text-3xl font-semibold text-stone-900">{value}</p>
            <p className="mt-1 text-xs font-medium text-stone-500 uppercase tracking-wider">{label}</p>
          </div>
        ))}
      </div>

      {/* Analytics Snapshot Teaser Card */}
      <div className="mt-6 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-stone-100">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-semibold text-stone-900">Analytics &amp; Platform Velocity Snapshot</h2>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">LIVE METRICS</span>
            </div>
            <p className="mt-1 text-xs text-stone-500">
              Aggregated across all registered venues and consultation desks.
            </p>
          </div>
          <a
            href="/admin/analytics"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 hover:text-emerald-800 transition"
          >
            Explore Complete Analytics &amp; Reports →
          </a>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-stone-50 p-4 border border-stone-100">
            <span className="text-xs text-stone-500 font-medium">Avg Consultation Wait</span>
            <p className="mt-1 text-2xl font-bold text-stone-900">{analytics.avgWaitMinutes} min</p>
            <span className="text-[11px] text-stone-400">Door-to-doctor time</span>
          </div>

          <div className="rounded-xl bg-stone-50 p-4 border border-stone-100">
            <span className="text-xs text-stone-500 font-medium">Visit Completion Rate</span>
            <p className="mt-1 text-2xl font-bold text-emerald-700">{analytics.completionRate}%</p>
            <span className="text-[11px] text-stone-400">{analytics.completedVisits} of {analytics.totalVisits} visits</span>
          </div>

          <div className="rounded-xl bg-stone-50 p-4 border border-stone-100">
            <span className="text-xs text-stone-500 font-medium">Peak Traffic Hour</span>
            <p className="mt-1 text-2xl font-bold text-amber-700">{analytics.peakHour}</p>
            <span className="text-[11px] text-stone-400">Highest patient arrival</span>
          </div>

          <div className="rounded-xl bg-stone-50 p-4 border border-stone-100">
            <span className="text-xs text-stone-500 font-medium">Prescriptions Dispensed</span>
            <p className="mt-1 text-2xl font-bold text-purple-700">{analytics.totalRx}</p>
            <span className="text-[11px] text-stone-400">{analytics.dispensedRx} fulfilled by pharmacy</span>
          </div>
        </div>
      </div>

      {renderCreateUserModal()}
    </section>
  )
}

function Header({ eyebrow, title, description }) {
  return (
    <div>
      <p className="text-sm font-medium text-emerald-700">{eyebrow}</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-stone-500">{description}</p>
    </div>
  )
}

function Notice({ text }) {
  return (
    <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      {text}
    </div>
  )
}

function Info({ icon, title, text }) {
  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
      <div className="text-emerald-700">{icon}</div>
      <h2 className="mt-4 font-semibold">{title}</h2>
      <p className="mt-1 text-sm leading-6 text-stone-500">{text}</p>
    </div>
  )
}
