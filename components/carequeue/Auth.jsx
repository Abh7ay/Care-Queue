import React, { useState } from 'react'
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  updateProfile as updateAuthProfile
} from 'firebase/auth'
import { auth, googleProvider, isFirebaseConfigured } from '../../lib/firebase'
import { lookupGuestToken, getProfile, setProfile } from '../../lib/db'
import { formatAuthError } from '../../lib/authErrors'
import { Icon } from './shared'
import AuthSwitch from '../ui/auth-switch'

export function GuestTokenLookup({ clinicSlug, onBack }) {
  const [phone, setPhone] = useState('')
  const [token, setToken] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const lookup = async e => {
    e.preventDefault()
    setError('')
    setResult(null)
    const tokenNumber = Number(token)
    if (!phone.trim() || !Number.isInteger(tokenNumber) || tokenNumber < 1) {
      return setError('Enter the phone number and token number from reception.')
    }
    setLoading(true)
    try {
      const data = await lookupGuestToken(clinicSlug, phone.trim(), tokenNumber)
      if (!data) {
        setError('No active token matched this phone number and token for today.')
      } else {
        setResult(data)
      }
    } catch (err) {
      setError(err?.message || 'Lookup failed.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand auth-brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
        </div>
        <span className="eyebrow">CHECK TOKEN</span>
        <h1>Track your<br/><em>visit.</em></h1>
        <p className="auth-copy">Enter the phone number given to reception and your token number. No account is required.</p>
        <form onSubmit={lookup}>
          <label>
            Phone number
            <input
              value={phone}
              onChange={e => setPhone(e.target.value)}
              type="tel"
              placeholder="Phone number"
              autoComplete="tel"
              required
            />
          </label>
          <label>
            Token number
            <input
              value={token}
              onChange={e => setToken(e.target.value)}
              type="number"
              min="1"
              placeholder="For example, 24"
              required
            />
          </label>
          <button className="button primary auth-submit" disabled={loading}>
            {loading ? 'Checking...' : 'Check my status'} <Icon name="arrow" size={16}/>
          </button>
        </form>
        {error && <div className="form-error">{error}</div>}
        {result && (
          <div className="patient-status guest-token-result">
            <span className="status-label">YOUR TOKEN</span>
            <strong>A-{String(result.token_number).padStart(3, '0')}</strong>
            <span className={`queue-status ${result.status === 'called' ? 'next' : ''}`}>
              {result.status === 'called'
                ? 'Please proceed to the doctor'
                : result.status === 'waiting'
                ? 'You are in the queue'
                : result.status.replace('_', ' ')}
            </span>
            <small>Reason: {result.visit_reason}</small>
            <small>
              {result.people_ahead
                ? `${result.people_ahead} patient${result.people_ahead === 1 ? '' : 's'} ahead · about ${result.estimated_wait_minutes} min`
                : 'You are next'}
            </small>
          </div>
        )}
        <button className="back-button" onClick={onBack}>Back to sign in</button>
      </div>
    </div>
  )
}

export function Auth({ onUser, defaultRole = 'doctor', lockRole = false, redirectPath = '/', staffMode = false, clinicSlug = '' }) {
  const isPrivileged = staffMode || defaultRole === 'doctor' || defaultRole === 'staff' || defaultRole === 'admin' || lockRole
  const [role, setRole] = useState(defaultRole)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isSignUp, setIsSignUp] = useState(!isPrivileged)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [staffCode, setStaffCode] = useState('')
  const [guestLookup, setGuestLookup] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const signInWithGoogle = async () => {
    setError('')
    setNotice('')
    if (!auth) return setError('Google sign-in requires Firebase initialization.')
    try {
      const res = await signInWithPopup(auth, googleProvider)
      const user = res.user
      let profile = await getProfile(user.uid)
      if (!profile) {
        await setProfile(user.uid, {
          role: 'patient',
          full_name: user.displayName || 'Patient',
          phone: user.phoneNumber || ''
        })
        profile = { role: 'patient', full_name: user.displayName, phone: '' }
      }
      onUser({
        id: user.uid,
        uid: user.uid,
        email: user.email,
        role: profile.role || 'patient',
        full_name: profile.full_name || user.displayName,
        phone: profile.phone || '',
        clinicId: profile.clinicId || null
      })
    } catch (err) {
      setError(formatAuthError(err, 'Google sign-in failed.'))
    }
  }

  const authenticate = async e => {
    e.preventDefault()
    setError('')
    setNotice('')
    if (isSignUp && isPrivileged) {
      return setError('Doctor, Staff, and Admin accounts are managed exclusively by Clinic Administration. Self-registration is disabled.')
    }
    if (!email.trim() || !password) return setError('Enter your email and password.')
    if (password.length < 6) return setError('Password must be at least 6 characters.')
    if (!auth) return setError('Firebase is not configured. Please check your environment variables.')

    setSubmitting(true)
    try {
      if (isSignUp) {
        if (!name.trim()) return setError('Enter your name.')
        const userCred = await createUserWithEmailAndPassword(auth, email.trim(), password)
        const fbUser = userCred.user

        await updateAuthProfile(fbUser, { displayName: name.trim() })

        const initialRole = 'patient'
        await setProfile(fbUser.uid, {
          role: initialRole,
          full_name: name.trim(),
          phone: '',
          staff_code: null
        })

        onUser({
          id: fbUser.uid,
          uid: fbUser.uid,
          email: fbUser.email,
          role: initialRole,
          full_name: name.trim(),
          phone: '',
          staff_code: null
        })
      } else {
        const userCred = await signInWithEmailAndPassword(auth, email.trim(), password)
        const fbUser = userCred.user
        const profile = await getProfile(fbUser.uid)

        onUser({
          id: fbUser.uid,
          uid: fbUser.uid,
          email: fbUser.email,
          role: profile?.role || 'patient',
          full_name: profile?.full_name || fbUser.displayName || 'Patient',
          phone: profile?.phone || '',
          staff_code: profile?.staff_code || null,
          clinicId: profile?.clinicId || null
        })
      }
    } catch (err) {
      setError(formatAuthError(err, 'Authentication error.'))
    } finally {
      setSubmitting(false)
    }
  }

  if (guestLookup) return <GuestTokenLookup clinicSlug={clinicSlug} onBack={() => setGuestLookup(false)} />

  // Modern Sliding AuthSwitch for Patients & Public Users
  if (!isPrivileged) {
    return (
      <AuthSwitch
        defaultMode={isSignUp ? "signup" : "signin"}
        isLoading={submitting}
        errorMessage={error}
        onModeChange={() => setError('')}
        footerLinks={[
          { label: 'Doctor Portal', href: '/doctor' },
          { label: 'Staff Desk', href: '/staff' },
          { label: 'Book Slot', href: '/book' }
        ]}
        onSignIn={async ({ email: inEmail, password: inPassword }) => {
          if (!inEmail?.trim() || !inPassword) {
            return setError('Enter your email and password.')
          }
          setError('')
          setSubmitting(true)
          try {
            if (!auth) return setError('Firebase is not configured.')
            const userCred = await signInWithEmailAndPassword(auth, inEmail.trim(), inPassword)
            const fbUser = userCred.user
            const profile = await getProfile(fbUser.uid)
            onUser({
              id: fbUser.uid,
              uid: fbUser.uid,
              email: fbUser.email,
              role: profile?.role || 'patient',
              full_name: profile?.full_name || fbUser.displayName || 'Patient',
              phone: profile?.phone || '',
              staff_code: profile?.staff_code || null,
              clinicId: profile?.clinicId || null
            })
          } catch (err) {
            setError(formatAuthError(err, 'Authentication error.'))
          } finally {
            setSubmitting(false)
          }
        }}
        onSignUp={async ({ username: upName, email: upEmail, password: upPassword }) => {
          if (!upName?.trim()) return setError('Enter your name.')
          if (!upEmail?.trim() || !upPassword) return setError('Enter your email and password.')
          if (upPassword.length < 6) return setError('Password must be at least 6 characters.')
          setError('')
          setSubmitting(true)
          try {
            if (!auth) return setError('Firebase is not configured.')
            const userCred = await createUserWithEmailAndPassword(auth, upEmail.trim(), upPassword)
            const fbUser = userCred.user
            await updateAuthProfile(fbUser, { displayName: upName.trim() })
            const initialRole = 'patient'
            await setProfile(fbUser.uid, {
              role: initialRole,
              full_name: upName.trim(),
              phone: '',
              staff_code: null
            })
            onUser({
              id: fbUser.uid,
              uid: fbUser.uid,
              email: fbUser.email,
              role: initialRole,
              full_name: upName.trim(),
              phone: '',
              staff_code: null
            })
          } catch (err) {
            setError(formatAuthError(err, 'Registration error.'))
          } finally {
            setSubmitting(false)
          }
        }}
        onGoogleSignIn={signInWithGoogle}
      />
    )
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand auth-brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
        </div>
        <h1>{staffMode ? <>Front desk<br/><em>workspace.</em></> : defaultRole === 'admin' ? <>System<br/><em>admin.</em></> : defaultRole === 'doctor' ? <>Doctor<br/><em>portal.</em></> : <>Care that moves<br/><em>forward.</em></>}</h1>
        <p className="auth-copy">
          {staffMode
            ? 'Sign in to manage your clinic queue.'
            : defaultRole === 'admin'
            ? 'Sign in to access clinic administration.'
            : defaultRole === 'doctor'
            ? 'Sign in to call patients and prescribe medications.'
            : 'A simpler way to manage your clinic and keep patients in the loop.'}
        </p>
        {!isPrivileged && defaultRole === 'doctor' && !lockRole && !isSignUp && (
          <div className="role-toggle">
            <button className={role === 'doctor' ? 'selected' : ''} onClick={() => setRole('doctor')}>I'm a doctor</button>
            <button className={role === 'patient' ? 'selected' : ''} onClick={() => setRole('patient')}>I'm a patient</button>
          </div>
        )}
        {lockRole && (
          <div className="role-badge">
            {staffMode ? 'Front desk workspace' : defaultRole === 'admin' ? 'Administrator workspace' : 'Doctor workspace'}
          </div>
        )}
        {!isPrivileged ? (
          <div className="auth-mode">
            <button className={isSignUp ? 'selected' : ''} onClick={() => { setIsSignUp(true); setError(''); setNotice('') }}>Create account</button>
            <button className={!isSignUp ? 'selected' : ''} onClick={() => { setIsSignUp(false); setError(''); setNotice('') }}>Sign in</button>
          </div>
        ) : (
          <div style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: 10,
            padding: '10px 14px',
            margin: '14px 0',
            fontSize: 11,
            color: '#64748b',
            textAlign: 'center',
            lineHeight: 1.4
          }}>
            🔒 <strong>Managed Access:</strong> Staff and Doctor credentials are provisioned exclusively by Clinic Administration. Self-signup is disabled.
          </div>
        )}
        {!staffMode && clinicSlug && (
          <button className="guest-lookup-button" type="button" onClick={() => setGuestLookup(true)}>
            Check token without signing in
          </button>
        )}
        {!isPrivileged && (
          <button className="google-button" type="button" onClick={signInWithGoogle}>
            <span className="google-logo">G</span> Continue with Google
          </button>
        )}
        {!isPrivileged && <div className="auth-divider"><span>or use email</span></div>}
        <form onSubmit={authenticate}>
          {isSignUp && (
            <label>
              Your name
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={staffMode ? 'Front desk name' : role === 'doctor' ? 'Dr. Ananya Sen' : 'Your full name'}
                required
              />
            </label>
          )}
          {staffMode && isSignUp && (
            <label>
              Staff access code
              <input
                value={staffCode}
                onChange={e => setStaffCode(e.target.value.toUpperCase())}
                placeholder="Enter code from your doctor"
                required
              />
            </label>
          )}
          <label>
            Email address
            <input
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
              type="email"
              autoComplete="email"
              required
            />
          </label>
          <label>
            Password
            <input
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="At least 6 characters"
              type="password"
              autoComplete={isSignUp ? 'new-password' : 'current-password'}
              required
            />
          </label>
          <button className="button primary auth-submit" disabled={submitting}>
            {submitting ? 'Please wait...' : isSignUp ? 'Create account' : 'Sign in'} <Icon name="arrow" size={16}/>
          </button>
        </form>
        {error && <div className="form-error">{error}</div>}
        {notice && <div className="success-message">{notice}</div>}
        <small className="demo-note">
          {!isFirebaseConfigured ? 'Add Firebase keys in .env to enable authentication.' : 'Instant, secure cloud access.'}
        </small>
      </div>
    </div>
  )
}

