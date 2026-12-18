import { NextResponse } from 'next/server'
import { createRemoteJWKSet, jwtVerify } from 'jose'

const BRIDGE_URL = process.env.WHATSAPP_BRIDGE_URL || 'http://localhost:3005'
const BRIDGE_SECRET = (process.env.WHATSAPP_BRIDGE_SECRET || '').trim()
const MIN_BRIDGE_SECRET_LENGTH = 24
const PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID

function isBridgeSecretConfigured() {
  return Boolean(
    BRIDGE_SECRET &&
    BRIDGE_SECRET.length >= MIN_BRIDGE_SECRET_LENGTH &&
    !BRIDGE_SECRET.startsWith('replace-with-')
  )
}
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
)

async function isVerifiedAdminSession(req) {
  const secret = process.env.JWT_SECRET
  const sessionCookie = req.cookies.get('admin_session')?.value
  if (!secret || !sessionCookie) return false
  try {
    const { payload } = await jwtVerify(sessionCookie, new TextEncoder().encode(secret))
    return !payload.role || payload.role === 'admin'
  } catch {
    return false
  }
}

async function isVerifiedUserOrAdmin(req) {
  if (await isVerifiedAdminSession(req)) return true
  const authHeader = req.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token || !PROJECT_ID) return false
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID
    })
    return Boolean(payload.sub)
  } catch {
    return false
  }
}

// Rate limiting: 10 requests per minute per IP
const ipRateLimitMap = new Map()
const IP_RATE_LIMIT_WINDOW_MS = 60 * 1000
const MAX_REQUESTS_PER_IP = 10

// Anti-harassment rate limiting: max 3 messages per recipient phone number within 2 minutes
const phoneRateLimitMap = new Map()
const PHONE_RATE_LIMIT_WINDOW_MS = 2 * 60 * 1000
const MAX_REQUESTS_PER_PHONE = 3

function isIpRateLimited(ip) {
  const now = Date.now()
  const record = ipRateLimitMap.get(ip) || { count: 0, resetAt: now + IP_RATE_LIMIT_WINDOW_MS }

  if (now > record.resetAt) {
    record.count = 1
    record.resetAt = now + IP_RATE_LIMIT_WINDOW_MS
    ipRateLimitMap.set(ip, record)
    return false
  }

  record.count++
  ipRateLimitMap.set(ip, record)

  // Periodically clean up stale entries
  if (ipRateLimitMap.size > 2000) {
    for (const [key, val] of ipRateLimitMap.entries()) {
      if (now > val.resetAt) ipRateLimitMap.delete(key)
    }
  }

  return record.count > MAX_REQUESTS_PER_IP
}

function isPhoneRateLimited(cleanDigits) {
  const now = Date.now()
  const record = phoneRateLimitMap.get(cleanDigits) || { count: 0, resetAt: now + PHONE_RATE_LIMIT_WINDOW_MS }

  if (now > record.resetAt) {
    record.count = 1
    record.resetAt = now + PHONE_RATE_LIMIT_WINDOW_MS
    phoneRateLimitMap.set(cleanDigits, record)
    return false
  }

  record.count++
  phoneRateLimitMap.set(cleanDigits, record)

  if (phoneRateLimitMap.size > 3000) {
    for (const [key, val] of phoneRateLimitMap.entries()) {
      if (now > val.resetAt) phoneRateLimitMap.delete(key)
    }
  }

  return record.count > MAX_REQUESTS_PER_PHONE
}

function validatePhoneNumber(rawPhone) {
  if (!rawPhone || typeof rawPhone !== 'string') return { valid: false, reason: 'Phone number is required.' }
  const digits = rawPhone.replace(/[^0-9]/g, '')

  if (digits.length < 8 || digits.length > 15) {
    return { valid: false, reason: 'Invalid phone length: Must be between 8 and 15 digits (E.164 standard).' }
  }

  // Reject dummy/troll numbers: all identical digits (e.g. 0000000000, 9999999999)
  if (/^(\d)\1+$/.test(digits)) {
    return { valid: false, reason: 'Invalid phone number: Repeated sequence rejected.' }
  }

  // Reject sequential patterns (e.g. 1234567890)
  if ('0123456789012345'.includes(digits) || '9876543210987654'.includes(digits)) {
    return { valid: false, reason: 'Invalid phone number: Sequential sequence rejected.' }
  }

  return { valid: true, cleanDigits: digits }
}

function sanitizeAndValidateMessage(rawMessage) {
  if (!rawMessage || typeof rawMessage !== 'string') {
    return { valid: false, reason: 'Message text is required.' }
  }

  // Strip non-printable / control characters except standard whitespace (newlines, tabs)
  const cleaned = rawMessage.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim()

  if (cleaned.length === 0) {
    return { valid: false, reason: 'Message cannot be empty.' }
  }

  if (cleaned.length > 1200) {
    return { valid: false, reason: 'Message exceeds maximum clinical notification length (1200 characters).' }
  }

  return { valid: true, sanitized: cleaned }
}

function getBridgeHeaders() {
  const headers = { 'Content-Type': 'application/json' }
  if (BRIDGE_SECRET) {
    headers['x-bridge-token'] = BRIDGE_SECRET
  }
  return headers
}

