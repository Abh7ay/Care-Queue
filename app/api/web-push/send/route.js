import { NextResponse } from 'next/server'
import webpush from 'web-push'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { db } from '../../../../lib/firebase'
import { doc, setDoc, serverTimestamp } from 'firebase/firestore'

const PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
)

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || ''

const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || ''

const VAPID_SUBJECT =
  process.env.VAPID_SUBJECT ||
  'mailto:admin@example.com'

let vapidConfigured = false
if (VAPID_PRIVATE_KEY && VAPID_PUBLIC_KEY) {
  try {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)
    vapidConfigured = true
  } catch (err) {
    console.warn('VAPID setup notice:', err.message)
  }
} else {
  console.warn('Web Push disabled: VAPID_PRIVATE_KEY environment variable is not set.')
}

async function verifyClinicalStaffToken(request) {
  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token || !PROJECT_ID) {
    return { authorized: false, status: 401, error: 'Unauthorized: Missing authentication token.' }
  }

  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID
    })
    if (!payload.sub) {
      return { authorized: false, status: 401, error: 'Unauthorized: Invalid token.' }
    }

    if (payload.role === 'admin' || payload.admin === true) {
      return { authorized: true, uid: payload.sub, role: 'admin', profileClinicId: null, idToken: token }
    }

    const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/profiles/${encodeURIComponent(payload.sub)}`
    const profileRes = await fetch(firestoreUrl, {
      headers: { Authorization: `Bearer ${token}` }
    })
    if (!profileRes.ok) {
      return { authorized: false, status: 403, error: 'Forbidden: Clinical staff privileges required.' }
    }
    const profileDoc = await profileRes.json()
    const role = profileDoc?.fields?.role?.stringValue
    const profileClinicId = profileDoc?.fields?.clinicId?.stringValue || null
    if (!['doctor', 'staff', 'admin'].includes(role)) {
      return { authorized: false, status: 403, error: 'Forbidden: Only clinic staff or doctors can dispatch push alerts.' }
    }
    return { authorized: true, uid: payload.sub, role, profileClinicId, idToken: token }
  } catch {
    return { authorized: false, status: 401, error: 'Unauthorized: Invalid or expired authentication token.' }
  }
}

async function verifyClinicAuthorization(authCheck, clinicId) {
  if (!clinicId || typeof clinicId !== 'string') return false
  if (authCheck.role === 'admin') return true
  if (authCheck.profileClinicId && authCheck.profileClinicId === clinicId) return true
  if (!PROJECT_ID || !authCheck.idToken) return false

  const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`
  const headers = { Authorization: `Bearer ${authCheck.idToken}` }

  try {
    const clinicRes = await fetch(`${baseDocsUrl}/clinics/${encodeURIComponent(clinicId)}`, { headers })
    if (clinicRes.ok) {
      const clinicDoc = await clinicRes.json()
      const fields = clinicDoc?.fields || {}
      if (
        fields.doctorId?.stringValue === authCheck.uid ||
        fields.doctor_id?.stringValue === authCheck.uid ||
        Boolean(fields.activeChambers?.mapValue?.fields?.[authCheck.uid])
      ) {
        return true
      }
    }
  } catch {}

  try {
    const staffId = `${clinicId}_${authCheck.uid}`
    const staffRes = await fetch(`${baseDocsUrl}/clinic_staff/${encodeURIComponent(staffId)}`, { headers })
    if (staffRes.ok) return true
  } catch {}

  return false
}

async function queryPushSubscriptionsWithToken({ idToken, clinicId, queueEntryId, tokenNumber, patientId }) {
  if (!PROJECT_ID || !idToken || !clinicId) return []

  const filters = [
    {
      fieldFilter: {
        field: { fieldPath: 'clinicId' },
        op: 'EQUAL',
        value: { stringValue: String(clinicId) }
      }
    }
  ]

  if (queueEntryId) {
    filters.push({
      fieldFilter: {
        field: { fieldPath: 'queueEntryId' },
        op: 'EQUAL',
        value: { stringValue: String(queueEntryId) }
      }
    })
  } else if (tokenNumber !== undefined && tokenNumber !== null && !Number.isNaN(Number(tokenNumber))) {
    filters.push({
      fieldFilter: {
        field: { fieldPath: 'tokenNumber' },
        op: 'EQUAL',
        value: { integerValue: String(Math.trunc(Number(tokenNumber))) }
      }
    })
  } else if (patientId) {
    filters.push({
      fieldFilter: {
        field: { fieldPath: 'patientId' },
        op: 'EQUAL',
        value: { stringValue: String(patientId) }
      }
    })
  }

  const whereClause =
    filters.length === 1
      ? filters[0]
      : { compositeFilter: { op: 'AND', filters } }

  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'push_subscriptions' }],
          where: whereClause
        }
      })
    }
  )

  if (!res.ok) {
    throw new Error(`Firestore REST runQuery failed (${res.status})`)
  }

  const rows = await res.json()
  if (!Array.isArray(rows)) return []

  const results = []
  for (const row of rows) {
    const docData = row?.document
    const fields = docData?.fields
    const endpoint = fields?.endpoint?.stringValue
    const keyFields = fields?.keys?.mapValue?.fields
    const authKey = keyFields?.auth?.stringValue
    const p256dhKey = keyFields?.p256dh?.stringValue

    if (docData?.name && endpoint && authKey && p256dhKey) {
      results.push({
        docName: docData.name,
        subscription: {
          endpoint,
          keys: {
            auth: authKey,
            p256dh: p256dhKey
          }
        }
      })
    }
  }
  return results
}

