# Deno dependency and lockfile policy

`supabase/deno.lock` is the integrity and resolution lock for every Deno edge-function source file. It covers HTTPS modules, redirects, npm dependencies and transitive integrity hashes. Commit it; it is not a generated deployment artefact.

## Check a change

```bash
node scripts/deno/deps.mjs check
mapfile -t FILES < <(find supabase/functions -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' \) | sort)
deno cache --config supabase/deno.json --lock supabase/deno.lock --frozen "${FILES[@]}"
```

The inventory covers static imports, dynamic imports and `reference types`. It rejects unapproved HTTPS hosts, unversioned `deno.land/x` imports and direct dependencies missing from the lock. Existing npm-compatible major ranges are safe only because frozen CI fixes their exact resolution; prefer exact versions for new imports. Never bypass the check with a non-literal dynamic URL.

## Update dependencies

The scheduled `Deno dependency updates` workflow resolves npm/esm.sh dependencies, writes candidate pins and a regenerated lock to a branch, and opens one review PR. Normal CI must assess it before merge.

```bash
node scripts/deno/deps.mjs update --write
mapfile -t FILES < <(find supabase/functions -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' \) | sort)
deno cache --config supabase/deno.json --lock supabase/deno.lock --frozen=false --reload "${FILES[@]}"
node scripts/deno/deps.mjs check
```

`deno.land/x` modules remain exact-pinned and require separate release review. Never commit a lock refresh that has not passed the frozen check afterwards.

## Deployment note

This lock is a repository/CI control. Supabase deployment configuration must also be checked during cutover: a host that ignores the lockfile can still resolve a floating source import differently. Record deployed source hashes; locking alone does not prove that the deployed bundle is the reviewed one.
