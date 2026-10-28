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

4. Install the browser once: `npx playwright install chromium`.

## Run

```
npm run help:capture
npm run help:capture -- --persona staff_admin
npm run help:capture -- --only clients,schedule-add-shift
```

Then run `npx vitest run src/test/help-screens.test.ts` and commit `public/help/screens/` and
`src/lib/help/screens.json` together.

## What the script refuses to do

- **Capture real people.** After signing in, each persona's own session must see no non-demo client,
  employee, shift, contact or invoice; otherwise the run stops.
- **Change data.** Every database write (table, storage and function endpoints) is blocked; only
  sign-in and read RPCs go through.
- **Click anything but openers.** Manifest clicks may only open tabs or Add / New / Open / View / Show
  buttons.
- **Record data.** Only labels that appear literally in `src/` are kept, so names and amounts never
  reach the library.

## When to re-run

Whenever the UI changes. `src/test/help-screens.test.ts` fails when a recorded label no longer exists in
the code, which is the signal to re-capture.
