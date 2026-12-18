'use client'

import React, { useState, useEffect } from 'react'
import {
  Calendar,
  Clock,
  User,
  Phone,
  FileText,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Code2,
  Copy,
  Check,
  RefreshCw,
  Building2,
  Stethoscope,
  ChevronRight,
  ShieldCheck
} from 'lucide-react'
import { collection, getDocs, query, limit } from 'firebase/firestore'
import { db } from '../../lib/firebase'
import { getTodayDateString } from '../../lib/db'
import {
  DEFAULT_DEPARTMENTS,
  getDepartmentById,
  suggestDepartmentFromReason
} from '../../lib/departments'

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  dt.setDate(dt.getDate() + days)
  const ny = dt.getFullYear()
  const nm = String(dt.getMonth() + 1).padStart(2, '0')
  const nd = String(dt.getDate()).padStart(2, '0')
  return `${ny}-${nm}-${nd}`
}

function formatDateDisplay(dateStr) {
  if (!dateStr) return ''
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
}

export default function DemoBookingApp({ initialClinicSlug = '' }) {
  const [clinics, setClinics] = useState([])
  const [selectedSlug, setSelectedSlug] = useState(initialClinicSlug)
  const [selectedDate, setSelectedDate] = useState(() => getTodayDateString())
  const [selectedSlot, setSelectedSlot] = useState(null)
  const [slotsData, setSlotsData] = useState(null)
  const [loadingSlots, setLoadingSlots] = useState(false)
  const [slotsError, setSlotsError] = useState('')

  // Form Fields
  const [patientName, setPatientName] = useState('')
  const [patientPhone, setPatientPhone] = useState('')
  const [visitReason, setVisitReason] = useState('')
  const [selectedDepartment, setSelectedDepartment] = useState('general')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [formError, setFormError] = useState('')

  // Success State
  const [bookedResult, setBookedResult] = useState(null)
  const [copiedCode, setCopiedCode] = useState(false)
  const [showCodeSnippets, setShowCodeSnippets] = useState(false)

  // 1. Load Available Clinics
  useEffect(() => {
    async function loadClinics() {
      if (!db) return
      try {
        const snap = await getDocs(query(collection(db, 'clinics'), limit(10)))
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        setClinics(list)
        if (!selectedSlug && list.length > 0) {
          const firstWithSlug = list.find(c => c.slug) || list[0]
          if (firstWithSlug?.slug) setSelectedSlug(firstWithSlug.slug)
        }
      } catch (err) {
        console.warn('Could not load clinics:', err.message)
      }
    }
    loadClinics()
  }, [])

  // 2. Fetch Open Slots when Clinic or Date changes
  const fetchSlots = async () => {
    if (!selectedSlug) return
    setLoadingSlots(true)
    setSlotsError('')
    setSelectedSlot(null)
    try {
      const res = await fetch(`/api/appointments/slots?clinicSlug=${encodeURIComponent(selectedSlug)}&date=${selectedDate}`)
      const data = await res.json()
      if (!res.ok) {
        setSlotsError(data.error || 'Failed to query clinic slots')
        setSlotsData(null)
      } else {
        setSlotsData(data)
      }
    } catch (err) {
      setSlotsError('Could not connect to slot server. Please try again.')
      setSlotsData(null)
    } finally {
      setLoadingSlots(false)
    }
  }

  useEffect(() => {
    if (selectedSlug) {
      fetchSlots()
    }
  }, [selectedSlug, selectedDate])

  // 3. Submit Appointment
  const handleSubmitBooking = async (e) => {
    e.preventDefault()
    setFormError('')

    if (!selectedSlug) {
      return setFormError('Please select a clinic.')
    }
    if (!selectedSlot) {
      return setFormError('Please choose an available appointment time slot.')
    }
    if (!patientName.trim()) {
      return setFormError('Please enter the patient full name.')
    }

    setIsSubmitting(true)
    try {
      const deptObj = getDepartmentById(selectedDepartment) || DEFAULT_DEPARTMENTS[0]
      const payload = {
        clinicSlug: selectedSlug,
        patientName: patientName.trim(),
        patientPhone: patientPhone.trim() || null,
        date: selectedDate,
        time: selectedSlot.time,
        appointmentAt: selectedSlot.isoTimestamp,
        visitReason: visitReason.trim() || 'Website Consultation',
        department: deptObj.id,
        departmentName: deptObj.shortName,
        departmentPrefix: deptObj.prefix,
        source: 'doctor_website'
      }

      const res = await fetch('/api/appointments/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      const data = await res.json()

      if (!res.ok) {
        setFormError(data.error || 'Could not complete booking. Please try another slot.')
      } else {
        setBookedResult({
          ...data,
          timeLabel: selectedSlot.label,
          phone: patientPhone.trim(),
          reason: visitReason.trim(),
          departmentName: deptObj.shortName,
          departmentPrefix: deptObj.prefix,
          departmentIcon: deptObj.icon,
        })
        // Refresh slots list to reflect newly occupied slot
        fetchSlots()
      }
    } catch (err) {
      setFormError('Network error while booking. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleReset = () => {
    setBookedResult(null)
    setPatientName('')
    setPatientPhone('')
    setVisitReason('')
    setSelectedDepartment('general')
    setSelectedSlot(null)
    setFormError('')
    fetchSlots()
  }

  const selectedClinic = clinics.find(c => c.slug === selectedSlug) || null
  const todayStr = getTodayDateString()
  const tomorrowStr = addDays(todayStr, 1)
  const dayAfterStr = addDays(todayStr, 2)

  // Integration code generator
  const integrationFetchCode = `// Drop this fetch call into your doctor website's booking form:
const response = await fetch('${typeof window !== 'undefined' ? window.location.origin : 'https://your-carequeue-domain.com'}/api/appointments/book', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    clinicSlug: '${selectedSlug || 'city-health'}',
    patientName: 'Patient Name',
    patientPhone: '+919876543210',
    date: '${selectedDate}',
    time: '${selectedSlot?.time || '10:30'}',
    visitReason: 'Consultation',
    source: 'doctor_website'
  })
});
const result = await response.json();
console.log('Booked in CareQueue:', result);`

  const copyCode = (text) => {
    navigator.clipboard.writeText(text)
    setCopiedCode(true)
    setTimeout(() => setCopiedCode(false), 2000)
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-stone-50 via-emerald-50/20 to-stone-50 py-10 px-4 sm:px-6 font-sans text-stone-900">
      <div className="max-w-4xl mx-auto">

        {/* Top Branding Strip */}
        <header className="flex items-center justify-between pb-6 mb-8 border-b border-stone-200">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-xl shadow-xs">
              +
            </div>
            <div>
              <span className="font-extrabold text-xl tracking-tight text-stone-900">care<span className="text-emerald-600">queue</span></span>
              <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-800 bg-emerald-100/80 px-2 py-0.5 rounded-full ml-2">
                DEMO BOOKING PORTAL
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <a
              href="/doctor"
              target="_blank"
              rel="noreferrer"
              className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-stone-600 hover:text-emerald-700 bg-white border border-stone-200 px-3 py-1.5 rounded-xl transition shadow-2xs"
            >
              <Stethoscope size={13} /> Doctor Dashboard <ExternalLink size={11} />
            </a>
            <a
              href="/staff"
              target="_blank"
              rel="noreferrer"
              className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-stone-600 hover:text-emerald-700 bg-white border border-stone-200 px-3 py-1.5 rounded-xl transition shadow-2xs"
            >
              <Building2 size={13} /> Staff Dashboard <ExternalLink size={11} />
            </a>
          </div>
        </header>

        {/* ============================================================== */}
        {/* CASE A: BOOKING CONFIRMED SUCCESS VIEW */}
        {/* ============================================================== */}
        {bookedResult ? (
          <div className="bg-white rounded-3xl border border-emerald-200 shadow-xl p-8 sm:p-10 text-center animate-in fade-in zoom-in-95 duration-300">
            <div className="w-16 h-16 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-4 ring-8 ring-emerald-50">
              <CheckCircle2 size={36} />
            </div>

            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold uppercase tracking-wider bg-emerald-100 text-emerald-800 mb-2">
              <Check size={13} /> Slot Successfully Reserved
            </span>

            <h1 className="text-2xl sm:text-3xl font-extrabold text-stone-900 tracking-tight mt-1">
              Appointment Booked!
            </h1>
            <p className="text-sm text-stone-500 mt-2 max-w-lg mx-auto">
              Your appointment has been registered and synced directly into the clinic's live database.
            </p>

            {/* Appointment Summary Box */}
            <div className="mt-8 p-6 bg-stone-50 rounded-2xl border border-stone-200/80 max-w-md mx-auto text-left space-y-3">
              <div className="flex items-center justify-between pb-3 border-b border-stone-200">
                <span className="text-xs text-stone-500 font-semibold uppercase tracking-wider">Clinic Facility</span>
                <span className="text-sm font-bold text-stone-900">{bookedResult.clinicName}</span>
              </div>
              <div className="flex items-center justify-between pb-3 border-b border-stone-200">
                <span className="text-xs text-stone-500 font-semibold uppercase tracking-wider">Patient Name</span>
                <span className="text-sm font-bold text-stone-900">{bookedResult.patientName}</span>
              </div>
              <div className="flex items-center justify-between pb-3 border-b border-stone-200">
                <span className="text-xs text-stone-500 font-semibold uppercase tracking-wider">Date & Time</span>
                <span className="text-sm font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg border border-emerald-200">
                  {formatDateDisplay(selectedDate)} · {bookedResult.timeLabel || selectedSlot?.time}
                </span>
              </div>
              {bookedResult.reason && (
                <div className="flex items-center justify-between pb-3 border-b border-stone-200">
                  <span className="text-xs text-stone-500 font-semibold uppercase tracking-wider">Visit Reason</span>
                  <span className="text-xs font-medium text-stone-700">{bookedResult.reason}</span>
                </div>
              )}
              {bookedResult.departmentName && (
                <div className="flex items-center justify-between pb-3 border-b border-stone-200">
                  <span className="text-xs text-stone-500 font-semibold uppercase tracking-wider">Department</span>
                  <span className="text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md flex items-center gap-1">
                    <span>{bookedResult.departmentIcon || '🩺'}</span>
                    <span>{bookedResult.departmentName}</span>
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-xs text-stone-500 font-semibold uppercase tracking-wider">Booking Channel</span>
                <span className="text-xs font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md">
                  🌐 Website Booking
                </span>
              </div>
            </div>

            {/* Quick Verification Actions */}
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <a
                href={`/check-in/${selectedClinic?.slug || selectedSlug || initialClinicSlug || 'city-health'}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs"
              >
                <span>📲</span> Test Patient Self Check-In <ExternalLink size={12} />
              </a>
              <a
                href="/doctor"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs"
              >
                <Stethoscope size={14} /> Verify on Doctor Dashboard <ExternalLink size={12} />
              </a>
              <a
                href="/staff"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 bg-stone-900 hover:bg-stone-800 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition shadow-xs"
              >
                <Building2 size={14} /> Verify on Staff Dashboard <ExternalLink size={12} />
              </a>
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-2 bg-white hover:bg-stone-50 text-stone-700 border border-stone-200 text-xs font-bold px-4 py-2.5 rounded-xl transition"
              >
                Book Another Slot
              </button>
            </div>
          </div>
        ) : (
          /* ============================================================== */
          /* CASE B: INTERACTIVE BOOKING FORM */
          /* ============================================================== */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">

            {/* LEFT / MAIN COLUMN: Date & Live Slot Picker + Form */}
            <div className="lg:col-span-8 space-y-6">

              {/* Card 1: Clinic Header & Facility Selector */}
              <div className="bg-white rounded-3xl border border-stone-200 p-6 sm:p-7 shadow-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-stone-100">
                  <div>
                    <span className="text-[11px] font-bold text-emerald-700 uppercase tracking-widest block mb-1">
                      Doctor OPD Appointment System
                    </span>
                    <h1 className="text-xl sm:text-2xl font-black text-stone-900 tracking-tight">
                      {selectedClinic?.name || 'Clinic Consultation'}
                    </h1>
                    <p className="text-xs text-stone-500 mt-1">
                      Operating Hours: <strong>{selectedClinic?.openingTime || '09:00'} to {selectedClinic?.closingTime || '17:00'}</strong> ({selectedClinic?.slotDurationMinutes || 30} mins / visit)
                    </p>
                  </div>

                  {/* Switch Clinic Dropdown */}
                  {clinics.length > 1 && (
                    <div className="sm:text-right">
                      <label className="text-[10px] font-bold text-stone-400 uppercase tracking-wider block mb-1">
                        Select Facility
                      </label>
                      <select
                        value={selectedSlug}
                        onChange={e => setSelectedSlug(e.target.value)}
                        className="text-xs font-semibold bg-stone-50 border border-stone-200 rounded-xl px-3 py-2 text-stone-800 cursor-pointer outline-none focus:ring-2 focus:ring-emerald-500"
                      >
                        {clinics.map(c => (
                          <option key={c.id} value={c.slug || c.id}>
                            🏥 {c.name || 'Clinic'} {c.slug ? `(${c.slug})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* Step 1: Select Consultation Date */}
                <div className="mt-6">
                  <div className="flex items-center justify-between mb-3">
                    <label className="text-xs font-bold text-stone-700 uppercase tracking-wider flex items-center gap-1.5">
                      <Calendar size={14} className="text-emerald-600" />
                      1. Select Consultation Date
                    </label>
                    <span className="text-xs font-semibold text-emerald-800">
                      {formatDateDisplay(selectedDate)}
                    </span>
                  </div>

                  {/* Quick Date Chips */}
                  <div className="grid grid-cols-3 gap-2 mb-3">
                    {[
                      { label: 'Today', val: todayStr },
                      { label: 'Tomorrow', val: tomorrowStr },
                      { label: 'In 2 Days', val: dayAfterStr }
                    ].map(tab => (
                      <button
                        key={tab.val}
                        type="button"
                        onClick={() => setSelectedDate(tab.val)}
                        className={`py-2 px-3 text-xs font-bold rounded-xl border transition-all ${selectedDate === tab.val
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                          }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {/* Custom Date Input */}
                  <input
                    type="date"
                    min={todayStr}
                    value={selectedDate}
                    onChange={e => setSelectedDate(e.target.value)}
                    className="w-full text-xs font-semibold bg-white border border-stone-200 rounded-xl px-3 py-2 text-stone-800 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 transition"
                  />
                </div>

                {/* Step 2: Choose Available Slot */}
                <div className="mt-7 pt-6 border-t border-stone-100">
                  <div className="flex items-center justify-between mb-3">
                    <label className="text-xs font-bold text-stone-700 uppercase tracking-wider flex items-center gap-1.5">
                      <Clock size={14} className="text-emerald-600" />
                      2. Choose Available Time Slot
                    </label>
                    {slotsData && !slotsData.isOffDay && (
                      <span className="text-[11px] font-bold text-stone-500">
                        <span className="text-emerald-600 font-extrabold">{slotsData.availableSlots}</span> of {slotsData.totalSlots} open
                      </span>
                    )}
                  </div>

                  {loadingSlots ? (
                    <div className="p-8 text-center bg-stone-50 rounded-2xl border border-stone-100">
                      <RefreshCw size={20} className="animate-spin mx-auto text-emerald-600 mb-2" />
                      <span className="text-xs font-medium text-stone-500">Checking live doctor calendar...</span>
                    </div>
                  ) : slotsError ? (
                    <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-700 flex items-center gap-2">
                      <AlertCircle size={16} className="shrink-0" />
                      <span>{slotsError}</span>
                    </div>
                  ) : slotsData?.isOffDay ? (
                    <div className="p-5 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 text-center">
                      <span className="text-base block mb-1">🚪</span>
                      <strong>Doctor is Off-Duty on this Date</strong>
                      <p className="mt-1 text-amber-700">{slotsData.offReason || 'No consultation slots available. Please select another date.'}</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
                      {slotsData?.slots?.map(slot => {
                        const isSelected = selectedSlot?.time === slot.time
                        return (
                          <button
                            key={slot.time}
                            type="button"
                            disabled={!slot.available}
                            onClick={() => setSelectedSlot(slot)}
                            className={`p-2.5 rounded-xl border text-xs font-semibold flex flex-col items-center justify-center transition-all ${!slot.available
                              ? 'bg-stone-50 border-stone-200 text-stone-300 cursor-not-allowed line-through'
                              : isSelected
                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm ring-2 ring-emerald-200'
                                : 'bg-white hover:border-emerald-500 hover:bg-emerald-50/30 text-stone-800 border-stone-200'
                              }`}
                          >
                            <span className="text-xs font-bold">{slot.time}</span>
                            <span className={`text-[10px] mt-0.5 ${!slot.available ? 'text-stone-300' : isSelected ? 'text-emerald-100' : 'text-stone-400'
                              }`}>
                              {slot.available ? 'Available' : 'Occupied'}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}

                  {selectedSlot && (
                    <div className="mt-3 p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-900 flex items-center justify-between">
                      <span>Selected Slot: {selectedSlot.label}</span>
                      <span className="text-[10px] bg-emerald-600 text-white px-2 py-0.5 rounded-md">READY</span>
                    </div>
                  )}
                </div>

                {/* Step 3: Patient Information Form */}
                <form onSubmit={handleSubmitBooking} className="mt-7 pt-6 border-t border-stone-100 space-y-4">
                  <div className="text-xs font-bold text-stone-700 uppercase tracking-wider flex items-center gap-1.5 mb-2">
                    <User size={14} className="text-emerald-600" />
                    3. Patient Details
                  </div>

                  {formError && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
                      <AlertCircle size={15} className="shrink-0" />
                      <span>{formError}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-stone-600 block mb-1">
                        Patient Full Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="E.g., Priya Verma"
                        value={patientName}
                        onChange={e => setPatientName(e.target.value)}
                        className="w-full text-xs bg-white border border-stone-200 rounded-xl px-3 py-2.5 text-stone-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 transition"
                      />
                    </div>

                    <div>
                      <label className="text-xs font-semibold text-stone-600 block mb-1">
                        Phone Number (WhatsApp Updates)
                      </label>
                      <input
                        type="tel"
                        placeholder="+91 98765 43210"
                        value={patientPhone}
                        onChange={e => setPatientPhone(e.target.value)}
                        className="w-full text-xs bg-white border border-stone-200 rounded-xl px-3 py-2.5 text-stone-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 transition"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-stone-600 block mb-1">
                      Reason for Consultation / Symptoms
                    </label>
                    <input
                      type="text"
                      placeholder="E.g., Fever, General Health Checkup, BP Follow-up, Toothache"
                      value={visitReason}
                      onChange={e => {
                        const val = e.target.value
                        setVisitReason(val)
                        const auto = suggestDepartmentFromReason(val)
                        if (auto) setSelectedDepartment(auto.id)
                      }}
                      className="w-full text-xs bg-white border border-stone-200 rounded-xl px-3 py-2.5 text-stone-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 transition"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-semibold text-stone-600">
                        Department / Specialty
                      </label>
                      <span className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100">
                        Auto-routed by symptoms
                      </span>
                    </div>
                    <select
                      value={selectedDepartment}
                      onChange={e => setSelectedDepartment(e.target.value)}
                      className="w-full text-xs bg-white border border-stone-200 rounded-xl px-3 py-2.5 text-stone-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100 transition"
                    >
                      {DEFAULT_DEPARTMENTS.map(dept => (
                        <option key={dept.id} value={dept.id}>
                          {dept.icon} {dept.name} ({dept.prefix})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* DPDP Compliance Notice */}
                  <div className="flex items-center gap-2 text-[11px] text-stone-400 pt-1">
                    <ShieldCheck size={14} className="text-emerald-600 shrink-0" />
                    <span>DPDP Act 2023 Compliant: Data used strictly for medical consultation scheduling.</span>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting || !selectedSlot}
                    className={`w-full py-3.5 px-4 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition shadow-sm ${isSubmitting || !selectedSlot
                      ? 'bg-stone-200 text-stone-400 cursor-not-allowed'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-200 cursor-pointer'
                      }`}
                  >
                    {isSubmitting ? (
                      <>
                        <RefreshCw size={14} className="animate-spin" />
                        Reserving Slot in Clinic Database...
                      </>
                    ) : (
                      <>
                        Confirm Booking ({selectedSlot ? selectedSlot.time : 'Choose Slot Above'})
                        <ChevronRight size={14} />
                      </>
                    )}
                  </button>
                </form>
              </div>
            </div>

            {/* RIGHT SIDEBAR: How It Works & Website Integration Code */}
            <div className="lg:col-span-4 space-y-5">

              {/* Card 2: Live Doctor & Staff Sync Explanation */}
              <div className="bg-white rounded-3xl border border-stone-200 p-6 shadow-xs">
                <div className="flex items-center gap-2 font-bold text-stone-900 text-sm mb-3">
                  <span className="flex h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                  Live Sync to Clinical Suite
                </div>
                <p className="text-xs text-stone-500 leading-relaxed mb-4">
                  Any booking submitted on this form is processed by the secure server endpoint (<code className="text-emerald-700 font-mono text-[11px]">POST /api/appointments/book</code>) and immediately locked.
                </p>

                <div className="space-y-3 text-xs text-stone-600">
                  <div className="p-3 bg-stone-50 rounded-xl border border-stone-100">
                    <strong className="block text-stone-800 font-semibold mb-0.5">1. Doctor Dashboard</strong>
                    <span>Slot flips from green to purple (Booked) with patient name and telephone.</span>
                  </div>
                  <div className="p-3 bg-stone-50 rounded-xl border border-stone-100">
                    <strong className="block text-stone-800 font-semibold mb-0.5">2. Staff Reception Desk</strong>
                    <span>Staff can tap "Check In" on visit day to generate an instant live waiting token.</span>
                  </div>
                  <div className="p-3 bg-stone-50 rounded-xl border border-stone-100">
                    <strong className="block text-stone-800 font-semibold mb-0.5">3. Zero Double Booking</strong>
                    <span>Slot is atomically locked so no walk-in or other visitor can take it.</span>
                  </div>
                </div>
              </div>

              {/* Card 3: Website Integration Snippet Inspector */}
              <div className="bg-stone-900 text-stone-100 rounded-3xl p-6 shadow-sm border border-stone-800">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2 font-bold text-xs uppercase tracking-wider text-emerald-400">
                    <Code2 size={15} />
                    Doctor Website Code
                  </div>
                  <button
                    type="button"
                    onClick={() => copyCode(integrationFetchCode)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-stone-300 hover:text-white bg-stone-800 hover:bg-stone-700 px-2 py-1 rounded-md transition"
                  >
                    {copiedCode ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                    {copiedCode ? 'Copied!' : 'Copy'}
                  </button>
                </div>

                <p className="text-[11px] text-stone-400 mb-3 leading-relaxed">
                  Connect your existing doctor website form to CareQueue by making this simple fetch call:
                </p>

                <pre className="p-3 bg-black/60 rounded-xl text-[10px] font-mono text-emerald-300 overflow-x-auto leading-relaxed border border-stone-800">
                  {integrationFetchCode}
                </pre>

                <div className="mt-4 pt-3 border-t border-stone-800 text-[10px] text-stone-400">
                  💡 <strong>Embed as an Iframe?</strong>
                  <br />
                  <code className="text-stone-300 block mt-1 select-all break-all bg-black/40 p-1.5 rounded">
                    &lt;iframe src="{typeof window !== 'undefined' ? window.location.origin : ''}/book/{selectedSlug || 'clinic'}" width="100%" height="700" /&gt;
                  </code>
                </div>
              </div>

            </div>

          </div>
        )}

      </div>
    </div>
  )
}

