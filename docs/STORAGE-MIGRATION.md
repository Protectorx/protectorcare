# Storage migration, verification and copy-back rollback

`scripts/storage/migrate.mjs` copies a reviewed snapshot between Supabase-compatible Storage APIs. It uses service credentials only from the process environment and never writes them to the manifest. It does not run automatically.

## Safety properties

- A read-only, statement-limited database snapshot lists Storage object IDs, paths, metadata and `public.upload_scans` state.
- Every source object is size-checked and SHA-256 hashed. An existing scan hash must match the bytes.
- Every copied object is downloaded again from the target and hash/size verified.
- Existing target bytes are accepted only when identical. Different content is never overwritten.
- `pending`, `error`, `infected` and manually released `clean` states are copied exactly. Infected content never becomes clean as a side effect of migration.
- At most four objects are copied concurrently; each object has an HTTP timeout and a configurable memory cap.
- Result files contain no credentials and are written with mode `0600`.
- Copy-back uses the same verification in the opposite direction. It does not delete new files or roll back unrelated database writes.

## Staging rehearsal

Use synthetic objects covering clean, pending, scanner error, infected and manual-release states; nested paths; spaces and Unicode; zero-byte and maximum-size objects; and a deliberate target conflict. Credentials below are placeholders read from a staging secret manager, never literal values in shell history.

```bash
export SOURCE_DATABASE_URL='...staging source postgres URL...'
export SOURCE_SUPABASE_URL='https://source-staging.example.test'
export SOURCE_SERVICE_ROLE_KEY='...'
export TARGET_SUPABASE_URL='https://target-staging.example.test'
export TARGET_SERVICE_ROLE_KEY='...'

node scripts/storage/migrate.mjs snapshot storage-source.json
node scripts/storage/migrate.mjs copy storage-source.json storage-results.json
node scripts/storage/migrate.mjs copy --execute storage-source.json storage-results.json
node scripts/storage/migrate.mjs verify storage-source.json
node --test scripts/storage/*.test.mjs
```

The dry run reports the selected object count without copying. The execute run writes a result for every object. Any failed result blocks cutover; fix and rerun the same manifest rather than hiding the failure.

## Live-migration protocol

1. Freeze Storage writes or route them synchronously to both stores. Polling and asynchronous dual-write alone are not enough.
2. Snapshot and copy the full set.
3. Repeat a delta snapshot/copy until no changed object remains. Preserve quarantine rows at each pass.
4. Run `verify` and reconcile object counts, total bytes and every scan status.
5. Exercise signed URL, forced-download, malware release and tenant-isolation parity through both HTTP facades.
6. Only then move read traffic. Keep the source objects and credentials available for the rollback window.

## Copy-back rollback

Stop new writes to the new store or dual-write them. Swap the source/target URL and service-key environment variables, retain the original manifest and run:

```bash
node scripts/storage/migrate.mjs copy --execute storage-source.json storage-copy-back-results.json
node scripts/storage/migrate.mjs verify storage-source.json
```

This copies the verified set back to the original store. For objects written after the first snapshot, capture a fresh delta manifest from the new store and copy it back before reopening traffic. Do not resolve a hash conflict by deletion or forced overwrite: stop, preserve both versions and assign a human owner. A rollback is complete only after application reads, quarantine gates and tenant-isolation tests pass on the original store.
