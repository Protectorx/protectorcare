---
title: "Your profile, notifications and appearance"
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
routes: [/settings?tab=profile, /settings?tab=notifications, /settings?tab=appearance]
sources:
  - src/pages/Settings.tsx
  - src/components/NotificationPreferences.tsx
  - src/components/AccountMenu.tsx
  - src/components/AppSidebar.tsx
  - src/components/help/HelpAssistantAiCard.tsx
  - src/lib/help/ai-model.ts
  - src/lib/i18n.tsx
  - src/components/ProtectedRoute.tsx
  - src/main.tsx
  - supabase/functions/ai-assistant/help.ts
  - supabase/functions/_shared/pii-redact.ts
  - supabase/migrations/20260312130343_d64c912d-8c2f-49c8-9ad5-b1741613dca6.sql
  - supabase/migrations/20260405113214_c88f89fd-6017-46af-9aec-621f733d5f00.sql
  - supabase/migrations/20261002040400_shift_swap_colleague_accept.sql
  - supabase/migrations/20261028130000_cross_tenant_function_guards.sql
  - supabase/migrations/20261029152000_external_ids_and_audit_ties.sql
covers: [notification-preferences]
gaps: [GAP-031, GAP-067, NEW-shared-31, NEW-shared-32]
status: current
last_verified: 444becf
---

# Your profile, notifications and appearance

The **Profile**, **Notifications** and **Appearance** tabs of Settings hold the choices that belong to you
rather than to your organisation: your name and picture, a read-only card that shows which AI the help
assistant uses, your notification preferences, the light or dark theme, and a language box. Every
back-office role sees these three tabs. Two of these controls don't yet do what their names suggest: the
notification switches and the language box. Each task below says exactly what happens.

## Change your name or profile picture

### What it's for
Change the name and picture shown on your login. Use it when your name is wrong or you want a photo
instead of your initials.

### Who can do this
- Any back-office role (platform admin, company admin, manager, employee or viewer) in an organisation workspace. The **Profile** tab is shown to every role, and you can change only your own name and picture.

### Before you start
- To change your picture, have a JPEG, PNG, GIF or WebP image under 5 MB ready.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** (it opens on the **Profile** tab) |
| Any back-office role, from the sidebar | At the bottom of the sidebar, click your name (the **Settings menu**) → **Settings & Admin** |

