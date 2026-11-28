# ApplyPilot AI — Payload-First Security Specification (Phase 0)

## 1. Data Invariants

1. **Strict Multi-Tenant Isolation**: Every document in `/users/{uid}` and every subcollection (`profile`, `preferences`, `resumes`, `questionBank`, `savedJobs`, `applications`, `workerSettings`, `notifications`, `workerLogs`) belongs strictly to `{uid}`. No authenticated user can read, list, create, update, or delete another user's documents.
2. **Verified Identity Gate**: Every operation requires `request.auth != null && request.auth.token.email_verified == true`. Unverified emails cannot bypass rules.
3. **Master Gate Relational Integrity**: Subcollection writes require the parent `/users/{uid}` document to exist (`exists(...)`), preventing orphaned records.
4. **Immutable Ownership & Timestamps**: `uid` and `createdAt` can never be mutated after creation. `createdAt == request.time` on create; `updatedAt == request.time` on update.
5. **Terminal State Locking**: Once an `ApplicationRecord` reaches `status == 'archived'`, no further mutations are permitted. Once `idempotencyKey` is set on creation, it is strictly immutable to guarantee duplicate-prevention invariants.
6. **Path ID Poisoning Guard**: Every single-document operation (`get`, `create`, `update`, `delete`) enforces `isValidId(id)` matching `^[a-zA-Z0-9_\-]+$` and length `<= 128`.
7. **Volumetric & Array Boundaries**: Every string enforces `.size() <= MAX` and every array enforces `.size() <= MAX` with element-type verification on index 0 when non-empty.
8. **Secure List Enforcement**: Every `allow list` validates `request.auth.uid == uid && resource.data.uid == request.auth.uid` without `get()`/`exists()` lookups.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Class | Target Path | Adversarial Payload / Action | Expected Result |
|---|---|---|---|---|
| 1 | Cross-User PII Read | `/users/victim_uid/profile/default` | Attacker (`attacker_uid`) attempts `get` | `PERMISSION_DENIED` |
| 2 | Cross-User List Scraping | `/users/victim_uid/applications` | Attacker attempts `list` | `PERMISSION_DENIED` |
| 3 | Unverified Email Spoof | `/users/u1/profile/default` | `auth.token.email_verified = false` attempts `create` | `PERMISSION_DENIED` |
| 4 | Identity Spoofing | `/users/u1/resumes/r1` | `uid: "victim_uid"` inside payload body | `PERMISSION_DENIED` |
| 5 | Shadow / Ghost Field Injection | `/users/u1/workerSettings/default` | Extra field `isAdmin: true` or `unlimitedQuota: true` | `PERMISSION_DENIED` |
| 6 | Path ID Poisoning | `/users/u1/savedJobs/../../admin` | Malformed document ID with path chars or >128 chars | `PERMISSION_DENIED` |
| 7 | Client Timestamp Backdating | `/users/u1/applications/app1` | `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` | `PERMISSION_DENIED` |
| 8 | Immutable Field Tampering | `/users/u1/applications/app1` | Update changes `idempotencyKey` or `uid` or `createdAt` | `PERMISSION_DENIED` |
| 9 | Terminal State Bypass | `/users/u1/applications/app1` | Update on document whose existing `status == "archived"` | `PERMISSION_DENIED` |
| 10 | Value / Type Poisoning | `/users/u1/preferences/default` | `minMatchScore: 500` or `minMatchScore: "100"` | `PERMISSION_DENIED` |
| 11 | Array / String DoW Exhaustion | `/users/u1/preferences/default` | `targetJobTitles` with 100 items or `primaryRole` > 150 chars | `PERMISSION_DENIED` |
| 12 | Orphaned Subcollection Write | `/users/ghost_uid/profile/default` | Create profile when `/users/ghost_uid` does not exist | `PERMISSION_DENIED` |
