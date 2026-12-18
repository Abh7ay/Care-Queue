'use client'

import React, { useState, useEffect } from 'react'
import {
  isPushNotificationSupported,
  getNotificationPermission,
  subscribeUserToPush
} from '../../lib/webpush'
import { Bell, BellRing, Check, ShieldCheck, AlertCircle } from 'lucide-react'

export default function PushNotificationPrompt({
  clinicId,
  queueEntryId,
  tokenNumber,
  patientId,
  patientPhone
}) {
  const [supported, setSupported] = useState(false)
  const [permission, setPermission] = useState('default')
  const [loading, setLoading] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')

  useEffect(() => {
    const isSupp = isPushNotificationSupported()
    setSupported(isSupp)
    if (isSupp) {
      setPermission(getNotificationPermission())
    }
  }, [])

  if (!supported) return null

  const handleEnableNotifications = async () => {
    setLoading(true)
    setStatusMessage('')
    try {
      await subscribeUserToPush({
        clinicId,
        queueEntryId,
        tokenNumber,
        patientId,
        patientPhone
      })
      setPermission('granted')
      setStatusMessage('Lock-screen notifications activated!')
    } catch (err) {
      setPermission(getNotificationPermission())
      setStatusMessage(err.message || 'Could not enable notifications.')
    } finally {
      setLoading(false)
    }
  }

  const hasVibrate = typeof navigator !== 'undefined' && 'vibrate' in navigator

  const testHapticVibration = () => {
    if (hasVibrate) {
      try {
        navigator.vibrate([350, 140, 350, 140, 500])
      } catch {}
    }
  }

  if (permission === 'granted') {
    return (
      <div style={{
        background: '#ecfdf5',
        border: '1px solid #a7f3d0',
        borderRadius: 12,
        padding: '10px 14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        marginBottom: 16
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShieldCheck size={18} style={{ color: '#059669', flexShrink: 0 }} />
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#064e3b' }}>
              📳 Silent Pocket Haptic Alert Active
            </div>
            <div style={{ fontSize: 10, color: '#047857' }}>
              Your phone will gently vibrate in your pocket when called (100% silent, no ringtone).
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {hasVibrate && (
            <button
              type="button"
              onClick={testHapticVibration}
              style={{
                background: '#ffffff',
                color: '#047857',
                border: '1px solid #a7f3d0',
                borderRadius: 8,
                padding: '3px 8px',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer'
              }}
              title="Test the gentle triple pocket vibration"
            >
              Test Buzz
            </button>
          )}
          <span style={{
            background: '#059669',
            color: '#ffffff',
            fontSize: 10,
            fontWeight: 700,
            padding: '3px 8px',
            borderRadius: 12,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4
          }}>
            <Check size={11} /> ON
          </span>
        </div>
      </div>
    )
  }

  if (permission === 'denied') {
    return (
      <div style={{
        background: '#fef2f2',
        border: '1px solid #fecaca',
        borderRadius: 12,
        padding: '10px 14px',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        marginBottom: 16
      }}>
        <AlertCircle size={18} style={{ color: '#dc2626', flexShrink: 0 }} />
        <div style={{ fontSize: 11, color: '#991b1b' }}>
          <strong>Notifications are blocked in your browser:</strong> Tap the padlock icon in your browser URL bar and change Notifications to <em>Allow</em> to receive lock-screen call alerts.
        </div>
      </div>
    )
  }

  return (
    <div style={{
      background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',
      border: '1.5px solid #86efac',
      borderRadius: 14,
      padding: '14px 16px',
      marginBottom: 18,
      boxShadow: '0 2px 8px rgba(5, 150, 105, 0.08)'
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <div style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            background: '#059669',
            color: '#ffffff',
            display: 'grid',
            placeItems: 'center',
            flexShrink: 0,
            boxShadow: '0 2px 6px rgba(5, 150, 105, 0.3)'
          }}>
            <BellRing size={18} />
          </div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, color: '#064e3b' }}>
              📳 Enable Silent Pocket Haptic Alerts
            </div>
            <p style={{ margin: '2px 0 0', fontSize: 11, color: '#047857', lineHeight: 1.4 }}>
              Get a gentle triple-buzz vibration pulse in your pocket when the doctor calls you. <strong>100% Free, Silent &amp; Private</strong> (Zero irritating ringtones or app download required).
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleEnableNotifications}
          disabled={loading}
          style={{
            background: '#059669',
            color: '#ffffff',
            border: 'none',
            borderRadius: 8,
            padding: '8px 14px',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            boxShadow: '0 2px 6px rgba(5, 150, 105, 0.25)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            flexShrink: 0
          }}
        >
          <Bell size={13} />
          {loading ? 'Enabling...' : 'Enable Haptic Alerts'}
        </button>
      </div>

      {statusMessage && (
        <div style={{ marginTop: 8, fontSize: 11, color: '#065f46', fontWeight: 600 }}>
          {statusMessage}
        </div>
      )}
    </div>
  )
}

