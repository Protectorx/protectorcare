---
title: Client and organisation documents
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [client-management, documents]
routes: [/client-management?tab=documents, /documents]
sources:
  - src/components/client-management/DocumentsTab.tsx
  - src/pages/Documents.tsx
  - src/pages/ClientManagement.tsx
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/components/ProtectedRoute.tsx
  - src/App.tsx
  - src/lib/form-feedback.ts
  - src/hooks/use-print-document.ts
  - src/pages/mobile/portal/Documents.tsx
  - supabase/functions/print-document/index.ts
  - supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260930020100_participant_family_review.sql
  - supabase/migrations/20261029151000_storage_and_audit_ties.sql
  - supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql
covers: [DOC-01, DOC-02]
gaps: [GAP-016, GAP-100, NEW-staff-admin-operations-61, NEW-staff-admin-operations-62, NEW-staff-admin-operations-63, NEW-staff-admin-operations-64]
status: current
last_verified: 444becf
---

# Client and organisation documents

ProtectorCare keeps two separate sets of documents. Client documents belong to one client. They live
on the **Documents** tab of Client Management, where you upload them, print or download them, and choose
which ones the participant can see in their app. Organisation documents are your own files, kept in
folders on the Documents page. The two sets don't share files: a file in a Documents folder never appears
on a client's record, and the other way round. **Request Document** on the client tab doesn't send a
request to anyone; it only adds a placeholder row to the list (see the first task).

## Upload, request or share a client document

### What it's for
Keep a client's files on their record, note a document you are waiting for, and choose which files the participant sees in their app.
Nothing you upload is visible to the participant until you share it.

