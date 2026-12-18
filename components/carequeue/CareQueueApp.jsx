'use client'

import React, { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { isFirebaseConfigured, auth } from '../../lib/firebase'
import { onAuthStateChanged, signOut as fbSignOut } from 'firebase/auth'
import { getProfile } from '../../lib/db'

import { Auth, PatientProfileCompletion, RoleError } from './Auth'
import DoctorApp from './DoctorApp'
import PatientApp from './PatientApp'
import StaffApp from './StaffApp'
import PatientMobilePass from './PatientMobilePass'
import AdminHub from '../admin/AdminHub'

// Determine current route cleanly using Next.js navigation and query params
function useRoute() {
  const pathname = usePathname() || '/'
  const [search, setSearch] = useState('')

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setSearch(window.location.search || '')
    }
  }, [pathname])

  const hasStaffParam = search.includes('staff')
  const hasDoctorParam = search.includes('doctor')
  const hasAdminParam = search.includes('admin')

  return {
    checkInSlug: pathname.match(/^\/(?:check-in|queue)\/([^/]+)/)?.[1] ?? null,
    doctorRoute: pathname === '/doctor' || pathname.startsWith('/doctor/') || hasDoctorParam,
    staffRoute: pathname === '/staff' || pathname.startsWith('/staff/') || hasStaffParam,
    adminRoute: pathname === '/admin' || pathname.startsWith('/admin/') || hasAdminParam,
  }
}

export default function App() {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(Boolean(isFirebaseConfigured))

  const { checkInSlug, doctorRoute, staffRoute, adminRoute } = useRoute()

  // Auth state hydration — hooks must be called unconditionally
  useEffect(() => {
    if (!auth) return setLoading(false)
    let isMounted = true

    const hydrateUser = async authUser => {
      try {
        if (!authUser) {
          if (isMounted) {
            setUser(null)
            setLoading(false)
          }
          return
        }
        const profile = await getProfile(authUser.uid)

        if (isMounted) {
          setUser({
            id: authUser.uid,
            uid: authUser.uid,
            email: authUser.email,
            role: profile?.role || 'patient',
            full_name: profile?.full_name || authUser.displayName || 'Patient',
            phone: profile?.phone || authUser.phoneNumber || '',
            clinicId: profile?.clinicId || null,
            staff_code: profile?.staff_code || profile?.staffCode || null
          })
          setLoading(false)
        }
      } catch (err) {
        console.error('Error hydrating user:', err)
        if (isMounted) setLoading(false)
      }
    }

    // Safety timeout: ensure app unblocks quickly even on slow network
    const safetyTimer = setTimeout(() => {
      if (isMounted) setLoading(false)
    }, 1200)

    const unsubscribe = onAuthStateChanged(auth, authUser => {
      if (isMounted) hydrateUser(authUser)
    })

    return () => {
      isMounted = false
      clearTimeout(safetyTimer)
      unsubscribe()
    }
  }, [])

  const signOut = () => {
    if (auth) fbSignOut(auth)
    setUser(null)
  }

  // Guard: Firebase not configured
  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50 p-6">
        <div className="max-w-md bg-white border border-amber-200 rounded-2xl p-8 text-center shadow-sm">
          <div className="w-12 h-12 bg-amber-50 text-amber-600 rounded-full flex items-center justify-center mx-auto mb-4 font-bold text-lg">!</div>
          <h2 className="text-stone-900 font-bold text-lg mb-2">CareQueue Firebase Setup</h2>
          <p className="text-stone-600 text-sm leading-relaxed mb-4">
            Connect your Firebase project by setting the environment variables in <code className="bg-stone-100 text-stone-800 px-1 py-0.5 rounded text-xs">.env</code>:
          </p>
          <div className="text-left bg-stone-900 text-stone-100 rounded-xl p-4 text-xs font-mono overflow-x-auto leading-relaxed">
            NEXT_PUBLIC_FIREBASE_API_KEY=...<br/>
            NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=...<br/>
            NEXT_PUBLIC_FIREBASE_PROJECT_ID=...
          </div>
          <p className="text-stone-500 text-xs mt-4">
            Free tier includes 50,000 reads/day and unlimited auth.
          </p>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-b from-stone-50 to-emerald-50/20 p-6">
        <div className="flex items-center gap-2 mb-4">
          <span className="font-extrabold text-2xl tracking-tight text-stone-900">care<span className="text-emerald-600">queue</span></span>
        </div>
        <div className="flex items-center gap-2 text-stone-500 text-xs font-medium">
          <div className="w-4 h-4 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin"></div>
          <span>Loading secure clinical workspace...</span>
        </div>
      </div>
    )
  }

  // Redirect incomplete patient profiles to profile completion
  if (user && user.role === 'patient' && (!user.full_name || user.full_name === 'New user' || !user.phone)) {
    return <PatientProfileCompletion user={user} onComplete={setUser} signOut={signOut} />
  }

  // Admin route
  if (adminRoute) {
    if (!user) return <Auth onUser={setUser} defaultRole="admin" lockRole redirectPath="/admin" />
    return user.role === 'admin'
      ? (
          <div className="min-h-screen bg-stone-50">
            <header className="flex h-16 items-center justify-between border-b border-stone-200 bg-white px-6">
              <span className="font-semibold text-lg">care<span className="text-emerald-600">queue</span> <small className="text-xs text-stone-500 font-normal">administration</small></span>
              <button onClick={signOut} className="button secondary">Sign out</button>
            </header>
            <AdminHub />
          </div>
        )
      : <RoleError signOut={signOut} />
  }

  // Doctor route
  if (doctorRoute) {
    if (!user) return <Auth onUser={setUser} defaultRole="doctor" lockRole redirectPath="/doctor" />
    const doctorSession = user.role === 'doctor' || user.role === 'admin'
    return doctorSession
      ? <DoctorApp user={user} signOut={signOut} />
      : <RoleError signOut={signOut} />
  }

  // Staff route
  if (staffRoute) {
    if (!user) return <Auth onUser={setUser} defaultRole="staff" lockRole staffMode redirectPath="/staff" />
    const staffBootstrap = user.role === 'patient' && Boolean(user.staff_code)
    const canAccessStaff = user.role === 'staff' || user.role === 'admin' || user.role === 'doctor' || staffBootstrap
    return canAccessStaff
      ? <StaffApp user={user} signOut={signOut} />
      : <RoleError signOut={signOut} />
  }

  // Public Check-in Route (QR code scan on patient's device)
  if (checkInSlug) {
    return <PatientMobilePass clinicSlug={checkInSlug} />
  }

  // Patient / auth route (default when not logged in)
  if (!user) {
    return (
      <Auth
        onUser={setUser}
        defaultRole="patient"
        redirectPath="/"
      />
    )
  }

  const role = user.role || 'patient'
  if (role === 'staff') {
    return <StaffApp user={user} signOut={signOut} />
  }
  if (role === 'admin') {
    return (
      <div className="min-h-screen bg-stone-50">
        <header className="flex h-16 items-center justify-between border-b border-stone-200 bg-white px-6">
          <span className="font-semibold text-lg">care<span className="text-emerald-600">queue</span> <small className="text-xs text-stone-500 font-normal">administration</small></span>
          <button onClick={signOut} className="button secondary">Sign out</button>
        </header>
        <AdminHub />
      </div>
    )
  }
  if (role === 'doctor') {
    return <DoctorApp user={user} signOut={signOut} />
  }
  return <PatientApp user={user} signOut={signOut} clinicSlug={checkInSlug} />
}
