import { NextResponse } from 'next/server'
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose'

const PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID

// Firebase's public JWKS for verifying ID tokens without the Admin SDK
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
)

// Rate limiting: 5 session exchanges per minute per IP
const sessionRateLimitMap = new Map()
const SESSION_RATE_LIMIT_WINDOW_MS = 60 * 1000
const MAX_SESSION_REQUESTS_PER_IP = 5

function isRateLimited(ip) {
  const now = Date.now()
  const record = sessionRateLimitMap.get(ip) || { count: 0, resetAt: now + SESSION_RATE_LIMIT_WINDOW_MS }
  if (now > record.resetAt) {
    record.count = 1
    record.resetAt = now + SESSION_RATE_LIMIT_WINDOW_MS
    sessionRateLimitMap.set(ip, record)
    return false
  }
  record.count++
  sessionRateLimitMap.set(ip, record)

  if (sessionRateLimitMap.size > 2000) {
    for (const [key, val] of sessionRateLimitMap.entries()) {
      if (now > val.resetAt) sessionRateLimitMap.delete(key)
    }
  }

  return record.count > MAX_SESSION_REQUESTS_PER_IP
}

function checkOrigin(req) {
  const origin = req.headers.get('origin')
  const host = req.headers.get('host')
  if (!origin || !host) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/**
 * POST /api/admin/session
 * Exchanges a verified Firebase ID token for a short-lived httpOnly session cookie.
 * This keeps the token out of localStorage and therefore out of XSS reach.
 * Validates admin status before issuing cookie.
 */
export async function POST(req) {
  try {
    // 1. CSRF Origin validation
    if (!checkOrigin(req)) {
      return NextResponse.json({ error: 'Forbidden: Cross-site request rejected' }, { status: 403 })
    }

    // 2. IP rate limiting
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1'
    if (isRateLimited(clientIp)) {
      return NextResponse.json({ error: 'Too many requests. Please wait a minute.' }, { status: 429 })
    }

    const body = await req.json().catch(() => null)
    const idToken = body?.idToken
    if (!idToken || typeof idToken !== 'string') {
      return NextResponse.json({ error: 'Missing or invalid idToken' }, { status: 400 })
    }

    const secret = process.env.JWT_SECRET
    if (!secret || !PROJECT_ID) {
      return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 })
    }

    // Verify the Firebase ID token against Firebase's own public keys
    const { payload } = await jwtVerify(idToken, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID
    })

    if (!payload.sub) {
      return NextResponse.json({ error: 'Invalid token payload' }, { status: 401 })
    }

    // 3. Verify admin role before issuing session
    let hasAdminRole = payload.role === 'admin' || payload.admin === true

    if (!hasAdminRole) {
      try {
        const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/profiles/${payload.sub}`
        const profileRes = await fetch(firestoreUrl, {
          headers: { Authorization: `Bearer ${idToken}` }
        })
        if (profileRes.ok) {
          const profileDoc = await profileRes.json()
          const role = profileDoc?.fields?.role?.stringValue
          if (role === 'admin') {
            hasAdminRole = true
          }
        }
      } catch (err) {
        console.error('[Admin Session] Profile check error:', err?.message)
      }
    }

    if (!hasAdminRole) {
      return NextResponse.json({ error: 'Forbidden: Administrator privileges required' }, { status: 403 })
    }

    // Issue our own short-lived session JWT (1 hour), signed with JWT_SECRET
    const sessionToken = await new SignJWT({
      uid: payload.sub,
      email: payload.email ?? null,
      role: 'admin'
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret))

    const response = NextResponse.json({ success: true })

    // httpOnly: not accessible to JavaScript — invisible to XSS
    // SameSite=Strict: cannot be sent in cross-site requests — mitigates CSRF
    response.cookies.set('admin_session', sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 3600, // 1 hour
      path: '/'
    })

    return response
  } catch (err) {
    console.error('[Admin Session] Token exchange failed:', err?.message)
    return NextResponse.json({ error: 'Invalid or expired Firebase token' }, { status: 401 })
  }
}

/**
 * DELETE /api/admin/session
 * Clears the admin session cookie on sign-out.
 */
export async function DELETE() {
  const response = NextResponse.json({ success: true })
  response.cookies.set('admin_session', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: 0,
    path: '/'
  })
  return response
}
