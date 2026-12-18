import { initializeApp } from 'firebase/app'
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword
} from 'firebase/auth'
import {
  getFirestore,
  doc,
  setDoc,
  collection,
  query,
  where,
  getDocs,
  addDoc,
  serverTimestamp
} from 'firebase/firestore'

/**
 * Local/staging development helper to seed demo accounts and a sample clinic.
 * Requires ALLOW_DEMO_SEED=true and explicit strong credentials via env vars;
 * refuses execution when NODE_ENV=production.
 */
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run demo account seeding in NODE_ENV=production.')
  process.exit(1)
}

if (process.env.ALLOW_DEMO_SEED !== 'true') {
  console.error('Demo seeding is disabled by default. Set ALLOW_DEMO_SEED=true in a non-production environment to run.')
  process.exit(1)
}

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID
}

if (!firebaseConfig.apiKey) {
  console.error('Error: Firebase configuration missing in environment.')
  process.exit(1)
}

function requireStrongEnv(name, minLength = 12) {
  const value = process.env[name]?.trim() || ''
  if (value.length < minLength) {
    console.error(`Error: ${name} must be set via environment variable (minimum ${minLength} characters).`)
    process.exit(1)
  }
  return value
}

const staffAccessCode = requireStrongEnv('DEMO_STAFF_ACCESS_CODE', 6)

const DEMO_ACCOUNTS = [
  {
    email: process.env.DEMO_ADMIN_EMAIL || 'admin@demo.local',
    password: requireStrongEnv('DEMO_ADMIN_PASSWORD'),
    fullName: 'Demo Administrator',
    phone: '+1 555 010 0001',
    role: 'admin'
  },
  {
    email: process.env.DEMO_DOCTOR_EMAIL || 'doctor@demo.local',
    password: requireStrongEnv('DEMO_DOCTOR_PASSWORD'),
    fullName: 'Dr. Demo Physician',
    phone: '+1 555 010 0002',
    role: 'doctor'
  },
  {
    email: process.env.DEMO_STAFF_EMAIL || 'staff@demo.local',
    password: requireStrongEnv('DEMO_STAFF_PASSWORD'),
    fullName: 'Demo Reception Staff',
    phone: '+1 555 010 0003',
    role: 'staff'
  },
  {
    email: process.env.DEMO_PATIENT_EMAIL || 'patient@demo.local',
    password: requireStrongEnv('DEMO_PATIENT_PASSWORD'),
    fullName: 'Demo Patient',
    phone: '+1 555 010 0004',
    role: 'patient'
  }
]

const app = initializeApp(firebaseConfig)
const auth = getAuth(app)
const db = getFirestore(app)

async function getOrCreateUser(account) {
  try {
    const cred = await createUserWithEmailAndPassword(auth, account.email, account.password)
    console.log(` Created account: ${account.email} (UID: ${cred.user.uid})`)
    return cred.user
  } catch (err) {
    if (err.code === 'auth/email-already-in-use') {
      const cred = await signInWithEmailAndPassword(auth, account.email, account.password)
      console.log(` Existing account: ${account.email} (UID: ${cred.user.uid})`)
      return cred.user
    }
    throw err
  }
}

async function seed() {
  console.log('Seeding demo accounts into Firebase...')
  const createdUsers = {}

  for (const account of DEMO_ACCOUNTS) {
    try {
      const user = await getOrCreateUser(account)
      createdUsers[account.role] = { user, account }

      // Non-patient role promotion requires pre-existing admin privileges in Firestore Rules
      await setDoc(doc(db, 'profiles', user.uid), {
        id: user.uid,
        email: account.email,
        fullName: account.fullName,
        full_name: account.fullName,
        phone: account.phone,
        role: account.role,
        updatedAt: serverTimestamp()
      }, { merge: true })
      console.log(` Profile synced in Firestore: ${account.email} -> role: ${account.role}`)
    } catch (err) {
      console.error(` Failed for ${account.email}:`, err.message)
      if (err.code === 'auth/operation-not-allowed') {
        console.error('\n IMPORTANT: Email/Password sign-in method is NOT enabled yet in your Firebase Console.')
        console.error('Please go to Firebase Console > Authentication > Sign-in method, click "Email/Password", toggle "Enable", and click "Save".\n')
        process.exit(1)
      }
    }
  }

  const doctorEntry = createdUsers['doctor']
  const doctorUser = doctorEntry?.user
  if (doctorUser) {
    // Re-authenticate as doctor before performing clinic-scoped writes
    await signInWithEmailAndPassword(auth, doctorEntry.account.email, doctorEntry.account.password)

    const clinicsQ = query(collection(db, 'clinics'), where('doctorId', '==', doctorUser.uid))
    const snap = await getDocs(clinicsQ)

    let clinicId = null
    if (snap.empty) {
      const newClinic = await addDoc(collection(db, 'clinics'), {
        name: 'City Health Clinic',
        slug: 'city-health',
        doctorId: doctorUser.uid,
        doctor_id: doctorUser.uid,
        openingTime: '09:00',
        opening_time: '09:00',
        closingTime: '18:00',
        closing_time: '18:00',
        slotDurationMinutes: 15,
        slot_duration_minutes: 15,
        createdAt: serverTimestamp()
      })
      clinicId = newClinic.id
      console.log(' Created Demo Clinic: "City Health Clinic" (slug: /city-health)')
    } else {
      clinicId = snap.docs[0].id
      console.log(` Demo Clinic already exists: (slug: /city-health, ID: ${clinicId})`)
    }

    if (clinicId) {
      // Store staffAccessCode strictly in private clinic_secrets collection + deterministic lookup index
      await setDoc(doc(db, 'clinic_secrets', clinicId), {
        clinicId,
        staffAccessCode,
        updatedAt: serverTimestamp()
      }, { merge: true })
      await setDoc(doc(db, 'clinic_code_lookups', staffAccessCode.trim().toUpperCase()), {
        clinicId,
        updatedAt: serverTimestamp()
      }, { merge: true })
    }

    const staffEntry = createdUsers['staff']
    const staffUser = staffEntry?.user
    if (staffUser && clinicId) {
      await setDoc(doc(db, 'clinic_staff', `${clinicId}_${staffUser.uid}`), {
        clinicId,
        staffId: staffUser.uid,
        staffName: staffEntry.account.fullName,
        role: 'reception',
        createdAt: serverTimestamp()
      }, { merge: true })

      await setDoc(doc(db, 'profiles', staffUser.uid), {
        clinicId,
        role: 'staff'
      }, { merge: true })

      console.log(' Linked staff account to "City Health Clinic"')
    }
  }

  console.log('\n All demo accounts and clinic data are ready!')
  process.exit(0)
}

seed().catch(err => {
  console.error('Seed error:', err.message || err)
  process.exit(1)
})
