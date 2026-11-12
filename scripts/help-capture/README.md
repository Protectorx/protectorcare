# Help screen capture

Builds the help assistant's screen library: a screenshot of each screen in `manifest.mjs` and the
position of every button, tab, link and field on it. Output: `public/help/screens/<id>.jpg` and
`src/lib/help/screens.json`. The assistant only ever answers from these screens, and boxes the button
it is talking about on the screenshot.

## One-time setup

1. **A demo-only organisation.** Create a new organisation through normal sign-up; onboarding fills it
   with demo data (fictional people, all flagged `is_demo_data`). Use it for nothing else.
2. **One demo login per persona** in that organisation (and, for plan manager / support coordinator /
   provider, a demo business entity linked to it), **with MFA off**:

   | Persona (manifest key) | Account | Env prefix |
   | --- | --- | --- |
   | `staff_admin` | company admin of the demo organisation | `HELP_CAPTURE_ADMIN` |
   | `staff_employee` | an employee of the demo organisation | `HELP_CAPTURE_EMPLOYEE` |
   | `plan_manager` | member of a demo plan-management entity | `HELP_CAPTURE_PM` |
   | `support_coordinator` | member of a demo support-coordination entity | `HELP_CAPTURE_SC` |
   | `provider` | member of a demo provider / subcontractor | `HELP_CAPTURE_PROVIDER` |
   | `worker` | a demo worker with a web login | `HELP_CAPTURE_WORKER` |

3. Put the logins in your local `.env` (never commit them):

   ```
   HELP_CAPTURE_ADMIN_EMAIL=...
   HELP_CAPTURE_ADMIN_PASSWORD=...
   # …one pair per persona; a persona without a pair is skipped
   # HELP_CAPTURE_BASE_URL=https://protectorcare.vercel.app   (default)
   ```

   `.env.example` lists every `HELP_CAPTURE_*` name with no values. The capture also needs
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in the same `.env`. Use a staging base URL
   if you have one; the default is production.

4. Install the browser once: `npx playwright install chromium`.

## Run

```
npm run help:capture
npm run help:capture -- --persona staff_admin
npm run help:capture -- --only clients,schedule-add-shift
```

After a run, do all of this (the order matters):

1. Regenerate the edge function's copy of the library:
   `npx vitest run src/test/help-screen-allowlist.test.ts -u`
   This rewrites `supabase/functions/ai-assistant/screen-allowlist.data.ts` from `screens.json`.
2. Run `npx vitest run src/test/help-screens.test.ts src/test/help-screen-allowlist.test.ts`.
3. Commit together, in one commit: `public/help/screens/`, `src/lib/help/screens.json` and
   `supabase/functions/ai-assistant/screen-allowlist.data.ts`. Committing `screens.json` without the
   regenerated data file makes the allow-list test fail.
4. Deploy the `ai-assistant` edge function. The server only lets the screens in its own copy reach the
   model, so until it is deployed the new screens are refused there even though the app shows them.

## What the script refuses to do

- **Capture real people.** After signing in, each persona's own session must see no non-demo client,
  employee, shift, contact or invoice; otherwise the run stops.
- **Change data.** Every POST, PUT, PATCH or DELETE to the Supabase API is aborted, except sign-in
  and the RPCs in `READ_RPCS` (`manifest.mjs`). The list fails closed: an RPC that is not on it is
  aborted and its name is logged (`BLOCKED unknown RPC <name>`, and a summary at the end of the run).
  See "The read-RPC allow-list" below.
- **Click anything but openers.** Manifest clicks may only open tabs or Add / New / Open / View / Show
  buttons.
- **Record data.** Only labels that appear literally in `src/` are kept, so names and amounts never
  reach the library.

## The read-RPC allow-list

Supabase reads some data through RPCs, and an RPC is a POST, so the script cannot tell a read from a
write by its method. `READ_RPCS` in `manifest.mjs` names the RPCs allowed through.

- It was written by hand, not from a capture run. It holds only RPCs that `src/` calls and whose latest
  definition in `supabase/migrations` is declared `STABLE` with no insert, update or delete in its body.
  PostgreSQL refuses writes inside a `STABLE` function.
- Some read-looking RPCs are not on it because they are not declared `STABLE` (for example several
  `get_pm_*` and `get_sc_*` ones). The page that calls one still loads, but the data from that call is
  missing from the screenshot. You will see `BLOCKED unknown RPC <name>` in the output.
- To add one: read the function body, confirm it only reads, add its name to `READ_RPCS`, and capture
  again. `help-screens.test.ts` checks the list is well-formed and that every name is called in `src/`.
- The decision logic is `classifyRequest` in the same file, with its own unit tests.

## When to re-run

Whenever the UI changes. `src/test/help-screens.test.ts` fails when a recorded label no longer exists in
the code, which is the signal to re-capture.
