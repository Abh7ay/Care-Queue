'use client'

import { useEffect, useState } from 'react'
import type React from 'react'
import { BarChart3, Building2, ChevronDown, LayoutDashboard, LogOut, Settings, ShieldAlert, Users } from 'lucide-react'
import { Toaster, toast } from 'sonner'
import { auth, db } from '../../lib/firebase'
import { signOut as firebaseSignOut, signInWithEmailAndPassword, onAuthStateChanged } from 'firebase/auth'
import { getProfile } from '../../lib/db'

type AdminUser = { email: string; role: string; fullName?: string }

export default function AdminLayoutClient({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AdminUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [expired, setExpired] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  useEffect(() => {
    let unsubscribeAuth = () => {}
    if (auth) {
      unsubscribeAuth = onAuthStateChanged(auth, async (currentUser) => {
        if (currentUser) {
          try {
            const profile = (await getProfile(currentUser.uid)) as (AdminUser & { id: string }) | null
            if (profile?.role === 'admin') {
              const adminUser: AdminUser = {
                email: currentUser.email || '',
                role: profile.role,
                fullName: profile.fullName || 'Admin'
              }
              setUser(adminUser)
              setExpired(false)
            } else {
              setUser(null)
              setExpired(true)
            }
          } catch {
            setUser(null)
            setExpired(true)
          }
        } else {
          setUser(null)
          setExpired(true)
        }
        setLoading(false)
      })
    } else {
      setLoading(false)
    }

    return () => {
      unsubscribeAuth()
    }
  }, [])

  const reauthenticate = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!auth || !db) return toast.error('Firebase is not configured.')
    try {
      const userCred = await signInWithEmailAndPassword(auth, email, password)
      const profile = (await getProfile(userCred.user.uid)) as (AdminUser & { id: string }) | null
      if (profile?.role !== 'admin') {
        await firebaseSignOut(auth)
        return toast.error('Admin access is required.')
      }
      const adminUser: AdminUser = {
        email: userCred.user.email || '',
        role: profile.role,
        fullName: profile.fullName || 'Admin'
      }
      // Exchange fresh Firebase ID token for a renewed httpOnly session cookie
      const idToken = await userCred.user.getIdToken(true)
      await fetch('/api/admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      })
      setUser(adminUser)
      setExpired(false)
      setPassword('')
      toast.success('Session renewed')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Authentication failed'
      toast.error(msg)
    }
  }

  const signOut = async () => {
    if (auth) {
      try { await firebaseSignOut(auth) } catch (err) { console.error('Sign out error', err) }
    }
    // Clear the httpOnly session cookie
    await fetch('/api/admin/session', { method: 'DELETE' }).catch(() => {})
    window.location.href = '/admin'
  }

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center bg-stone-50">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-stone-900 border-t-transparent" />
      </div>
    )
  }

  // Guard: Never render admin children or navigation to non-admins
  if (!user || user.role !== 'admin') {
    return (
      <div className="min-h-screen grid place-items-center bg-stone-950 p-6 text-stone-100">
        <form onSubmit={reauthenticate} className="w-full max-w-md rounded-3xl border border-stone-800 bg-stone-900/90 p-8 shadow-2xl backdrop-blur-md">
          <div className="mb-6">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-amber-500 flex items-center justify-center mb-3">
              <ShieldAlert size={22} />
            </div>
            <h2 className="text-xl font-bold tracking-tight">Admin Authentication Required</h2>
            <p className="mt-1 text-xs text-stone-400 leading-relaxed">
              Sign in with an authorized CareQueue Administrator account to access this management console.
            </p>
          </div>
          <label className="block text-xs font-semibold text-stone-300 mb-1.5">Email address</label>
          <input
            className="mb-4 w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-sm text-stone-100 placeholder:text-stone-600 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
            type="email"
            value={email}
            onChange={event => setEmail(event.target.value)}
            placeholder="admin@demo.local"
            required
          />
          <label className="block text-xs font-semibold text-stone-300 mb-1.5">Password</label>
          <input
            className="mb-6 w-full rounded-xl border border-stone-800 bg-stone-950 px-3.5 py-2.5 text-sm text-stone-100 placeholder:text-stone-600 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
            type="password"
            value={password}
            onChange={event => setPassword(event.target.value)}
            placeholder="••••••••••••"
            required
          />
          <button className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 py-3 text-sm font-bold text-white transition shadow-xs cursor-pointer">
            Sign In to Administration
          </button>
          <div className="mt-5 text-center">
            <a href="/" className="text-xs text-stone-500 hover:text-stone-300 transition">
              ← Return to CareQueue Home
            </a>
          </div>
        </form>
        <Toaster richColors position="top-right" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="fixed inset-x-0 top-0 z-40 border-b border-stone-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-8 px-6">
          <a href="/admin" className="font-semibold tracking-tight">care<span className="text-emerald-600">queue</span></a>
          <nav className="hidden items-center gap-5 text-sm text-stone-500 md:flex">
            <a href="/admin" className="hover:text-stone-950">Dashboard</a>
            <a href="/admin/analytics" className="hover:text-stone-950">Analytics</a>
            <a href="/admin/venues" className="hover:text-stone-950">Venues</a>
            <a href="/admin/users" className="hover:text-stone-950">Users</a>
            <a href="/admin/settings" className="hover:text-stone-950">Settings</a>
          </nav>
          <details className="relative ml-auto">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm"><LayoutDashboard size={16} /> Admin hubs <ChevronDown size={14} /></summary>
            <div className="absolute right-0 mt-2 w-48 rounded-xl border border-stone-200 bg-white p-2 shadow-xl">
              <a className="flex gap-2 rounded-lg px-3 py-2 text-sm hover:bg-stone-100" href="/admin"><LayoutDashboard size={15} /> Dashboard</a>
              <a className="flex gap-2 rounded-lg px-3 py-2 text-sm hover:bg-stone-100" href="/admin/analytics"><BarChart3 size={15} /> Analytics</a>
              <a className="flex gap-2 rounded-lg px-3 py-2 text-sm hover:bg-stone-100" href="/admin/venues"><Building2 size={15} /> Venues</a>
              <a className="flex gap-2 rounded-lg px-3 py-2 text-sm hover:bg-stone-100" href="/admin/users"><Users size={15} /> Users</a>
              <a className="flex gap-2 rounded-lg px-3 py-2 text-sm hover:bg-stone-100" href="/admin/settings"><Settings size={15} /> Settings</a>
            </div>
          </details>
          {user && <span className="hidden text-xs text-stone-500 sm:block">{user.email}</span>}
          {user && <button onClick={signOut} className="flex items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-sm text-stone-600 hover:bg-stone-100 cursor-pointer"><LogOut size={15} /> Sign out</button>}
        </div>
      </header>
      <main className="pt-16">{children}</main>
      <Toaster richColors position="top-right" />
      {expired && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-stone-950/70 p-6 backdrop-blur-md">
          <form onSubmit={reauthenticate} className="w-full max-w-md rounded-2xl border border-white/30 bg-white/95 p-7 shadow-2xl">
            <div className="mb-5">
              <ShieldAlert className="mb-3 text-amber-600" />
              <h2 className="text-xl font-semibold">Session expired</h2>
              <p className="mt-1 text-sm text-stone-500">Renew your session to continue administrative operations.</p>
            </div>
            <input className="mb-3 w-full rounded-lg border border-stone-200 px-3 py-2" type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="Email" required />
            <input className="mb-5 w-full rounded-lg border border-stone-200 px-3 py-2" type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder="Password" required />
            <button className="w-full rounded-lg bg-stone-950 px-4 py-2 text-sm font-medium text-white cursor-pointer">Renew session</button>
          </form>
        </div>
      )}
    </div>
  )
}