export function RoleError({ signOut }) {
  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand auth-brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
        </div>
        <span className="eyebrow">ROLE ASSIGNMENT REQUIRED</span>
        <h1>Access needs<br/><em>approval.</em></h1>
        <p className="auth-copy">
          This account is currently signed in as a patient. To access the staff reception desk or clinical workspace, please sign in with your staff account (e.g. <code>staff@demo.local</code>).
        </p>
        <button className="button primary auth-submit" onClick={signOut}>Sign out &amp; Switch Account</button>
      </div>
    </div>
  )
}

export function PatientProfileCompletion({ user, onComplete, signOut }) {
  const [name, setName] = useState(user.full_name === 'New user' ? '' : user.full_name || '')
  const [phone, setPhone] = useState(user.phone || '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const saveProfile = async e => {
    e.preventDefault()
    setError('')
    if (!name.trim() || !phone.trim()) return setError('Enter your full name and phone number.')
    setSaving(true)
    try {
      await setProfile(user.id, {
        full_name: name.trim(),
        phone: phone.trim()
      })
      onComplete({ ...user, full_name: name.trim(), phone: phone.trim() })
    } catch (err) {
      setError(err?.message || 'Could not update profile.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand auth-brand">
          <div className="brand-mark">+</div>
          <span>care<span>queue</span></span>
        </div>
        <span className="eyebrow">PATIENT PROFILE</span>
        <h1>One last<br/><em>detail.</em></h1>
        <p className="auth-copy">
          Please provide your name and phone number so the clinic can identify and contact you for your visit.
        </p>
        <form onSubmit={saveProfile}>
          <label>
            Full name
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Your full name"
              autoComplete="name"
              required
            />
          </label>
          <label>
            Phone number
            <input
              value={phone}
              onChange={e => setPhone(e.target.value)}
              placeholder="+1 555 123 4567"
              type="tel"
              autoComplete="tel"
              required
            />
          </label>
          <button className="button primary auth-submit" disabled={saving}>
            {saving ? 'Saving...' : 'Continue'} <Icon name="arrow" size={16}/>
          </button>
        </form>
        {error && <div className="form-error">{error}</div>}
        <button className="back-button" onClick={signOut}>Sign out</button>
      </div>
    </div>
  )
}
