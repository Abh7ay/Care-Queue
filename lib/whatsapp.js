import { auth } from './firebase'
import { formatTokenDisplay } from './departments'

const publicAppUrl = (
  process.env.NEXT_PUBLIC_APP_URL || (typeof window !== 'undefined' ? window.location.origin : '')
).replace(/\/$/, '')

/**
 * Normalizes phone numbers to international WhatsApp format.
 * If 10 digits without country code, defaults to India (+91).
 */
export function formatWhatsAppPhone(phone) {
  if (!phone) return ''
  let digits = String(phone).replace(/[^0-9]/g, '')
  if (!digits) return ''

  if (digits.startsWith('00')) {
    digits = digits.slice(2)
  }
  if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1)
  }
  if (digits.length === 10) {
    return `91${digits}`
  }
  return digits
}

/**
 * Encodes a text message into a wa.me URL
 */
export function buildWhatsAppLink(phone, message) {
  const cleanPhone = formatWhatsAppPhone(phone)
  const encodedText = encodeURIComponent(message)
  return cleanPhone ? `https://wa.me/${cleanPhone}?text=${encodedText}` : `https://wa.me/?text=${encodedText}`
}

/**
 * 1. Appointment Booking Confirmation Text
 */
export function buildAppointmentConfirmationMessage({
  patientName = 'Patient',
  clinicName = 'CareQueue Clinic',
  appointmentTime,
  visitReason,
  clinicSlug,
  tokenNumber,
  departmentPrefix
}) {
  const formattedTime = appointmentTime ? new Date(appointmentTime).toLocaleString('en-IN', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }) : 'Scheduled Date & Time'

  const appUrl = publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  const liveUrl = clinicSlug ? `${appUrl}/queue/${clinicSlug}` : appUrl
  const formattedToken = tokenNumber ? formatTokenDisplay(tokenNumber, departmentPrefix) : ''

  return `🏥 *${clinicName} - Appointment Confirmation*

Hello *${patientName}*,
Your appointment has been confirmed!

📅 *Scheduled Time:* ${formattedTime}
${formattedToken ? `🎟️ *Token Number:* ${formattedToken}\n` : ''}
📍 *Live Clinic Queue Tracker:*
Track live queue progress and chamber calling:
${liveUrl}

Please arrive 10 minutes prior to your time. Thank you!`
}

export function getAppointmentConfirmationWhatsAppUrl(params) {
  const message = buildAppointmentConfirmationMessage(params)
  return buildWhatsAppLink(params.patientPhone, message)
}

/**
 * 2. Token Call / Now Serving Text
 */
export function buildTokenCalledMessage({
  patientName = 'Patient',
  tokenNumber,
  departmentPrefix,
  doctorName = 'Doctor',
  roomNumber = 'Chamber 1',
  clinicName = 'CareQueue Clinic'
}) {
  const formattedToken = formatTokenDisplay(tokenNumber, departmentPrefix)
  return `🔔 *NOW CALLING: Token #${formattedToken}*

Hello *${patientName}*,
It is now your turn for consultation!

👨‍⚕️ *Consultant:* ${doctorName}
🚪 *Room / Chamber:* ${roomNumber}
🏥 *Facility:* ${clinicName}

Please proceed immediately to ${roomNumber}. Thank you!`
}

export function getTokenCalledWhatsAppUrl(params) {
  const message = buildTokenCalledMessage(params)
  return buildWhatsAppLink(params.patientPhone, message)
}

/**
 * 3. Walk-in Live Pass Text
 */
export function buildLiveQueuePassMessage({
  patientName = 'Patient',
  tokenNumber,
  departmentPrefix,
  estimatedWaitMinutes,
  aheadCount,
  clinicSlug,
  clinicName = 'CareQueue Clinic',
  patientPhone
}) {
  const appUrl = publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  const queryParams = new URLSearchParams()
  if (tokenNumber) queryParams.set('token', String(tokenNumber))
  if (patientPhone) queryParams.set('phone', String(patientPhone))
  const qs = queryParams.toString() ? `?${queryParams.toString()}` : ''
  const liveUrl = clinicSlug ? `${appUrl}/queue/${clinicSlug}${qs}` : appUrl
  const formattedToken = formatTokenDisplay(tokenNumber, departmentPrefix)

  return `🎟️ *Your Token: ${formattedToken} - ${clinicName}*

Hello *${patientName}*,
You have been checked in successfully!

🔢 *Token Number:* ${formattedToken}
👥 *Patients Ahead:* ${aheadCount ?? 0}
⏳ *Estimated Wait:* ~${estimatedWaitMinutes ?? 15} minutes

📲 *View Your Live Mobile Pass:*
${liveUrl}

You will receive a notification when it is your turn!`
}

export function getLiveQueuePassWhatsAppUrl(params) {
  const message = buildLiveQueuePassMessage(params)
  return buildWhatsAppLink(params.patientPhone, message)
}

