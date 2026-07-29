# ProtectorCare AV scanner (self-hosted ClamAV)

The malware scanner for uploaded files. It runs **your own** ClamAV in **Sydney (ap-southeast-2 region)** and
shares files with **no third party** — the deliberate opposite of VirusTotal's public API, which would leak
participant PII. The app's upload quarantine (`supabase/functions/scan-upload` → `_shared/av.ts`) calls this
endpoint; until it's live, uploads stay quarantined (fail-closed), so nothing is unsafe in the meantime.

**What's in here** — one small Docker image combining the official ClamAV daemon with a tiny Node HTTP API:

| File | Role |
|---|---|
| `Dockerfile` | Builds the combined image (official `clamav/clamav` + Node wrapper) |
| `server.mjs` | HTTP API: `POST /scan` (multipart `file`) → `{Status: OK\|FOUND\|ERROR}`, `GET /health` |
| `clamd.conf` | clamd config (loopback TCP 3310; only the wrapper talks to it) |
| `start.sh` | Downloads the virus DB, keeps it fresh, runs clamd + the API |
| `fly.toml` | Fly.io deploy (Sydney, always-on) |
| `docker-compose.yml` | Run anywhere / local test — same image |

The response contract is exactly what `_shared/av.ts` expects: `{"Status":"OK"}` clean, `{"Status":"FOUND","Description":"…"}`
infected, anything else → the file stays quarantined.

---

## 1. Generate an auth token (do this first)

The endpoint is on the public internet, so protect it with a bearer token (otherwise anyone could use your
scanner). Generate a long random string:

```powershell
# Windows PowerShell
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 48 | ForEach-Object {[char]$_})
```
```bash
# macOS/Linux
openssl rand -hex 32
```

Keep it handy — it goes in **two** places below (the scanner's `AV_AUTH_TOKEN` and Supabase's `AV_CLAMAV_TOKEN`),
and they must match.

---

## 2. Deploy the scanner

### Option A — Fly.io (recommended: simplest, Sydney, always-warm)

Prereqs: a Fly.io account + [`flyctl`](https://fly.io/docs/flyctl/install/) installed, then `fly auth login`.

```bash
cd clamav
fly launch --no-deploy --copy-config --name protectorcare-av-<yourorg> --region syd
fly secrets set AV_AUTH_TOKEN=<the-token-from-step-1>
fly deploy
```

First boot downloads the ~250 MB virus DB, so `/health` can take a few minutes to go green — that's normal.
Get the URL with `fly status` (it'll be `https://protectorcare-av-<yourorg>.fly.dev`).

> Cost: one always-on `shared-cpu-1x` / 2 GB machine ≈ **~US$15/mo**. clamd needs the 2 GB; don't shrink it.
> Optional: `fly volumes create clamav_db --region syd --size 1` and add a `[mounts]` stanza to keep the DB
> across deploys (skips the re-download).

### Option B — Any Docker host / Sydney VPS

```bash
cd clamav
# set AV_AUTH_TOKEN in docker-compose.yml (uncomment the line), then:
docker compose up -d --build
curl http://localhost:8080/health     # {"status":"ok","clamd":"ClamAV 1.4…"} once ready
```
Put it behind HTTPS (Caddy/nginx/Cloudflare Tunnel) and use that public HTTPS URL for the app. Pick a
Sydney/Australia host to keep participant files in-region.

### Option C — Google Cloud Run (australia-southeast1)

```bash
cd clamav
gcloud run deploy protectorcare-av --source . --region australia-southeast1 \
  --memory 2Gi --min-instances 1 --port 8080 \
  --set-env-vars AV_AUTH_TOKEN=<the-token>
```
`--min-instances 1` keeps clamd warm (don't let it scale to zero, or the DB reloads on every cold start).

---

## 3. Point the app at it (Supabase secrets)

Scanning runs in the Supabase edge function, so the config lives in **Supabase edge-function secrets** — never
in `.env`, never in Vercel, never committed. Dashboard → Project → **Edge Functions → Manage secrets**, or CLI:

```bash
supabase secrets set AV_PROVIDER=clamav
supabase secrets set AV_CLAMAV_URL=https://protectorcare-av-<yourorg>.fly.dev
supabase secrets set AV_CLAMAV_TOKEN=<the-same-token-from-step-1>
```

Then redeploy the scan function so it picks up the secrets:
```bash
supabase functions deploy scan-upload
```

---

## 4. Verify it works (EICAR test)

EICAR is the industry-standard harmless test "virus" — safe to use, every scanner flags it.

```bash
# clean file → {"Status":"OK"}
echo "hello" > clean.txt
curl -s -H "Authorization: Bearer <token>" -F "file=@clean.txt" https://<your-url>/scan

# EICAR test string → {"Status":"FOUND","Description":"…Eicar…"}
printf 'X5O!P%%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*' > eicar.txt
curl -s -H "Authorization: Bearer <token>" -F "file=@eicar.txt" https://<your-url>/scan
```

A `FOUND` on the EICAR file and `OK` on the clean file means the whole chain works. Then upload a real file
through the app and confirm the quarantine clears.

---

## Notes

- **Fail-closed everywhere.** Missing config, a timeout, clamd down, or a too-large file all resolve to a
  non-clean status, so a file is only ever cleared on an explicit `OK`.
- **In-region.** Keep the scanner in Sydney/Australia. Files are sent to it for scanning; hosting it offshore
  would move participant PII offshore.
- **Nothing shared.** clamd matches locally against signatures; unlike VirusTotal, submitted files are never
  uploaded or shared anywhere.
