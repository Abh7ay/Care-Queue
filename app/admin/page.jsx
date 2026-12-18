'use client'

import { useEffect, useState } from 'react'
import AdminHub from '../../components/admin/AdminHub'
import { auth, db } from '../../lib/firebase'
import { signInWithEmailAndPassword, signOut as firebaseSignOut, onAuthStateChanged } from 'firebase/auth'
import { getProfile } from '../../lib/db'

export default function AdminPage() {
  const [ready, setReady] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!auth) {
      setReady(true)
      return
    }

    const unsubscribe = onAuthStateChanged(auth, async user => {
      if (user) {
        try {
          const profile = await getProfile(user.uid)
          if (profile?.role === 'admin') {
            const adminUser = {
              email: user.email,
              role: 'admin',
              fullName: profile.fullName || profile.full_name || 'Admin'
            }
            // Exchange Firebase ID token for a secure httpOnly session cookie
            const idToken = await user.getIdToken()
            await fetch('/api/admin/session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ idToken })
            })
            setIsAdmin(true)
          } else {
            setIsAdmin(false)
          }
        } catch {
          setIsAdmin(false)
        }
      } else {
        // Clear session cookie on sign-out
        fetch('/api/admin/session', { method: 'DELETE' }).catch(() => {})
        setIsAdmin(false)
      }
      setReady(true)
    })

    return () => unsubscribe()
  }, [])

  const login = async event => {
    event.preventDefault()
    setError('')
    setLoading(true)

    if (!auth || !db) {
      setLoading(false)
      return setError('Firebase is not configured. Add NEXT_PUBLIC_FIREBASE_* in .env.local.')
    }

    try {
      const userCred = await signInWithEmailAndPassword(auth, email, password)
      const profile = await getProfile(userCred.user.uid)

      if (profile?.role !== 'admin') {
        await firebaseSignOut(auth)
        setLoading(false)
        return setError('Access denied. This account does not have the admin role.')
      }

      // Exchange Firebase ID token for a secure httpOnly session cookie
      const idToken = await userCred.user.getIdToken()
      await fetch('/api/admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      })

      setIsAdmin(true)
    } catch (err) {
      setError(err?.message || 'Unable to sign in.')
    } finally {
      setLoading(false)
    }
  }

  if (!ready) return null

  if (!isAdmin) {
    return (
      <main className="grid min-h-[calc(100vh-4rem)] place-items-center px-6">
        <form onSubmit={login} className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-8 shadow-xl">
          <p className="text-sm font-medium text-emerald-700">CareQueue administration</p>
          <h1 className="mt-2 text-3xl font-semibold">Sign in to admin</h1>
          <p className="mt-2 text-sm text-stone-500">Use an account with the admin role.</p>
          {error && <p className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <input
            required
            type="email"
            placeholder="Admin email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            className="mt-6 w-full rounded-lg border border-stone-200 px-3 py-2"
          />
          <input
            required
            type="password"
            placeholder="Password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            className="mt-3 w-full rounded-lg border border-stone-200 px-3 py-2"
          />
          <button
            type="submit"
            disabled={loading}
            className="mt-5 w-full rounded-lg bg-stone-950 px-4 py-2 font-medium text-white hover:bg-stone-800 disabled:opacity-50 transition"
          >
            {loading ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </main>
    )
  }

  return <AdminHub />
}
