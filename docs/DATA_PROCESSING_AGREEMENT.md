# Standard Data Processing Agreement (DPA)
**Pursuant to the Digital Personal Data Protection (DPDP) Act, 2023 & DPDP Rules**

---

### PARTIES:
1. **DATA FIDUCIARY:** The Healthcare Facility / Clinical Establishment / Practitioner registering with CareQueue ("**Clinic**")
2. **DATA PROCESSOR:** CareQueue Technologies Private Limited ("**CareQueue**")

---

### 1. RECITALS & SCOPE
* **1.1 Nature of Relationship:** The Clinic determines the purpose and means of collecting patient personal data for outpatient department (OPD) management, scheduling, and consultations, and acts as the **Data Fiduciary** under Section 2(i) of the DPDP Act, 2023.
* **1.2 Processor Appointment:** CareQueue processes personal data solely on behalf of, and as instructed by, the Clinic to operate the digital queue, live token display, and communication bridge, acting as the **Data Processor** under Section 2(k).

---

### 2. PURPOSE LIMITATION & DATA MINIMISATION (SECTION 6)
* **2.1 Permitted Data Categories:**
  * Patient Full Name
  * Patient Contact Phone Number (Mobile)
  * Appointment / Token Timestamp and OPD Chamber Number
* **2.2 Excluded Sensitive Data:** CareQueue shall not require or store detailed diagnostic notes, HIV/STD status, psychiatric notes, or genetic records on public token passes or automated messaging bridges.
* **2.3 Use Restriction:** CareQueue shall process patient personal data strictly to:
  * Allocate sequential OPD tokens and calculate waiting times;
  * Notify patients when their token is called to a doctor's chamber;
  * Maintain operational clinic counters and dispensing logs.

---

### 3. OBLIGATIONS OF THE DATA FIDUCIARY (CLINIC)
* **3.1 Notice & Consent:** The Clinic warrants that patients scanning the CareQueue QR code or registering at front desk are provided clear, itemised notice in English/Hindi and express affirmative opt-in consent prior to queue entry.
* **3.2 Children's Data (Section 9):** For paediatric patients under 18 years of age, the Clinic shall ensure verifiable consent is obtained from the lawful parent or guardian.
* **3.3 Lawful Purpose:** The Clinic represents that collection of mobile numbers complies with applicable clinical establishment laws and TRAI DLT regulations.

---

### 4. TECHNICAL & ORGANISATIONAL SAFEGUARDS (RULE 6)
CareQueue implements reasonable security safeguards to prevent personal data breach:
* **4.1 In-Transit Encryption:** All network transmissions use TLS 1.3 / HTTPS.
* **4.2 At-Rest Encryption:** Stored Firestore database records and automated token sequences are encrypted at rest using AES-256.
* **4.3 Multi-Tenant Isolation:** Database access rules strictly segregate clinic records; staff of Clinic A cannot view patients or queue data of Clinic B.
* **4.4 Role-Based Access Control (RBAC):** Access to patient records is partitioned into discrete roles (Reception Staff, Doctor, Administrator).
* **4.5 Administrative Session Security:** Admin sessions use cryptographically secured, `httpOnly`, `SameSite=Strict` cookies.

---

### 5. DATA LOCALISATION & RETENTION
* **5.1 Indian Data Hosting:** All personal data processed by CareQueue is stored exclusively within cloud datacenters located in the territory of India.
* **5.2 Retention Policy:** Live queue records are retained for OPD management on the day of visit and automatically archived/anonymised after 90 days, unless a longer statutory medical retention period is mandated by the Clinic.

---

### 6. DATA BREACH NOTIFICATION (RULE 7)
* **6.1 Immediate Alert:** In the event of a confirmed personal data breach affecting Clinic data, CareQueue shall notify the Clinic’s designated contact within **6 hours** of becoming aware of the incident.
* **6.2 Assistance:** CareQueue shall provide the Clinic with reasonable technical details, impact assessment, and remedial actions to enable the Clinic to report the breach to the Data Protection Board of India and affected data principals.

---

### 7. DATA PRINCIPAL RIGHTS ASSISTANCE (RULE 14)
CareQueue provides built-in mechanisms to enable the Clinic to fulfill patient rights:
* **7.1 Right to Access:** Real-time token viewing and visit history.
* **7.2 Right to Correction:** Reception staff ability to update incorrect mobile numbers.
* **7.3 Right to Erasure / Cancellation:** Instant token cancellation on device and data purging upon request.
* **7.4 Grievance Redressal:** A dedicated Grievance Officer (`privacy@carequeue.health`) responding within 7 working days.

---

### 8. AUDIT & TERMINATION
* **8.1 Exit Deletion:** Upon termination of the Clinic’s CareQueue subscription, all associated queue and patient data shall be irrevocably deleted or transferred to the Clinic within 30 days.
* **8.2 Audit Logs:** Immutable logs of administrative actions are maintained for audit inspection.
