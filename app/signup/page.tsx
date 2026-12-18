'use client'

import React, { useState } from 'react'
import { useRouter } from 'next/navigation'
import AuthSwitch from '@/components/ui/auth-switch'
import { auth, googleProvider } from '@/lib/firebase'
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile
} from 'firebase/auth'
import { getProfile, setProfile } from '@/lib/db'
import { formatAuthError } from '@/lib/authErrors'

export default function SignUpPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  const handleSignUp = async ({ username, email, password }: { username: string; email: string; password?: string }) => {
    const cleanName = username.trim()
    if (!cleanName) {
      setErrorMessage('Please enter your name.')
      return
    }
    if (!email.trim() || !password) {
      setErrorMessage('Please enter your email and password.')
      return
    }
    if (password.length < 6) {
      setErrorMessage('Password must be at least 6 characters.')
      return
    }
    if (!auth) {
      setErrorMessage('Firebase is not configured. Please check your environment variables.')
      return
    }

    setErrorMessage('')
    setLoading(true)

    try {
      const userCred = await createUserWithEmailAndPassword(auth, email.trim(), password)
      const fbUser = userCred.user

      await updateProfile(fbUser, { displayName: cleanName })

      await setProfile(fbUser.uid, {
        role: 'patient',
        full_name: cleanName,
        phone: '',
        staff_code: null
      })

      router.push('/')
    } catch (err: any) {
      setErrorMessage(formatAuthError(err, 'Failed to sign up. Please try again.'))
    } finally {
      setLoading(false)
    }
  }

  const handleSignIn = async ({ email, password }: { email: string; password?: string }) => {
    if (!email.trim() || !password) {
      setErrorMessage('Please enter your email and password.')
      return
    }
    if (!auth) {
      setErrorMessage('Firebase is not configured. Please check your environment variables.')
      return
    }

    setErrorMessage('')
    setLoading(true)

    try {
      await signInWithEmailAndPassword(auth, email.trim(), password)
      router.push('/')
    } catch (err: any) {
      setErrorMessage(formatAuthError(err, 'Failed to sign in. Please verify your credentials.'))
    } finally {
      setLoading(false)
    }
  }

  const handleGoogleSignIn = async () => {
    if (!auth) {
      setErrorMessage('Google sign-in requires Firebase configuration.')
      return
    }

    setErrorMessage('')
    setLoading(true)

    try {
      const res = await signInWithPopup(auth, googleProvider)
      const fbUser = res.user
      const existing = await getProfile(fbUser.uid)
      if (!existing) {
        await setProfile(fbUser.uid, {
          role: 'patient',
          full_name: fbUser.displayName || 'Patient',
          phone: fbUser.phoneNumber || '',
          staff_code: null
        })
      }
      router.push('/')
    } catch (err: any) {
      setErrorMessage(formatAuthError(err, 'Google sign-in failed.'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <main>
      <AuthSwitch
        defaultMode="signup"
        onSignUp={handleSignUp}
        onSignIn={handleSignIn}
        onGoogleSignIn={handleGoogleSignIn}
        onModeChange={() => setErrorMessage('')}
        isLoading={loading}
        errorMessage={errorMessage}
        footerLinks={[
          { label: 'Doctor Portal', href: '/doctor' },
          { label: 'Staff Desk', href: '/staff' },
          { label: 'Book Slot', href: '/book' }
        ]}
      />
    </main>
  )
}