/**
 * 3b. Proactive 2-Patients-Away Reminder Text
 */
export function buildProximityReminderMessage({
  patientName = 'Patient',
  tokenNumber,
  departmentPrefix,
  departmentName,
  peopleAhead = 2,
  estimatedWaitMinutes,
  roomNumber,
  clinicName = 'CareQueue Clinic',
  clinicSlug,
  patientPhone
}) {
  const appUrl = publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  const queryParams = new URLSearchParams()
  if (tokenNumber) queryParams.set('token', String(tokenNumber))
  if (patientPhone) queryParams.set('phone', String(patientPhone))
  const qs = queryParams.toString() ? `?${queryParams.toString()}` : ''
  const liveUrl = clinicSlug ? `${appUrl}/queue/${clinicSlug}${qs}` : appUrl
  const formattedToken = formatTokenDisplay(tokenNumber, departmentPrefix)
  const aheadLabel = peopleAhead === 1 ? 'Only 1 patient is ahead of you' : `Only ${peopleAhead} patients are ahead of you`

  return `⏳ *Almost Your Turn: Token #${formattedToken} - ${clinicName}*

Hello *${patientName}*,
${aheadLabel}${departmentName ? ` in *${departmentName}*` : ''}!

${roomNumber ? `🚪 *Waiting Area:* Outside ${roomNumber}\n` : ''}${estimatedWaitMinutes ? `⏱️ *Estimated Wait:* ~${estimatedWaitMinutes} mins\n` : ''}Please head toward the waiting area now so you don't miss your call.

📲 *Live Pass:* ${liveUrl}`
}

export function getProximityReminderWhatsAppUrl(params) {
  const message = buildProximityReminderMessage(params)
  return buildWhatsAppLink(params.patientPhone, message)
}

// Backward-compatible aliases
export const getTokenCallWhatsAppUrl = getTokenCalledWhatsAppUrl
export const getLiveQueueTrackerWhatsAppUrl = getLiveQueuePassWhatsAppUrl

/**
 * 4. Appointment Reminder Text
 */
export function buildAppointmentReminderMessage({
  patientName = 'Patient',
  clinicName = 'CareQueue Clinic',
  appointmentTime,
  clinicSlug
}) {
  const formattedTime = appointmentTime ? new Date(appointmentTime).toLocaleString('en-IN', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }) : 'Today'

  const appUrl = publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  const trackerUrl = clinicSlug ? `${appUrl}/queue/${clinicSlug}` : appUrl

  return `⏰ *Appointment Reminder - ${clinicName}*

Hello *${patientName}*,
This is a gentle reminder for your upcoming consultation:

📅 *Time:* ${formattedTime}
🏥 *Clinic:* ${clinicName}

📲 *Check live clinic status before heading over:*
${trackerUrl}

See you soon!`
}

export function getAppointmentReminderWhatsAppUrl(params) {
  const message = buildAppointmentReminderMessage(params)
  return buildWhatsAppLink(params.patientPhone, message)
}

/**
 * SILENT AUTOMATION DISPATCHER
 * Attempts to deliver message via local background bridge.
 * If bridge is connected -> sends silently in background (returns { success: true, automated: true })
 * If bridge is offline -> returns { success: false, fallbackUrl: 'https://wa.me/...' }
 */
export async function dispatchAutomatedWhatsApp({ phone, message, fallbackUrl }) {
  if (!phone || !message) {
    return { success: false, error: 'Phone or message missing' }
  }

  const generatedFallback = fallbackUrl || buildWhatsAppLink(phone, message)

  try {
    const headers = { 'Content-Type': 'application/json' }
    if (auth?.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken()
        if (idToken) headers.Authorization = `Bearer ${idToken}`
      } catch {}
    }

    const res = await fetch('/api/whatsapp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'send', phone, message })
    })

    const data = await res.json()
    if (res.ok && data.success) {
      return {
        success: true,
        automated: true,
        recipient: data.recipient,
        messageId: data.messageId
      }
    }

    return {
      success: false,
      automated: false,
      fallbackUrl: generatedFallback,
      error: data.error || 'Bridge not connected'
    }
  } catch (err) {
    return {
      success: false,
      automated: false,
      fallbackUrl: generatedFallback,
      error: err.message
    }
  }
}

/**
 * Checks WhatsApp bridge connection status & QR code
 */
export async function checkWhatsAppBridgeStatus() {
  try {
    const res = await fetch('/api/whatsapp', { cache: 'no-store' })
    if (!res.ok) {
      return { connected: false, bridgeRunning: false }
    }
    return await res.json()
  } catch (err) {
    return { connected: false, bridgeRunning: false, error: err.message }
  }
}

/**
 * Disconnects current WhatsApp session from bridge
 */
export async function disconnectWhatsAppBridge() {
  try {
    const res = await fetch('/api/whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'disconnect' })
    })
    return await res.json()
  } catch (err) {
    return { error: err.message }
  }
}
