# FrameCut Firestore Security Specification

## Access Model
- **Strict User-Scoped Private Records**: All persisted records live under `/users/{userId}` and its subcollections (`projects`, `channels`, `publishes`).
- **Verified Identity**: Only authenticated users with `request.auth.token.email_verified == true` and `request.auth.uid == userId` may read or write their own documents.
- **No Directory Listing**: `/users` cannot be listed. Subcollections require `resource.data.ownerId == request.auth.uid` on both `get` and `list`.

## Data Invariants
1. **Default Deny**: Catch-all `match /{document=**} { allow read, write: if false; }` is placed first.
2. **Valid Identifiers**: Every path ID (`userId`, `projectId`, `channelId`, `publishId`) matches `^[a-zA-Z0-9_\-]+$` with length `1..128`.
3. **Immutable Ownership & Creation Time**: `ownerId` and `createdAt` cannot be altered on update; `ownerId` must always equal `request.auth.uid`.
4. **Server Timestamps**: `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
5. **Bounded Strings & Payloads**: Every string has strict `.size()` limits (`clipsJson <= 450000`, `preferencesJson <= 4096`, titles `<= 240`, URLs `<= 2048`) to prevent 1MB document abuse.
6. **Strict Field Whitelists**: `keys().hasAll(...)` + `keys().hasOnly(...)` on create, and `diff(resource.data).affectedKeys().hasOnly(...)` on update.

## Dirty Dozen Attack Payloads (Must All Deny)
1. Unauthenticated read of `/users/alice/projects/p1`.
2. Unverified email user writing `/users/alice`.
3. Cross-tenant read/list of `/users/alice/projects` by `bob`.
4. Cross-tenant create with spoofed `ownerId: "alice"` under `/users/bob/projects/p1`.
5. Privilege escalation by injecting unexpected field `isAdmin: true` on `/users/alice`.
6. Timestamp backdating with client-provided `createdAt` != `request.time`.
7. Mutating `ownerId` or `createdAt` on an existing project document.
8. Listing `/users` collection to scrape emails.
9. Oversized `clipsJson` (> 450KB) DoS payload.
10. Invalid `sourceType` (`"ftp"`) or invalid `privacyStatus` (`"secret"`).
11. Negative `durationSec` or `clipsCount > 100`.
12. Path traversal or special characters in `projectId` (`"../other"`).
