import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { jwtVerify } from 'jose'

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // 1. Block directory traversal and sensitive configuration probe attempts
  if (
    pathname.includes('/.env') ||
    pathname.includes('/.git') ||
    pathname.includes('/.ds_store') ||
    /\.(env|git|svn|htaccess|bak|yml|yaml|ini|config|key|pem|cert)$/i.test(pathname)
  ) {
    return new NextResponse('Access denied', { status: 403 })
  }

  // Allow the session exchange endpoint itself (POST creates the cookie)
  if (pathname === '/api/admin/session') return NextResponse.next()

  const secret = process.env.JWT_SECRET

  // 2. Protect /api/admin/* API endpoints
  if (pathname.startsWith('/api/admin')) {
    if (!secret) {
      return NextResponse.json({ error: 'Server misconfigured: JWT_SECRET is not set' }, { status: 500 })
    }

    const sessionCookie = request.cookies.get('admin_session')?.value
    if (!sessionCookie) {
      return NextResponse.json({ error: 'Unauthorized: No active admin session' }, { status: 401 })
    }

    try {
      const { payload } = await jwtVerify(sessionCookie, new TextEncoder().encode(secret))
      if (payload.role && payload.role !== 'admin') {
        return NextResponse.json({ error: 'Forbidden: Insufficient privileges' }, { status: 403 })
      }
      return NextResponse.next()
    } catch {
      return NextResponse.json({ error: 'Session expired. Please sign in again.' }, { status: 401 })
    }
  }

  // 3. Protect /admin subpaths (/admin/users, /admin/venues, /admin/analytics, /admin/settings)
  if (pathname.startsWith('/admin/') && pathname !== '/admin') {
    const sessionCookie = request.cookies.get('admin_session')?.value

    if (!secret || !sessionCookie) {
      const url = request.nextUrl.clone()
      url.pathname = '/admin'
      url.searchParams.set('unauthorized', '1')
      return NextResponse.redirect(url)
    }

    try {
      const { payload } = await jwtVerify(sessionCookie, new TextEncoder().encode(secret))
      if (payload.role && payload.role !== 'admin') {
        const url = request.nextUrl.clone()
        url.pathname = '/admin'
        url.searchParams.set('forbidden', '1')
        return NextResponse.redirect(url)
      }
      return NextResponse.next()
    } catch {
      const url = request.nextUrl.clone()
      url.pathname = '/admin'
      url.searchParams.set('expired', '1')
      return NextResponse.redirect(url)
    }
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/api/admin/:path*',
    '/admin/:path*'
  ]
}
