# Contributing to CareQueue

Thank you for helping improve CareQueue! Whether you are fixing a bug, hardening security rules, or adding clinical workflow improvements, please follow these guidelines.

## Reporting Bugs & Opening Issues

1. Search existing GitHub Issues first to avoid duplicates.
2. Include clear reproduction steps, expected vs. actual behavior, and relevant route names (e.g., `/check-in/[clinicSlug]`, `/doctor`, `/staff`, `/admin`).
3. **Never paste `.env`, `.env.local`, private VAPID keys, Firebase service accounts, or real patient data into issues or logs.**

### Reporting Security Vulnerabilities

If you discover a security issue (for example in [`firestore.rules`](./firestore.rules), authentication flows, or API route validation), please report it privately to the repository maintainer via GitHub Security Advisories instead of opening a public issue.

## Submitting Pull Requests

1. Fork the repository and create a feature branch from `main`:
   ```bash
   git checkout -b fix/your-topic
   ```
2. Copy `.env.example` to `.env.local` for local testing and never commit environment files or generated session folders (`.whatsapp_session/`).
3. Keep changes focused and preserve patient privacy guarantees:
   - Never expose patient PII (`patientName`, `patientPhone`, `visitReason`) in public collections or unauthenticated list endpoints.
   - Any changes to [`firestore.rules`](./firestore.rules) must maintain clinic isolation and schema validation.
4. Verify the production build passes with zero errors before opening your PR:
   ```bash
   npm run build
   ```
5. Open a Pull Request describing the problem solved, files changed, and how you tested it.