function checkOrigin(req) {
  const origin = req.headers.get('origin')
  const host = req.headers.get('host')
  if (!origin || !host) return true // Allow non-browser server-side or curl calls

  try {
    const originHost = new URL(origin).host
    return originHost === host
  } catch {
    return false
  }
}

/**
 * GET /api/whatsapp
 * Returns bridge connection state.
 * Detailed session metadata (qrCodeDataUrl, phone, name, metrics, errors)
 * is ONLY returned to verified admin sessions.
 */
export async function GET(req) {
  const isAdminSession = await isVerifiedAdminSession(req)

  if (!isBridgeSecretConfigured()) {
    return NextResponse.json({
      connected: false,
      bridgeRunning: false,
      ...(isAdminSession
        ? { error: 'WhatsApp bridge secret (WHATSAPP_BRIDGE_SECRET) is not configured on the server.' }
        : {})
    })
  }

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 1800)

    const res = await fetch(`${BRIDGE_URL}/status`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: getBridgeHeaders()
    })
    clearTimeout(timeoutId)

    if (!res.ok) {
      return NextResponse.json({
        connected: false,
        bridgeRunning: true,
        ...(isAdminSession ? { error: `Bridge returned status ${res.status}` } : {})
      })
    }

    const data = await res.json()

    if (!isAdminSession) {
      return NextResponse.json({
        connected: Boolean(data.connected),
        bridgeRunning: true
      })
    }

    return NextResponse.json({
      ...data,
      bridgeRunning: true
    })
  } catch (err) {
    return NextResponse.json({
      connected: false,
      bridgeRunning: false,
      ...(isAdminSession ? { error: 'WhatsApp bridge background service is not running' } : {})
    })
  }
}

/**
 * POST /api/whatsapp
 * Strict dispatch handler:
 * - CSRF origin check
 * - IP rate limiting (10/min)
 * - Recipient anti-harassment limiting (3/2min per number)
 * - Message content sanitization and size bounds
 * - E.164 phone validation
 * - Admin-only session control (disconnect)
 */
export async function POST(req) {
  try {
    // 1. CSRF Origin validation
    if (!checkOrigin(req)) {
      return NextResponse.json(
        { error: 'Forbidden: Cross-site request rejected.' },
        { status: 403 }
      )
    }

    // 2. IP-level rate limiting
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1'
    if (isIpRateLimited(clientIp)) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for this client. Please wait 1 minute.' },
        { status: 429 }
      )
    }

    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Malformed JSON payload.' }, { status: 400 })
    }

    const { action = 'send', phone, message } = body

    // 3. Admin session guard for bridge management
    if (action === 'disconnect') {
      const isAdminSession = await isVerifiedAdminSession(req)
      if (!isAdminSession) {
        return NextResponse.json(
          { error: 'Unauthorized: Admin authentication required to disconnect WhatsApp bridge.' },
          { status: 401 }
        )
      }

      if (!isBridgeSecretConfigured()) {
        return NextResponse.json(
          { error: 'WhatsApp bridge secret (WHATSAPP_BRIDGE_SECRET) is not configured.' },
          { status: 503 }
        )
      }

      const res = await fetch(`${BRIDGE_URL}/disconnect`, {
        method: 'POST',
        headers: getBridgeHeaders()
      })
      const data = await res.json()
      return NextResponse.json(data)
    }

    // 3b. Require verified Firebase user or Admin session for automated WhatsApp dispatch
    const isAuthedCaller = await isVerifiedUserOrAdmin(req)
    if (!isAuthedCaller) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid session required to dispatch automated WhatsApp alerts.' },
        { status: 401 }
      )
    }

    if (!isBridgeSecretConfigured()) {
      return NextResponse.json(
        {
          error: 'WhatsApp bridge secret (WHATSAPP_BRIDGE_SECRET) is not configured.',
          fallback: true
        },
        { status: 503 }
      )
    }

    // 4. Strict phone number validation
    const phoneCheck = validatePhoneNumber(phone)
    if (!phoneCheck.valid) {
      return NextResponse.json({ error: phoneCheck.reason }, { status: 400 })
    }

    // 5. Anti-harassment rate limiting per recipient phone number
    if (isPhoneRateLimited(phoneCheck.cleanDigits)) {
      return NextResponse.json(
        { error: 'Recipient rate limit reached: Max 3 notifications per recipient within 2 minutes.' },
        { status: 429 }
      )
    }

    // 6. Strict message sanitization
    const msgCheck = sanitizeAndValidateMessage(message)
    if (!msgCheck.valid) {
      return NextResponse.json({ error: msgCheck.reason }, { status: 400 })
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 4000)

    const res = await fetch(`${BRIDGE_URL}/send`, {
      method: 'POST',
      headers: getBridgeHeaders(),
      body: JSON.stringify({ phone: phoneCheck.cleanDigits, message: msgCheck.sanitized }),
      signal: controller.signal
    })
    clearTimeout(timeoutId)

    const data = await res.json()
    if (!res.ok) {
      return NextResponse.json(
        { ...data, fallback: true },
        { status: res.status }
      )
    }

    return NextResponse.json({ success: true, ...data })
  } catch (err) {
    console.error('[WhatsApp API error]:', err?.message)
    return NextResponse.json(
      {
        error: 'WhatsApp notification service is currently unavailable.',
        fallback: true
      },
      { status: 503 }
    )
  }
}


