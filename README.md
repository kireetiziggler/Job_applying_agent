# ApplyPilot AI

**ApplyPilot AI** is a full-stack, multi-user AI job discovery, resume tailoring, compliant application preparation, and cloud-controlled career assistant tailored for the Indian job market.

## Architecture Overview

- **Frontend**: React 19, TypeScript, Tailwind CSS v4 (Light & Dark modes), mobile-first responsive workspace with 18 functional screens including **Direct Job Links with Ready Content**.
- **Backend**: Dual-target TypeScript backend (`server.ts` Express + `cloudflare/worker.ts` Cloudflare Worker) validating Firebase ID tokens on every protected endpoint, enforcing rate limiting, SSRF guards, and server-side Gemini calls.
- **Direct Job Links with Ready Content**:
  - 3-stage resume upload & job discovery workflow (PDF/DOC/DOCX upload or reuse of an existing ApplyPilot AI profile resume, editable extracted contact preview, honest step-by-step discovery progress).
  - Strict 24-hour freshness verification in `Asia/Kolkata` (IST) across permitted public feeds & ATS APIs (Greenhouse, Lever, Remotive, Jobicy APAC, Authorized Sandbox ATS), cleanly separating `Verified Past 24h` from `Unverified Posting Dates`.
  - Direct original application links + AI-drafted HR outreach email composer (80–130 words) with real PDF resume attachment & preview and one-click send through Gmail API (`https://www.googleapis.com/auth/gmail.send` minimum scope only; tokens held strictly in browser memory, explicit in-app confirmation modal before sending, and full Firestore `emailHistory` audit log).
- **AI Engine**: `@google/genai` (`gemini-4-hydrogen`) accessed strictly server-side with structured JSON schemas, Zod validation, exponential backoff, prompt-injection delimiters, and zero-fabrication rules.
- **Database & Auth**: Firebase Authentication (Google Sign-In) + Cloud Firestore (`users/{uid}/...` strict owner-isolated subcollections) + Private Firebase Cloud Storage (`storage.rules`).
- **Compliance-First Connectors**:
  - `authorized_partner`: ApplyPilot Authorized Sandbox ATS (end-to-end verifiable automated submission with idempotency keys & receipts).
  - `permitted_public_feed`: Greenhouse Public Job Board API, Lever Public Postings API, Remotive Public Feed, and Jobicy APAC & India Public Feed — all pre-configured and live with zero manual API keys required.
  - `manual_handoff`: LinkedIn, Naukri, Indeed, Foundit, TimesJobs, Instahyre, Wellfound, Cutshort, iimjobs — never scraped or automated; supports URL import and generates complete tailored application packs with individual copy buttons.
- **STOP APPLYING Kill Switch**: Persisted atomically in Firestore (`users/{uid}/workerSettings/default`) and enforced server-side (`backend/stopRegistry.ts`) before every submission.

## Project Structure

- `src/` — React frontend components, context, Firebase client, Firestore repository, in-memory Gmail send auth, and client PDF generator
- `server.ts` & `cloudflare/worker.ts` — Express server & Cloudflare Worker protected REST API routes
- `backend/` — Firebase ID token middleware, URL SSRF guard, STOP APPLYING & idempotency registry
- `services/` — Server-side Gemini AI service, Direct Job 24h IST discovery engine, Gmail API v1 MIME sender, and application compliance policy engine
- `integrations/` — Modular compliant job discovery & authorized submission connectors
- `workers/` — Standalone Cloud Run Job worker (`workers/backgroundWorker.ts`)
- `shared/` — Shared TypeScript types, Zod schemas, and Indian job market constants
- `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `firebase-blueprint.json` — Security & database definitions
- `deployment/` — Cloud Run Job Dockerfile, YAML manifest, and Cloud Scheduler script
- `tests/` — Vitest unit, policy, Direct Job Links, Gmail MIME, Cloudflare Worker, and security rules test suite

## Local Development

```bash
npm install
npm run dev        # Starts Express + Vite on http://localhost:3000
npm run test       # Runs unit, policy, Direct Job Links, Gmail & security tests
npm run lint       # Runs TypeScript type-check
npm run lint:rules # Lints firestore.rules with @firebase/eslint-plugin-security-rules
```

For Google Cloud Run, Cloudflare Workers, and Gmail OAuth deployment instructions, see [`DEPLOYMENT.md`](./DEPLOYMENT.md).
