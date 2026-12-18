'use client'

import React, { useState } from 'react'
import {
  CheckCircle2,
  Clock,
  User,
  Users,
  ChevronRight,
  Stethoscope,
  DoorOpen,
  Sparkles,
  Info,
  ShieldCheck,
  HeartHandshake
} from 'lucide-react'
import { formatTokenDisplay } from '../../lib/departments'

export default function QueueJourneyStepper({
  status = 'waiting',
  tokenNumber = 1,
  peopleAhead = 0,
  estimatedWait = 0,
  delayMinutes = 0,
  calledChamber = null,
  doctorName = null,
  clinicName = 'Clinic',
  diagnosticRoom = null,
  departmentName = null,
  departmentPrefix = null,
  departmentIcon = null
}) {
  const formattedToken = formatTokenDisplay(tokenNumber, departmentPrefix)

  // Determine current active step (0: Checked in, 1: Waiting, 2: Next in line, 3: In Consultation)
  const getCurrentStepIndex = () => {
    if (status === 'completed') return 4
    if (status === 'in_consultation' || status === 'called') return 3
    if (status === 'on_hold') return 2
    if (status === 'waiting' && (peopleAhead <= 1 || peopleAhead === 0)) return 2
    return 1
  }

  const currentStep = getCurrentStepIndex()
  const [selectedStep, setSelectedStep] = useState(currentStep)

  // Calculate progress percentage for smooth progress bar
  const getProgressPercentage = () => {
    if (status === 'completed') return 100
    if (status === 'in_consultation') return 90
    if (status === 'called') return 80
    if (status === 'on_hold') return 75
    if (peopleAhead === 0) return 66
    if (peopleAhead === 1) return 50
    if (peopleAhead === 2) return 38
    return 25
  }

  const steps = [
    {
      id: 0,
      title: 'Checked In',
      subtitle: 'Token Assigned',
      icon: CheckCircle2,
      description: `Your token ${formattedToken} has been registered in the ${departmentName ? departmentName + ' department' : 'clinic clinical'} queue. You are officially on the list.`,
      tip: 'Your spot is permanently locked in for today. You do not need to stand in line.'
    },
    {
      id: 1,
      title: 'In Queue',
      subtitle: delayMinutes > 0
        ? `~${estimatedWait}m (+${delayMinutes}m delay)`
        : (peopleAhead > 1 ? `${peopleAhead} ahead` : 'Moving up'),
      icon: Clock,
      description: peopleAhead > 0
        ? `There are ${peopleAhead} patient${peopleAhead === 1 ? '' : 's'} ahead of you. Estimated wait is ~${estimatedWait} minutes${delayMinutes > 0 ? ` (includes +${delayMinutes}m doctor delay)` : ''}.`
        : (delayMinutes > 0
          ? `Doctor is delayed by ~${delayMinutes}m. Your spot is secured.`
          : 'The queue is moving quickly. Keep your phone nearby.'),
      tip: delayMinutes > 0
        ? 'Doctor is attending to an urgent matter. Feel free to relax outside or in a cafe — your spot is 100% saved.'
        : 'Feel free to step out for fresh air or visit the pharmacy nearby. Your phone will gently vibrate when called.'
    },
    {
      id: 2,
      title: 'Up Next',
      subtitle: peopleAhead <= 1 ? 'Get ready' : 'Approaching',
      icon: Sparkles,
      description: peopleAhead === 0
        ? 'You are next in line! The doctor will invite you into the room in just a moment.'
        : 'Your turn is approaching fast. Please stay within walking distance of the consultation rooms.',
      tip: 'Get your previous prescriptions, lab reports, or symptom questions ready on your phone.'
    },
    {
      id: 3,
      title: 'Consultation',
      subtitle: calledChamber || 'Chamber',
      icon: DoorOpen,
      description: status === 'called'
        ? `Doctor is calling you now! Please proceed directly to 🚪 ${calledChamber || 'the chamber'}${doctorName ? ' with ' + doctorName : ''}.`
        : status === 'in_consultation'
        ? `Your consultation with ${doctorName || 'the doctor'} is currently in progress.`
        : `Your visit will take place in 🚪 ${calledChamber || 'the designated chamber'}.`,
      tip: 'Take your time to discuss all questions and follow-up advice with your doctor.'
    }
  ]

  const activeStepData = steps[selectedStep] || steps[currentStep] || steps[1]

  return (
    <div className="w-full bg-white rounded-2xl border border-stone-200/90 shadow-sm p-4 sm:p-5 text-left my-4 transition-all duration-200">
      {/* Header bar: Live Status & Progress percentage */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <span className="flex h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Live Queue Journey
          </span>
          {departmentName && (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-stone-100 text-stone-700 border border-stone-200">
              <span>{departmentIcon || '🩺'}</span>
              <span>{departmentName}</span>
            </span>
          )}
        </div>
        <span className="text-xs font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
          {getProgressPercentage()}% Complete
        </span>
      </div>

      {/* Visual Animated Progress Bar */}
      <div className="w-full bg-stone-100 rounded-full h-2 mb-4 overflow-hidden relative">
        <div
          className="h-full bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 transition-all duration-700 ease-out rounded-full"
          style={{ width: `${getProgressPercentage()}%` }}
        />
      </div>

      {/* On-Hold Patient Friendly Notice */}
      {status === 'on_hold' && (
        <div className="mb-4 p-3.5 bg-amber-50/90 border border-amber-300 rounded-xl flex items-start gap-3 animate-in fade-in">
          <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 font-bold text-sm">
            ⏸
          </div>
          <div className="text-xs text-amber-900 leading-relaxed">
            <strong className="block text-amber-950 font-bold mb-0.5">Your Turn is Temporarily On Hold</strong>
            Token {formattedToken} was called, but you were not present at {calledChamber || 'the chamber'}. Don't worry — your appointment is saved! Please alert the reception desk as soon as you return to be recalled next.
          </div>
        </div>
      )}

      {/* Interactive 4-Stage Stepper Buttons */}
      <div className="grid grid-cols-4 gap-1.5 sm:gap-2 mb-4">
        {steps.map((st, idx) => {
          const isDone = currentStep > idx
          const isCurrent = currentStep === idx
          const isSelected = selectedStep === idx
          const IconComp = st.icon

          let badgeColor = 'bg-stone-50 text-stone-400 border-stone-200'
          if (isDone) badgeColor = 'bg-emerald-50 text-emerald-600 border-emerald-300'
          if (isCurrent) badgeColor = 'bg-emerald-600 text-white border-emerald-600 shadow-sm ring-2 ring-emerald-200'

          return (
            <button
              key={st.id}
              type="button"
              onClick={() => setSelectedStep(idx)}
              className={`flex flex-col items-center text-center p-2 rounded-xl transition-all border ${
                isSelected
                  ? 'border-emerald-500 bg-emerald-50/40 shadow-xs'
                  : 'border-transparent hover:bg-stone-50'
              }`}
              title={`Tap to view details for ${st.title}`}
            >
              <div
                className={`w-8 h-8 rounded-full border flex items-center justify-center mb-1.5 transition-transform duration-150 ${
                  isSelected ? 'scale-110' : ''
                } ${badgeColor}`}
              >
                <IconComp size={15} />
              </div>
              <span className={`text-[11px] font-bold leading-tight line-clamp-1 ${
                isCurrent ? 'text-emerald-800' : isDone ? 'text-stone-800' : 'text-stone-400'
              }`}>
                {st.title}
              </span>
              <span className="text-[10px] text-stone-400 font-medium leading-tight mt-0.5 line-clamp-1">
                {st.subtitle}
              </span>
            </button>
          )
        })}
      </div>

      {/* Live Interactive Queue Position Avatars Strip */}
      {status === 'waiting' && (
        <div className="bg-stone-50 rounded-xl p-3 border border-stone-200/80 mb-3">
          <div className="flex items-center justify-between text-[11px] text-stone-500 font-semibold mb-2">
            <span>Visual Line to Chamber</span>
            <span className="text-stone-400 font-normal">Tap avatar to view</span>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto py-1 scrollbar-none">
            {/* Patients ahead (Max 4 displayed) */}
            {peopleAhead > 0 && Array.from({ length: Math.min(peopleAhead, 4) }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-stone-200 text-[11px] text-stone-600 font-medium shrink-0 shadow-2xs"
                title={`Patient #${i + 1} currently ahead in queue`}
              >
                <User size={12} className="text-stone-400" />
                <span>Ahead ({peopleAhead - i})</span>
              </div>
            ))}

            {peopleAhead > 4 && (
              <div className="px-2 py-1.5 rounded-lg bg-stone-100 text-[10px] text-stone-500 font-semibold shrink-0">
                +{peopleAhead - 4} more
              </div>
            )}

            {/* Current Patient Avatar (Highlighted) */}
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-bold shrink-0 shadow-sm ring-2 ring-emerald-300 animate-pulse">
              <span className="w-2 h-2 rounded-full bg-white" />
              <span>YOU ({formattedToken})</span>
            </div>

            {/* Target Chamber Room */}
            <ChevronRight size={14} className="text-stone-300 shrink-0" />
            <div className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-[11px] text-blue-800 font-bold shrink-0">
              <DoorOpen size={13} />
              <span>{calledChamber || 'Chamber'}</span>
            </div>
          </div>
        </div>
      )}

      {/* Selected Step Deep-Dive Card (Interactive Accordion) */}
      <div className="rounded-xl bg-emerald-50/60 border border-emerald-200/80 p-3.5 text-xs text-stone-700">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-1.5 font-bold text-emerald-900 text-[13px]">
            <Info size={14} className="text-emerald-700" />
            <span>Step {activeStepData.id + 1}: {activeStepData.title}</span>
          </div>
          {currentStep === selectedStep && (
            <span className="text-[10px] uppercase font-extrabold tracking-wider bg-emerald-200/80 text-emerald-900 px-2 py-0.5 rounded-md">
              Current Stage
            </span>
          )}
        </div>

        <p className="text-stone-600 text-[12px] leading-relaxed mt-1 mb-2">
          {activeStepData.description}
        </p>

        <div className="flex items-start gap-2 bg-white/90 p-2.5 rounded-lg border border-emerald-100 text-[11px] text-emerald-800 font-medium">
          <span className="text-sm">💡</span>
          <div className="leading-snug">{activeStepData.tip}</div>
        </div>
      </div>
    </div>
  )
}