Page: `/settings?tab=profile` · Tab: **Profile** (`?tab=profile`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Stay on the **Profile** tab. `→ /settings?tab=profile`
3. In **Profile Information**, type your name in **Full Name**.
4. Click **Save Changes**.
5. To change your picture, point at the round picture (or your initials) at the top of the card and click the camera icon that appears.
6. Choose the image. It uploads straight away, so you don't need to click **Save Changes** for it.

### What you see after
- "Profile updated": your new name is saved.
- "Avatar updated": your new picture is saved and shows on the card.
- The Account menu and the sidebar can keep showing your old name or picture until you reload the page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Failed to update profile" | Your name couldn't be saved, for example because the connection dropped. | Check your connection and click **Save Changes** again. |
| "Only JPEG, PNG, GIF and WebP images are allowed" | The file you chose isn't one of those image types. | Save the image as a JPEG or PNG and choose it again. |
| "File size must be under 5MB" | The image is larger than 5 MB. | Choose a smaller image, or shrink it first. |
| "Upload failed" | The picture couldn't be uploaded. | Try again. If it keeps failing, check the file type and size. |
| "Failed to save avatar" | The picture uploaded, but your profile couldn't be updated to use it. A message from the server can appear in its place. | Choose the image again. |

### Rules behind it
- Your email address is shown but can't be changed here. — *Source:* `src/pages/Settings.tsx` · `"Email cannot be changed"`
- **Save Changes** saves only your name. Your picture is saved the moment you choose the file. — *Source:* `src/pages/Settings.tsx` · `"{ full_name: fullName, updated_at: new Date().toISOString() }"` ; `src/pages/Settings.tsx` · `"onChange={handleAvatarUpload}"`
- The image type and size are checked in your browser first, and the picture store refuses any other type or a larger file as well. — *Source:* `src/pages/Settings.tsx` · `"if (file.size > 5 * 1024 * 1024)"` ; `supabase/migrations/20261028130000_cross_tenant_function_guards.sql` · `"allowed_mime_types = array['image/jpeg', 'image/png', 'image/gif', 'image/webp']"`
- You can change only your own profile, and only its name, picture and time of change. — *Source:* `supabase/migrations/20260312130343_d64c912d-8c2f-49c8-9ad5-b1741613dca6.sql` · `"USING (id = auth.uid())"` ; `supabase/migrations/20261029152000_external_ids_and_audit_ties.sql` · `"grant update (full_name, avatar_url, updated_at) on public.profiles to authenticated;"`
- Your picture is kept in a private store and shown to signed-in people only. — *Source:* `src/pages/Settings.tsx` · `"The avatars bucket is private"`
- Provider-portal and firm logins that have no organisation workspace are sent back to their portal before Settings opens. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("provider") && !tenant) {"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("partner") && !tenant) {"`

### Not available
> If your login has no organisation workspace (some provider-portal and firm logins), Settings doesn't open for you, so you can't change your name or picture here. (GAP-067)

### Related
- Guide `update-my-details` (the hand-written in-app guide for the same task)
- [See which AI the help assistant uses](#see-which-ai-the-help-assistant-uses)

## See which AI the help assistant uses

### What it's for
Check whether the help assistant (the ? button) uses AI for you, what it runs on and which model. The card
reports what ProtectorCare's server says; there is nothing to switch on it.

### Who can do this
- Any back-office role in an organisation workspace sees the **Help assistant AI** card on the **Profile** tab. It is read-only for everyone.
- Only company admins and platform admins also see a link to **AI connection**, where the organisation's own AI account is set up.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** (it opens on the **Profile** tab) |
| Any back-office role, from the sidebar | At the bottom of the sidebar, click your name (the **Settings menu**) → **Settings & Admin** |

Page: `/settings?tab=profile` · Tab: **Profile** (`?tab=profile`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Stay on the **Profile** tab. `→ /settings?tab=profile`
3. Scroll down past **Profile Information** to the **Help assistant AI** card.
4. Read the badge beside the heading, then the rows **AI used**, **Model**, **Written answers** and **Guide picker**.

### What you see after
- "AI in use" or "AI not in use" beside the heading: whether the help assistant would use AI for you today.
- **AI used** says what it runs on: "ProtectorCare AI (Anthropic)", "ProtectorCare AI (Ollama)", "Your organisation's own AI connection" or "None — AI isn't set up". When the organisation's own connection is failing, the row adds "not working".
- **Model** names the model the questions are sent to, for example "Claude Haiku 4.5", or shows a dash when there is none.
- **Guide picker** says "On — when your words match no guide, AI picks the closest guides." or "Off — {reason}.", where the reason says why, for example "the AI Assistant module is off for your organisation" or "your organisation's monthly AI allowance is used up".
- At the bottom, company admins and platform admins see "To run it on your own AI account instead, set up" followed by an **AI connection** link. Everyone else sees "A company admin can switch it to your organisation's own AI account under AI connection."
- While the check runs, the card shows "Checking what the help assistant runs on…".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't check which AI the help assistant uses: {reason}." | The check didn't get an answer. The end of the message says why, for example that your session has expired, that ProtectorCare couldn't be reached, or that the check took too long. | Click **Try again**. If your session has expired, sign in again first. |

### Rules behind it
- The card shows the server's own answer, worked out by the same code the help assistant's AI calls use. A failed check is shown as an error, never as a guess. — *Source:* `src/lib/help/ai-model.ts` · `"A failed check is an error state on the page, never a fallback guess."`
- Only organisation staff, and external auditors, get an answer. An auditor's card always says AI is off. — *Source:* `supabase/functions/ai-assistant/help.ts` · `"Help assistant status is for organisation staff."` ; `src/lib/help/ai-model.ts` · `"read-only access doesn't use AI answers"`
- The guide picker runs only when AI is set up and working, the AI Assistant module is on and your organisation has AI allowance left. — *Source:* `supabase/functions/ai-assistant/help.ts` · `"guide_picker_available: usable && !readOnly && moduleOn && allowanceLeft,"`
- Email addresses, phone and other long numbers, account numbers and dates are removed from your question before the AI sees it. Names and street addresses are not, so don't type client names or personal details. — *Source:* `supabase/functions/_shared/pii-redact.ts` · `"What it can NOT catch, by design: people's names and street addresses."`
- The **AI connection** link is shown only to company admins and platform admins. — *Source:* `src/pages/Settings.tsx` · `"<HelpAssistantAiCard canManageAi={hasRole("company_admin") || hasRole("platform_admin")} />"`

### Not available
> The **Written answers** row shows "Not offered — written answers haven't been set up for your pages." (or Off), because written answers need screens of this app that haven't been captured yet. For now the help assistant answers from its built-in guides. (GAP-031)

### Related
- [Change your name or profile picture](#change-your-name-or-profile-picture)
- [The help assistant](help-assistant.md): asking it a question, and what it will and won't do

## Set your notification preferences

### What it's for
Record, for each kind of event, whether you want to hear about it in the app and by email. Turning a
switch off doesn't stop that notification yet (see Not available below).

### Who can do this
- Any back-office role in an organisation workspace. The **Notifications** tab is shown to every role, and your choices belong to your login alone: nobody else can see or change them.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Notifications** tab |
| Any back-office role, from the sidebar | At the bottom of the sidebar, click your name (the **Settings menu**) → **Settings & Admin** → **Notifications** tab |

Page: `/settings?tab=notifications` · Tab: **Notifications** (`?tab=notifications`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Notifications** tab. `→ /settings?tab=notifications`
3. In **Notification Preferences**, find the event in the **Event** column: **Invoice Overdue**, **Task Assigned**, **Approval Request**, **Deal Won**, **Leave Request**, **Low Stock Alert** or **New Message**.
4. Click the switch in the in-app column or the email column to turn it on or off.

### What you see after
- The switch moves to your choice once it is saved. No message appears.
- Every switch starts on. A switch you have never touched counts as on.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Failed to update preference" | Your choice couldn't be saved, so the switch stays where it was. | Check your connection and click the switch again. |

### Rules behind it
- A switch you have never changed counts as on. — *Source:* `src/components/NotificationPreferences.tsx` · `"return pref ? pref.is_enabled : true; // default enabled"`
- Each switch is saved on its own as soon as you click it, against your login only, and nobody else can read or change your choices. — *Source:* `supabase/migrations/20260405113214_c88f89fd-6017-46af-9aec-621f733d5f00.sql` · `"USING (user_id = auth.uid())"`
- The list is the same for every role and every organisation, so it includes events such as **Deal Won** and **Low Stock Alert** from parts of ProtectorCare your organisation may not use. — *Source:* `src/components/NotificationPreferences.tsx` · `"{ key: "deal_won", label: "Deal Won", description: "When a deal is marked as won" },"`
- The only saved notification preference that anything in ProtectorCare reads is a shift-swap text-message opt-out, and this screen doesn't offer it: it has in-app and email switches only. — *Source:* `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql` · `"p.event_type = 'shift_swap' and p.channel = 'sms'"` ; `src/components/NotificationPreferences.tsx` · `"const CHANNELS = ["in_app", "email"] as const;"`

### Not available
> Turning a switch off doesn't stop anything yet. ProtectorCare saves your choice, but nothing that sends notifications or emails reads it, so whatever you were already being sent, in the app or by email, keeps coming. (NEW-shared-31)

### Related
- Guide `notification-preferences` (the hand-written in-app guide for this screen). It overstates what the switches do: it says they turn each notification on or off, which they don't yet (NEW-shared-31).
- [Messages and notifications](messages-and-notifications.md): reading and clearing what the bell shows
- [Switch between light and dark mode](#switch-between-light-and-dark-mode)

## Switch between light and dark mode

### What it's for
Choose the light or the dark colour theme for ProtectorCare in the browser you are using.

### Who can do this
- Any back-office role in an organisation workspace. The **Appearance** tab is shown to every role.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Appearance** tab |
| Any back-office role, from the sidebar | At the bottom of the sidebar, click your name (the **Settings menu**) → **Settings & Admin** → **Appearance** tab |

Page: `/settings?tab=appearance` · Tab: **Appearance** (`?tab=appearance`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Appearance** tab. `→ /settings?tab=appearance`
3. In **Theme**, turn **Dark Mode** on for the dark theme, or off for the light theme.

### What you see after
- The whole app changes colour straight away. There is nothing to save and no message appears.
- The theme stays when you reload the page or sign in again in the same browser.

### If something goes wrong
There are no error messages for this switch. If another browser or device shows a different theme, that is
expected: each browser keeps its own choice.

### Rules behind it
- Your choice is kept in this browser only, not on your login. — *Source:* `src/pages/Settings.tsx` · `"localStorage.setItem("theme", "dark")"`
- Until you choose, the app follows your device's own light or dark setting. — *Source:* `src/main.tsx` · `"(prefers-color-scheme: dark)"`
- The theme changes as soon as you click the switch. — *Source:* `src/pages/Settings.tsx` · `"<Switch checked={darkMode} onCheckedChange={toggleTheme} />"`

### Related
- Guide `dark-mode` (the hand-written in-app guide for the same task)
- [Choose a language](#choose-a-language)

## Choose a language

### What it's for
Pick a language in the **Language** box. Today this changes only the direction of the page (Arabic lays it
out right to left); the words stay in English.

### Who can do this
- Any back-office role in an organisation workspace. The **Appearance** tab is shown to every role.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Appearance** tab |
| Any back-office role, from the sidebar | At the bottom of the sidebar, click your name (the **Settings menu**) → **Settings & Admin** → **Appearance** tab |

Page: `/settings?tab=appearance` · Tab: **Appearance** (`?tab=appearance`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Appearance** tab. `→ /settings?tab=appearance`
3. In **Language & Region**, open the **Language** box.
4. Choose **English**, **Español**, **Français**, **Deutsch**, **Português** or **العربية**.

### What you see after
- No message appears. The box shows your choice, and this browser remembers it.
- If you choose **العربية**, the page is laid out right to left. Choose **English** to go back.

### If something goes wrong
No error messages are shown for this setting.

### Rules behind it
- Your choice is kept in this browser only. — *Source:* `src/lib/i18n.tsx` · `"localStorage.setItem("nexus_locale", newLocale);"`
- Choosing a language sets the page's language and text direction, and only Arabic is right to left. — *Source:* `src/lib/i18n.tsx` · `"{ code: "ar", name: "العربية", dir: "rtl" },"` ; `src/lib/i18n.tsx` · `"document.documentElement.dir = dir;"`
- The direction is applied only at the moment you choose. When the page loads, the saved language is read back into the box but the direction is not set again. — *Source:* `src/lib/i18n.tsx` · `"return localStorage.getItem("nexus_locale") || "en";"`

### Not available
> Choosing a language doesn't translate ProtectorCare: no screen uses the translations yet, so every page stays in English. The right-to-left layout for العربية also lasts only until you reload the page, even though the box still shows your choice. (NEW-shared-32)

### Related
- [Switch between light and dark mode](#switch-between-light-and-dark-mode)