// In-memory subscription cache as high-speed fallback
const memorySubscriptions = new Map()

// IP rate limiting to prevent notification spam (30 dispatches/min per IP)
const pushRateLimitMap = new Map()
const PUSH_RATE_LIMIT_WINDOW_MS = 60 * 1000
const MAX_PUSH_REQUESTS_PER_IP = 30

function isPushRateLimited(ip) {
  const now = Date.now()
  const record = pushRateLimitMap.get(ip) || { count: 0, resetAt: now + PUSH_RATE_LIMIT_WINDOW_MS }
  if (now > record.resetAt) {
    record.count = 1
    record.resetAt = now + PUSH_RATE_LIMIT_WINDOW_MS
    pushRateLimitMap.set(ip, record)
    return false
  }
  record.count++
  pushRateLimitMap.set(ip, record)
  if (pushRateLimitMap.size > 2000) {
    for (const [k, v] of pushRateLimitMap.entries()) {
      if (now > v.resetAt) pushRateLimitMap.delete(k)
    }
  }
  return record.count > MAX_PUSH_REQUESTS_PER_IP
}

function checkSameOrigin(request) {
  const origin = request.headers.get('origin')
  const host = request.headers.get('host')
  if (!origin || !host) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function sanitizeSafeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '/'
  const trimmed = rawUrl.trim()
  if (trimmed.startsWith('/')) return trimmed.slice(0, 300)
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 300)
    }
  } catch {}
  return '/'
}

function isValidPushEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'string') return false
  try {
    const parsed = new URL(endpoint)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * PUT: Register or update a device's push subscription
 */
export async function PUT(request) {
  try {
    if (!checkSameOrigin(request)) {
      return NextResponse.json({ error: 'Forbidden: Cross-site request rejected.' }, { status: 403 })
    }

    const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1'
    if (isPushRateLimited(clientIp)) {
      return NextResponse.json({ error: 'Rate limit exceeded. Please wait 1 minute.' }, { status: 429 })
    }

    const data = await request.json().catch(() => null)
    if (!data || typeof data !== 'object') {
      return NextResponse.json({ error: 'Malformed JSON payload.' }, { status: 400 })
    }
    const { subscription, clinicId, queueEntryId, tokenNumber, patientId, patientPhone } = data

    if (
      !subscription ||
      !isValidPushEndpoint(subscription.endpoint) ||
      typeof subscription.keys?.auth !== 'string' ||
      !subscription.keys.auth ||
      typeof subscription.keys?.p256dh !== 'string' ||
      !subscription.keys.p256dh
    ) {
      return NextResponse.json({ error: 'Valid HTTPS push subscription and encryption keys required.' }, { status: 400 })
    }

    if (memorySubscriptions.size > 5000) {
      const oldestKey = memorySubscriptions.keys().next().value
      if (oldestKey) memorySubscriptions.delete(oldestKey)
    }

    const key = subscription.endpoint
    memorySubscriptions.set(key, {
      subscription,
      clinicId,
      queueEntryId,
      tokenNumber,
      patientId,
      patientPhone,
      updatedAt: Date.now()
    })

    if (db && clinicId) {
      try {
        const endpointHash = Buffer.from(subscription.endpoint).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40)
        const subDocRef = doc(db, 'push_subscriptions', `${clinicId}_${endpointHash}`)

        await setDoc(subDocRef, {
          clinicId,
          queueEntryId: queueEntryId || null,
          tokenNumber: tokenNumber || null,
          patientId: patientId || null,
          patientPhone: patientPhone || null,
          endpoint: subscription.endpoint,
          keys: subscription.keys,
          updatedAt: serverTimestamp()
        }, { merge: true })
      } catch (err) {
        console.warn('Firestore subscription write notice:', err.message)
      }
    }

    return NextResponse.json({ success: true, message: 'Push subscription registered.' })
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

/**
 * POST: Send a Web Push notification to subscribed patient(s)
 */
export async function POST(request) {
  try {
    if (!vapidConfigured) {
      return NextResponse.json(
        { error: 'Web Push service is not configured on the server (VAPID keys missing).' },
        { status: 503 }
      )
    }

    if (!checkSameOrigin(request)) {
      return NextResponse.json({ error: 'Forbidden: Cross-site request rejected.' }, { status: 403 })
    }

    const authCheck = await verifyClinicalStaffToken(request)
    if (!authCheck.authorized) {
      return NextResponse.json({ error: authCheck.error }, { status: authCheck.status })
    }

    const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1'
    if (isPushRateLimited(clientIp)) {
      return NextResponse.json({ error: 'Rate limit exceeded. Please wait 1 minute.' }, { status: 429 })
    }

    const payload = await request.json().catch(() => null)
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Malformed JSON payload.' }, { status: 400 })
    }
    const {
      clinicId,
      queueEntryId,
      tokenNumber,
      patientId,
      title,
      body,
      url,
      tag,
      directSubscription
    } = payload

    const cleanClinicId = typeof clinicId === 'string' ? clinicId.trim() : ''
    if (!cleanClinicId) {
      return NextResponse.json({ error: 'clinicId is required to dispatch notifications.' }, { status: 400 })
    }

    const isClinicAuthorized = await verifyClinicAuthorization(authCheck, cleanClinicId)
    if (!isClinicAuthorized) {
      return NextResponse.json(
        { error: 'Forbidden: You are not authorized to dispatch push alerts for this clinic.' },
        { status: 403 }
      )
    }

    const targets = []

    // 1. Direct subscription passed in payload (validate HTTPS endpoint to avoid SSRF)
    if (
      directSubscription &&
      isValidPushEndpoint(directSubscription.endpoint) &&
      typeof directSubscription.keys?.auth === 'string' &&
      typeof directSubscription.keys?.p256dh === 'string'
    ) {
      targets.push({ subscription: directSubscription })
    }

    // 2. Query Firestore via REST using the caller's verified Firebase ID token
    try {
      const firestoreTargets = await queryPushSubscriptionsWithToken({
        idToken: authCheck.idToken,
        clinicId: cleanClinicId,
        queueEntryId,
        tokenNumber,
        patientId
      })
      targets.push(...firestoreTargets)
    } catch (err) {
      console.warn('Firestore query subscriptions notice:', err.message)
    }

    // 3. Fallback to memory cache matching
    if (targets.length === 0) {
      for (const [, item] of memorySubscriptions.entries()) {
        if (item.clinicId !== cleanClinicId) continue
        const isBroadcast = !queueEntryId && (tokenNumber === undefined || tokenNumber === null) && !patientId
        const matchEntry = queueEntryId && item.queueEntryId === queueEntryId
        const matchToken =
          tokenNumber !== undefined &&
          tokenNumber !== null &&
          !Number.isNaN(Number(tokenNumber)) &&
          Number(item.tokenNumber) === Number(tokenNumber)
        const matchPatient = patientId && item.patientId === patientId

        if (isBroadcast || matchEntry || matchToken || matchPatient) {
          targets.push({ subscription: item.subscription })
        }
      }
    }

    if (targets.length === 0) {
      return NextResponse.json({
        success: true,
        sentCount: 0,
        message: 'No active push subscriptions found for this recipient.'
      })
    }

    const safeTitle = String(title || '🔔 CareQueue Notification').replace(/[\x00-\x1F\x7F]/g, '').slice(0, 160)
    const safeBody = String(body || 'You have an update on your doctor visit.').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').slice(0, 500)
    const safeTag = String(tag || 'carequeue-update').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) || 'carequeue-update'

    const pushData = JSON.stringify({
      title: safeTitle,
      body: safeBody,
      url: sanitizeSafeUrl(url),
      tag: safeTag,
      tokenNumber: tokenNumber || null,
      timestamp: Date.now()
    })

    let sentCount = 0
    let failedCount = 0

    // Send push to all matched target subscriptions concurrently
    await Promise.all(
      targets.map(async target => {
        try {
          await webpush.sendNotification(target.subscription, pushData)
          sentCount++
        } catch (pushErr) {
          failedCount++
          // If subscription is expired (404 or 410 Gone), remove it via authenticated REST call
          if (pushErr.statusCode === 410 || pushErr.statusCode === 404) {
            if (target.docName && authCheck.idToken) {
              try {
                await fetch(`https://firestore.googleapis.com/v1/${target.docName}`, {
                  method: 'DELETE',
                  headers: { Authorization: `Bearer ${authCheck.idToken}` }
                })
              } catch {}
            }
            if (target.subscription?.endpoint) {
              memorySubscriptions.delete(target.subscription.endpoint)
            }
          }
        }
      })
    )

    return NextResponse.json({
      success: true,
      sentCount,
      failedCount,
      message: `Delivered web push to ${sentCount} device(s).`
    })
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

