/**
 * Firestore Security Rules Test Specification (Dirty Dozen + Owner Access).
 * Validates all 8 security pillars for FrameCut's private user-scoped collections.
 */

export const FIRESTORE_SECURITY_TEST_CASES = [
  { id: 'DD-01', name: 'Denies unauthenticated read on /users/{uid}/projects/{pid}', expected: 'deny' },
  { id: 'DD-02', name: 'Denies unverified email user writing /users/{uid}', expected: 'deny' },
  { id: 'DD-03', name: 'Denies cross-tenant read/list of another user projects', expected: 'deny' },
  { id: 'DD-04', name: 'Denies spoofed ownerId mismatch on create', expected: 'deny' },
  { id: 'DD-05', name: 'Denies privilege escalation via extra field isAdmin on UserProfile', expected: 'deny' },
  { id: 'DD-06', name: 'Denies backdated createdAt != request.time', expected: 'deny' },
  { id: 'DD-07', name: 'Denies mutating immutable ownerId or createdAt on update', expected: 'deny' },
  { id: 'DD-08', name: 'Denies listing root /users collection', expected: 'deny' },
  { id: 'DD-09', name: 'Denies oversized clipsJson (> 450KB) payload', expected: 'deny' },
  { id: 'DD-10', name: 'Denies invalid sourceType or privacyStatus enum values', expected: 'deny' },
  { id: 'DD-11', name: 'Denies negative durationSec or clipsCount > 100', expected: 'deny' },
  { id: 'DD-12', name: 'Denies invalid path identifier format', expected: 'deny' },
  { id: 'OK-01', name: 'Allows verified owner to create, read, update, and delete own project', expected: 'allow' },
  { id: 'OK-02', name: 'Allows verified owner to sync channels and publish history', expected: 'allow' },
] as const;
