# CareQueue — Self-Hostable QR Clinic Queue & Appointment Management System

CareQueue is an open-source, self-hostable clinical queue and appointment platform built with Next.js and Firebase. Patients scan a clinic's QR code to check in without installing an app, track live department-isolated tokens in real time, receive lock-screen Web Push or automated WhatsApp proximity alerts, and access digital prescriptions—while clinic doctors, receptionists, and admins operate dedicated role-scoped workspaces.

> **Live Demo:** _[Add your live demo URL here](https://your-demo-url.example.com)_

---

## Screenshots

| Live Queue & Patient QR Pass | Doctor Consultation Desk |
| :---: | :---: |
| ![Patient QR Pass Screenshot](docs/screenshots/patient-pass-placeholder.png) | ![Doctor Desk Screenshot](docs/screenshots/doctor-desk-placeholder.png) |

| Front Desk Reception (`/staff`) | Public Slot Booking (`/book`) |
| :---: | :---: |
| ![Reception Desk Screenshot](docs/screenshots/staff-desk-placeholder.png) | ![Public Booking Screenshot](docs/screenshots/booking-placeholder.png) |

_(Replace the placeholder paths above once screenshots are added under `docs/screenshots/`.)_

---

## Role-Based Access & Workspaces

| Role | Routes | Capabilities |
| :--- | :--- | :--- |
| **Patient / Guest** | `/`, `/signup`, `/check-in/[clinicSlug]`, `/queue/[clinicSlug]`, `/book` | QR self check-in, appointment check-in, zero-PII live waiting-room tracking, deterministic token lookup, self-cancellation (with private per-token cancel proof), Web Push opt-in, and read access to own prescriptions/appointments. |
| **Doctor** | `/doctor` | Multi-chamber queue management, department routing, call / hold & skip / recall / complete token lifecycle, digital prescription authoring, on-call bookings, schedule & holiday settings, and clinic-scoped staff code management. |
| **Reception Staff** | `/staff` | Walk-in and phone appointment check-in, clinic pairing via zero-enumeration `clinic_code_lookups`, delay broadcasts, medicine dispensing, and diagnostics order tracking. |
| **Administrator** | `/admin`, `/admin/*` | Protected by Firebase Auth + `httpOnly` `admin_session` JWT (`middleware.ts` & `/api/admin/session`), managing platform clinics, user roles, analytics, and WhatsApp bridge status. |

---

## Tech Stack

- **Frontend & API Routes**: Next.js 15 (App Router), React 18, TypeScript/JavaScript, Tailwind CSS, Lucide Icons
- **Database, Auth & Realtime**: Firebase Authentication (Email/Password + Google) & Cloud Firestore (`onSnapshot` listeners + hardened `firestore.rules`)
- **Security & Tokens**: `jose` (JWKS Firebase ID token verification & `httpOnly` admin session JWTs), atomic Firestore counter transactions, Zero-PII `queue_status` & anti-enumeration `queue_lookups` mirrors
- **Notifications**: Web Push (`web-push` + Service Worker [`public/sw.js`](./public/sw.js)) and an optional local Baileys WhatsApp bridge ([`server/whatsapp-bridge.mjs`](./server/whatsapp-bridge.mjs))

---

## Local Setup

### 1. Prerequisites

- Node.js 20+ and npm
- A Firebase project with **Authentication** (Email/Password and optionally Google enabled) and **Cloud Firestore**

### 2. Clone & Configure Environment

```bash
git clone https://github.com/Abh7ay/Care-Queue.git
cd Care-Queue
cp .env.example .env.local
```

Populate `.env.local` with your Firebase project config and generate strong secrets:

```bash
# Admin session JWT secret
openssl rand -base64 48

# Optional WhatsApp bridge secret (min 24 chars, fail-closed)
openssl rand -hex 32

# Optional Web Push VAPID keys
npx web-push generate-vapid-keys
```

### 3. Deploy Firestore Security Rules

Open Firebase Console → **Firestore Database → Rules** (or use Firebase CLI), paste the contents of [`firestore.rules`](./firestore.rules), and publish them. Never deploy with open test-mode rules.

### 4. Install Dependencies & Run

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

To run the optional local WhatsApp bridge in a separate terminal (requires `WHATSAPP_BRIDGE_SECRET` in the environment):

```bash
npm run whatsapp:bridge
```

### 5. Optional Development Seed Script

[`scripts/seed-demo-accounts.js`](./scripts/seed-demo-accounts.js) is disabled by default (`ALLOW_DEMO_SEED=true` required, refused when `NODE_ENV=production`). Provide strong passwords and a desk access code via environment variables before running in a non-production Firebase project:

```bash
ALLOW_DEMO_SEED=true \
DEMO_ADMIN_PASSWORD="YourStrongDevPassword1!" \
DEMO_DOCTOR_PASSWORD="YourStrongDevPassword2!" \
DEMO_STAFF_PASSWORD="YourStrongDevPassword3!" \
DEMO_PATIENT_PASSWORD="YourStrongDevPassword4!" \
DEMO_STAFF_ACCESS_CODE="DEV-DESK-01" \
node scripts/seed-demo-accounts.js
```

> Note: Non-patient role promotion on `profiles` is restricted by `firestore.rules` to admins / Firebase Console.

---

## Verification

Before pushing changes or deploying:

```bash
npm run build
```

---

## Contributing & License

Contributions are welcome! Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening an issue or pull request.

Licensed under the [MIT License](./LICENSE).