### Who can do this
- Company admins, managers and platform admins. The Client Management page admits only these roles.
- Sharing into the app is checked again by the server: it needs the company admin or manager role (or
  being the participant's assigned coordinator). A platform admin login without one of those roles can
  upload and request, but can't share.

### Before you start
- The client must already exist in Client Management.
- Sharing only reaches people who can sign in to the participant or family app: the participant's own login, or a family member who has full access.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Admin & Billing** → **Documents** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page menu **Admin & Billing** → **Documents**. Or use the guide's Take me there link. |

Page: `/client-management?tab=documents` · Tab: **Documents** (`?tab=documents`)

### Steps
1. Open Client Management and, in the page menu, click **Admin & Billing**, then **Documents**. `→ /client-management?tab=documents`
2. In **Filter by client**, choose the client.
3. In the box next to it, choose the document type: **General**, **Contract**, **ID Document** or **Report**.
4. To add a file, click **Upload** and choose the file on your computer.
5. To note a document you are still waiting for, click **Request Document** instead.
6. To show an uploaded document in the participant's app, turn on the switch in its **In client app** column. Turn it off again to stop sharing.

### What you see after
- After **Upload**, a short *Document uploaded* message appears and the file is added to the top of the list with the status `uploaded`.
- After you turn the switch on: "Shared — it’s now in the participant’s app". The participant, and any family member with full access, gets a "New document in your app" notification, and the file is listed under "Shared with you" on the Documents screen of their app.
- After you turn the switch off: "No longer shared in the app". The file leaves their app straight away, and nobody is told.
- After **Request Document**, a short *Document requested* message appears and a row named "Pending Upload" with the status `requested` is added. It has no switch, because there is no file to share.
- Before you choose a client, the list shows the newest documents across all your clients, with the client's name in the **Client** column.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load documents." | The list couldn't be read. It also appears every time you choose **All Clients** in the client filter. | Click **Try again**, or choose a single client. To see every client's documents again, reload the page. |
| "Only managers, admins and the participant’s coordinator can share documents." | Your login doesn't have the company admin or manager role, and you aren't the participant's assigned coordinator. | Ask a company admin or a manager to share it. |
| "This document has no file to share yet." | The row has no file of its own in the participant's folder: it's a placeholder, or the file was filed another way (for example, a report sent in by a partner firm). | Share a file you uploaded with **Upload** on this tab. |
| "Couldn't {verb} the {item}. Please try again." | The upload or the request wasn't saved. | Try again. If it keeps failing, reload the page. |
| "That file is too large to upload." | The file is bigger than the file store accepts. | Use a smaller file, for example a compressed PDF. |

### Rules behind it
- Only company admins, managers and platform admins can open Client Management. — *Source:* `src/App.tsx` · `"<Route path="/client-management" element={<ModuleRoute moduleId="client-management" roles={MANAGER_ROLES}>"`
- **Upload** and **Request Document** stay greyed out until you choose one client. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `"disabled={!clientId || clientId === "all"}"`
- The list shows the 50 newest documents, for the chosen client or across all clients. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `".order("created_at", { ascending: false }).limit(50)"`
- The file is stored in that client's own folder of your organisation's file store. In the stored name, characters other than letters, numbers, underscores, dots and dashes become underscores, but the list keeps the name as you chose it. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `"file.name.replace(/[^\w.-]+/g, "_")"` ; `src/components/client-management/DocumentsTab.tsx` · `"keeps the name as the user chose it, for display."`
- Each upload is written to the audit log. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `"logAuditAction(tenantId, user?.id, "uploaded", "client_document""`
- **Request Document** only records a row named "Pending Upload" with the status requested and no file. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `"file_name: "Pending Upload","` ; `src/components/client-management/DocumentsTab.tsx` · `"status: "requested","`
- Every new document starts hidden from the participant's app, whoever adds it. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"new.shared_with_client := false; new.shared_at := null; new.shared_by := null;"`
- Sharing is allowed for company admins, managers and the participant's assigned coordinator, and never for an auditor login. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"CREATE OR REPLACE FUNCTION public._may_share_client_documents(_uid uuid, _tenant uuid, _client_id uuid)"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"and (public.has_role(_uid, 'manager'::app_role) or public.has_role(_uid, 'company_admin'::app_role)"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"and not public.current_user_is_auditor()"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"where ca.user_id = _uid and ca.client_id = _client_id and ca.is_active and ca.tenant_id = _tenant));"`
- Only a document with a file stored in that participant's own folder can be shared. Placeholders, and files filed elsewhere, can't. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"select coalesce(_d.status, '') <> 'requested' and nullif(btrim(coalesce(_d.file_path, '')), '') is not null"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"and _d.file_path like 'client-docs/' || _d.tenant_id::text || '/' || _d.client_id::text || '/%';"`
- Sharing notifies the participant's own login and family members with full access. Family members without full access can't open the app's Documents screen at all. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"'New document in your app'"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"(_scope = 'visits' or (f.access_scope = 'full' and f.access_scope_set_at is not null))"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if v.vrole = 'family' and v.vscope <> 'full' then"`
- Each share and each unshare is written to the audit log. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"case when d.shared_with_client then 'client_document_shared' else 'client_document_unshared' end"`
- The switch is the only way to share: a direct change to a document's sharing is refused. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"raise exception 'use_staff_set_document_shared';"`

### Not available
> **Request Document** doesn't ask anyone for anything. It only adds a "Pending Upload" row to this list: the participant, their family and your team aren't notified, the row doesn't appear in their app, and uploading the file later adds a separate row, so the placeholder stays `requested`. Ask for the document yourself, then upload it when it arrives. (NEW-staff-admin-operations-62)

> Choosing **All Clients** in the client filter shows "Couldn’t load documents." instead of every client's documents. Reload the page to see the newest documents across all clients. (NEW-staff-admin-operations-61)

> You can't delete a document, or change its client or type, on this tab. A file uploaded to the wrong client stays on that client's list; leave it unshared. (NEW-staff-admin-operations-64)

> Managers have no sidebar link to Client Management. Use Ctrl+K (Cmd+K on a Mac) and choose **Client Management** under **Navigation**, or this guide's Take me there link. (GAP-016)

### Related
- Guide `create-client` (add the client before you file documents for them)
- [Print or download a client document](#print-or-download-a-client-document)
- [Open Client Management](client-management-tour.md#open-client-management)
- [Open a tab straight from a link](client-management-tour.md#open-a-tab-straight-from-a-link)
- When a participant asks for a copy of a document from their app, the request arrives on the Portals page, under Requests, where you share one of their filed documents in reply.

### Help guide
```help-guide
id: client-documents-share
version: 1
keywords: [document, documents, client documents, upload, upload document, share, share with client, client app, participant app, request document, in client app]
roles: [platform_admin, company_admin, manager]
modules: [client-management]
surface: desktop
route: /client-management?tab=documents
lead: Request Document only adds a placeholder row; it doesn't ask the participant or anyone else for the document.
checks:
  - file: src/components/client-management/DocumentsTab.tsx
    text: reportSaveSuccess("Document", "uploaded")
  - file: src/components/client-management/DocumentsTab.tsx
    text: reportSaveSuccess("Document", "requested")
```

## Print or download a client document

### What it's for
Print a client's document, or save a copy to your computer, from the client's Documents tab.

### Who can do this
- Company admins, managers and platform admins. The Client Management page admits only these roles.

### Before you start
- The document must have been uploaded. Placeholder rows ("Pending Upload") have no file, and rows filed another way show no print or download icons here.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **Client Management**, then in the page menu **Admin & Billing** → **Documents** |
| Manager | There is no sidebar link. Press Ctrl+K (Cmd+K on a Mac), choose **Client Management** under **Navigation**, then in the page menu **Admin & Billing** → **Documents** |

Page: `/client-management?tab=documents` · Tab: **Documents** (`?tab=documents`)

### Steps
1. Open Client Management and, in the page menu, click **Admin & Billing**, then **Documents**. `→ /client-management?tab=documents`
2. To narrow the list, choose the client in **Filter by client**.
3. To print, click the printer icon in the document's **Action** column.
4. To save a copy, click the download icon next to it.

### What you see after
- Print opens the document in a new browser tab. A PDF opens in your browser's viewer, which has its own print button.
- Download saves the file to your computer under the name shown in the list.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Pop-up blocked — allow pop-ups for this site to view & print." | Your browser stopped the new tab from opening. | Allow pop-ups for ProtectorCare in your browser, then click the printer icon again. |
| "Print failed" | The print service couldn't open the document. | Try again. If it keeps failing, download the file and print it from your computer. |
| "Download failed" | The file couldn't be fetched from the file store. | Try again. If it keeps failing, reload the page. |

### Rules behind it
- The print and download icons appear only on documents with the status uploaded that have a file. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `"{d.file_path && d.status === "uploaded" && ("`
- Print opens a link to the stored file that stops working after 10 minutes. — *Source:* `supabase/functions/print-document/index.ts` · `"createSignedUrl(path, 600); // 10 min"`
- Before it opens anything, the print service checks that the document belongs to your organisation and that its file is in your organisation's part of the file store. — *Source:* `supabase/functions/print-document/index.ts` · `".eq(spec.tenantCol, tenantId)"` ; `supabase/functions/print-document/index.ts` · `"if (!storedDocumentPathOk(table, path, tenantId)) {"`
- Each print is recorded. — *Source:* `supabase/functions/print-document/index.ts` · `"await db.from("print_jobs").insert({"`
- Download reads the file straight from the file store, which lets a login read only its own organisation's files. — *Source:* `src/components/client-management/DocumentsTab.tsx` · `"supabase.storage.from("files").download(path)"` ; `supabase/migrations/20261029151000_storage_and_audit_ties.sql` · `"using (bucket_id = 'files' and public.file_belongs_to_my_tenant(name));"`

### Related
- [Upload, request or share a client document](#upload-request-or-share-a-client-document)

## Store files in Documents

### What it's for
Keep your organisation's own files in folders on the Documents page.
Files always go inside a folder: the top level of the page holds folders only.

### Who can do this
- Company admins, managers and platform admins, when your organisation has the Documents module switched
  on. The page's route admits only these roles.

### Before you start
- Your organisation has the **Documents** module switched on.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Finance** → **Documents** |
| Manager | Sidebar → **Operations** → **Documents** |

Page: `/documents`

### Steps
1. In the sidebar, click **Documents**. `→ /documents`
2. Click **New Folder**.
3. Type a name in **Folder name**, then click **Create**.
4. Click the folder's row in the table to open it.
5. Click **Upload File** and choose the file on your computer.
6. Click **← Back** to return to the top level.

### What you see after
- After **Create**, a short *Folder created* message appears and the folder is listed with the type **Folder**. If you are inside a folder when you click **New Folder**, the new folder is made inside it.
- While the file uploads, the button reads **Uploading…**. Then a short *File uploaded* message appears and the file is listed in the folder with its file type and the date.
- An empty folder, or a page with no folders yet, shows "No documents yet".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't {verb} the {item}. Please try again." | The folder or the file wasn't saved. | Try again. If a file keeps failing, rename it using only letters, numbers, dots, dashes and underscores, then upload it again. |
| "That file is too large to upload." | The file is bigger than the file store accepts. | Use a smaller file. |
| "{module} is not switched on" | The Documents module is switched off for your organisation. | A company admin switches it on in App Store. Managers: ask a company admin. |

### Rules behind it
- Only company admins, managers and platform admins can open the page, and only when the Documents module is on. — *Source:* `src/App.tsx` · `"<Route path="/documents" element={<ModuleRoute moduleId="documents" roles={MANAGER_ROLES}>"`
- Company admins find Documents under Finance; managers find it under Operations. — *Source:* `src/components/AppSidebar.tsx` · `"{ key: "finance", label: "Finance", categories: ["finance"] }"` ; `src/lib/modules.ts` · `"{ id: "documents", name: "Documents","` ; `src/lib/provider-workspace.ts` · `"{ key: "ops", label: "Operations", moduleIds: ["documents","`
- Files live inside folders: the top level lists folders only, so **Upload File** appears only once a folder is open. — *Source:* `src/pages/Documents.tsx` · `"Root has folders only; files live inside a folder."`
- **← Back** always returns to the top level, not to the folder one level up. — *Source:* `src/pages/Documents.tsx` · `"onClick={() => setCurrentFolder(null)}"`
- Folders are listed in name order, and files newest first. — *Source:* `src/pages/Documents.tsx` · `"supabase.from("document_folders").select("*").order("name")"` ; `src/pages/Documents.tsx` · `".order("created_at", { ascending: false });"`
- Folders belong to your whole organisation: everyone who can open the page sees the same folders. — *Source:* `supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql` · `"CREATE POLICY "Tenant isolation" ON public.document_folders FOR ALL TO authenticated"`
- A file is stored in your organisation's own part of the file store, under the file's own name, unchanged. — *Source:* `src/pages/Documents.tsx` · `"/documents/${currentFolder}/${Date.now()}-${file.name}"` ; `supabase/migrations/20261029151000_storage_and_audit_ties.sql` · `"if v_segs[1] = v_tenant::text then"`

### Not available
> Files in a folder are listed by name, type and date only. You can't open, download, rename or delete a file on this page, and you can't rename or delete a folder. (NEW-staff-admin-operations-63)

> The **E-Signatures** button at the top of the page opens U-Sign, which these pages don't cover yet. It opens only when your organisation has the U-Sign module switched on. (GAP-100)

### Related
- [Upload, request or share a client document](#upload-request-or-share-a-client-document) (files that belong to one client)

### Help guide
```help-guide
id: org-documents-folders
version: 1
keywords: [documents, folder, folders, files, upload, upload file, new folder, file store, organisation documents]
roles: [platform_admin, company_admin, manager]
modules: [documents]
surface: desktop
route: /documents
lead: Files you upload here can't be opened or downloaded from this page yet.
checks:
  - file: src/pages/Documents.tsx
    text: reportSaveSuccess("Folder", "created")
  - file: src/pages/Documents.tsx
    text: reportSaveSuccess("File", "uploaded")
```
