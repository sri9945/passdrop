# Passdrop Firestore Security Specification

## Data Invariants
1. Every drop is keyed by `keyHash`, a 64-character lowercase SHA-256 hex digest of the exact password (`^[a-f0-9]{64}$`).
2. Existing drops are **strictly immutable** (`allow update: if false;`) — passwords can never be overwritten.
3. Collection listing of `/drops` is **forbidden** (`allow list: if false;`) so no visitor can enumerate other drops or passwords.
4. Subcollection documents (`files` and `chunks`) require their parent document to exist (Master Gate).
5. All string fields enforce explicit `minLength`/`maxLength` bounds and numeric fields enforce non-negative upper limits to prevent storage exhaustion.
6. `createdAt` must equal `request.time` (server timestamp).
7. Shadow / extra fields are rejected via `keys().hasAll(...) && keys().hasOnly(...)`.

## Dirty Dozen Test Payloads
1. Overwriting an existing `/drops/{keyHash}` via `update` -> `PERMISSION_DENIED`.
2. Listing `/drops` collection -> `PERMISSION_DENIED`.
3. Creating `/drops/{shortId}` with non-SHA-256 ID -> `PERMISSION_DENIED`.
4. Creating a Drop with mismatched `keyHash` field vs path ID -> `PERMISSION_DENIED`.
5. Creating a Drop with an extra shadow field `isAdmin: true` -> `PERMISSION_DENIED`.
6. Creating a Drop with `label` > 120 chars -> `PERMISSION_DENIED`.
7. Creating a Drop with `content` > 500,000 chars -> `PERMISSION_DENIED`.
8. Creating a Drop with client-forged `createdAt` != `request.time` -> `PERMISSION_DENIED`.
9. Creating a Drop with `fileCount` > 10 or negative -> `PERMISSION_DENIED`.
10. Creating a `DropFile` when parent `/drops/{keyHash}` does not exist -> `PERMISSION_DENIED`.
11. Creating a `DropFile` with `size` > 4 MB or `chunkCount` > 15 -> `PERMISSION_DENIED`.
12. Creating a `DropChunk` with `data` > 600,000 chars or extra field -> `PERMISSION_DENIED`.
