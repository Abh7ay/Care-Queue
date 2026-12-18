# CareQueue DPDP Act 2023 & DPDP Rules Compliance Architecture

---

## 1. Executive Summary & Regulatory Timeline
The **Digital Personal Data Protection (DPDP) Act, 2023** and **DPDP Rules (Notified 13 November 2025)** establish a phased operational framework across India:
* **Phase 1 (14 Nov 2025):** Data Protection Board establishment and preliminary notification.
* **Phase 2 (14 Nov 2026):** Consent Manager registration framework.
* **Phase 3 (May 2027):** Full enforcement of all operational duties, security safeguards (Rule 6), and statutory penalties (up to ₹250 Crore under Schedule 1).

CareQueue has implemented these compliance safeguards proactively so clinics can onboard with full regulatory assurance.

---

## 2. Technical & Feature Implementation Mapping

| DPDP Requirement | Statutory Section / Rule | CareQueue Implementation |
|---|---|---|
| **Bilingual Notice & Consent** | Section 5 & Rule 3 | Itemised consent screen in English and Hindi on QR scan (`PatientMobilePass.jsx`) prior to token generation. |
| **Data Minimisation** | Section 6(1) | Only Patient Name and Mobile Number collected. Clinical diagnoses are strictly excluded from public passes and WhatsApp alerts. |
| **WhatsApp Opt-In** | Rule 3(2) | Separate affirmative checkbox for messaging. Automated messages sent only if explicitly opted in. |
| **Children's Data Protection** | Section 9 & Rule 10 | Explicit minor checkbox (<18 yrs) requiring verifiable parent/guardian affirmative consent confirmation. |
| **Audit Trails & Evidence** | Rule 6(2)(a) | Every queue entry stores an immutable `consentRecord` object (timestamp, IP, language, fiduciary name, version `DPDP-2026.1`). |
| **Right to Erasure / Cancellation** | Section 12 & Rule 14 | Patients can self-cancel their token at any moment. Completed tokens auto-anonymise after 90 days. |
| **Grievance Redressal** | Section 13 & Rule 14 | In-app modal publishing Data Protection Officer contact (`privacy@carequeue.health`) with 7-day SLA. |
| **Breach Reporting Safeguard** | Rule 7 & CERT-In 2022 | 6-hour incident escalation SLA outlined in B2B Data Processing Agreement. |
| **In-Transit & At-Rest Encryption** | Rule 6(1) | Enforced HTTPS / TLS 1.3 in-transit and AES-256 encrypted Firestore storage hosted in Indian datacenter regions. |
| **Multi-Tenant Isolation** | Rule 6(2) | Firestore security rules enforce strict clinic-level isolation. Staff of Clinic A cannot read records of Clinic B. |

---

## 3. Data Flow Architecture

```
[Patient Scans Physical Clinic QR]
            │
            ▼
[Bilingual DPDP Notice Screen] (English / हिंदी)
   ├── Discloses: Clinic (Fiduciary) & CareQueue (Processor)
   ├── Discloses: Name + Phone purpose
   ├── Checkbox 1: OPD token & queue processing consent (Mandatory)
   ├── Checkbox 2: WhatsApp update opt-in (Optional)
   └── Checkbox 3: Parent/Guardian consent if patient is <18 years
            │
            ▼
[Token Issued: A-014]
   ├── Immutable Consent Audit Record stored in Firestore
   ├── Phone Number masked on waiting room views (e.g. ******4321)
   └── WhatsApp notification sent without medical diagnosis
```

---

## 4. Operational Checklist for Onboarding Clinics
When signing up new clinical establishments:
1. Provide the **[Standard Data Processing Agreement](DATA_PROCESSING_AGREEMENT.md)** for execution.
2. Confirm the clinic's designated Grievance Officer or list CareQueue's centralized DPO.
3. Verify that physical QR standees placed at reception include the standard phrase:
   *"Scan to generate your digital OPD token · DPDP Act 2023 Compliant"*.
