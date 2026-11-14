// GENERATED FILE — do not edit. Built from docs/platform/staff-admin/setup/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- staff-admin/setup
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "white-label-logo",
    "version": 1,
    "title": "Add your logo and provider name",
    "summary": "Upload your organisation's logo and set the provider name people see in ProtectorCare.",
    "keywords": [
      "logo",
      "brand",
      "branding",
      "white label",
      "white-label",
      "provider name",
      "organisation name"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin/white-label",
    "when": [
      "Have your logo ready as an image file of 2 MB or less.",
      "Decide on the provider name: 2 to 120 characters. Saving it renames your organisation everywhere in ProtectorCare."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click White-label.",
        "route": "/admin/white-label"
      },
      {
        "text": "To add or replace the logo, click the box under Provider logo (it says Drop provider logo until a logo is set) and choose your image file."
      },
      {
        "text": "Wait until the logo shows in the box and in Live preview."
      },
      {
        "text": "To take the logo off instead, click Remove logo."
      },
      {
        "text": "Type your organisation's name in Provider name, if it needs changing."
      },
      {
        "text": "Check the App header and Tax invoice samples in Live preview."
      },
      {
        "text": "Click Save branding."
      }
    ],
    "notes": [
      "\"Logo uploaded — save to apply it.\" — the file is stored, but nobody sees the new logo until you click Save branding.",
      "\"Branding saved — audit-logged. The logo shows in the app header now; the new name appears on your next page load.\" — the logo shows at the top of your sidebar straight away, and the change is recorded in your organisation's audit log. Others in your organisation see the new name the next time they load a page.",
      "Under Verification you see Verified with ProtectorCare or Verification pending. While it is pending, the page adds \"Until then workers and clients see ProtectorCare.\"",
      "Dragging a file onto the logo box doesn't upload it, even though the box says Drop provider logo. Click the box and choose the file instead."
    ],
    "errors": [
      {
        "message": "Choose an image file.",
        "meaning": "The file you picked isn't an image. Nothing was uploaded.",
        "fix": "Choose an image file of your logo."
      },
      {
        "message": "Logos must be 2 MB or smaller.",
        "meaning": "The image is bigger than 2 MB. Nothing was uploaded.",
        "fix": "Make the image smaller, then choose it again."
      },
      {
        "message": "Upload failed.",
        "meaning": "The file couldn't be stored, or its link couldn't be made. Your saved branding hasn't changed.",
        "fix": "Try again. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "The provider name must be 2–120 characters.",
        "meaning": "Without spaces at the start and end, the name is shorter than 2 or longer than 120 characters. Nothing was saved.",
        "fix": "Fix the name, then click Save branding again."
      },
      {
        "message": "The logo must be an uploaded image.",
        "meaning": "The logo in the box wasn't uploaded on this page. This happens when the logo was added in Finance's Invoice Settings: the box then shows a broken image. Nothing was saved.",
        "fix": "Upload the logo again here, or click Remove logo, then click Save branding."
      },
      {
        "message": "You don't have permission to do that.",
        "meaning": "Your login isn't a company admin or platform admin, so the save was refused.",
        "fix": "Ask a company admin."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "Your current branding couldn't be read, so the page can't show it. This is a loading error, not missing branding.",
        "fix": "Click Try again. If it keeps failing, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/branding-and-install.md#add-your-logo-and-provider-name",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "White-label"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Provider logo"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Drop provider logo"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Live preview"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Remove logo"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Provider name"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "App header"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Tax invoice"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Save branding"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Logo uploaded — save to apply it."
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Branding saved — audit-logged. The logo shows in the app header now; the new name appears on your next page load."
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Verification"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Verified with ProtectorCare"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Verification pending"
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Until then workers and clients see ProtectorCare."
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Choose an image file."
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Logos must be 2 MB or smaller."
      },
      {
        "file": "src/pages/admin/WhiteLabel.tsx",
        "text": "Upload failed."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "The provider name must be 2–120 characters."
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "The logo must be an uploaded image."
      },
      {
        "file": "src/components/finance/InvoiceSettingsDialog.tsx",
        "text": "Invoice Settings"
      },
      {
        "file": "src/lib/admin-design.ts",
        "text": "You don't have permission to do that."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "install-app",
    "version": 1,
    "title": "Install ProtectorCare on a device",
    "summary": "Add ProtectorCare to a computer, phone or tablet so it opens from your home screen or app list like an app.",
    "keywords": [
      "install",
      "install app",
      "home screen",
      "add to home screen",
      "app",
      "pwa",
      "download",
      "desktop app"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/install",
    "when": [
      "On a computer, use Chrome or Edge. On an iPhone or iPad, use Safari.",
      "On each device you install on, you need to be signed in with a company admin or platform admin login to open this page."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Install app.",
        "route": "/install"
      },
      {
        "text": "If the page shows an Install App button, click it, then confirm in the box your browser opens."
      },
      {
        "text": "If there's no button, follow the numbered steps the page shows for your device. On an iPhone or iPad, that means opening the page in Safari and adding it to your home screen from the Share button."
      },
      {
        "text": "To install on your phone or tablet too, scan the QR code under Open on your phone with that device, or click the copy button next to the link (Copy link) and open the link on that device."
      },
      {
        "text": "On that device, sign in if asked. Signing in takes you to the dashboard, not back to the install page, so then choose Install app from the Account menu there and follow step 2 or 3."
      },
      {
        "text": "When you're done, click Back to dashboard."
      }
    ],
    "notes": [
      "\"Installed!\" — shown when your browser reports the install, with \"Open ProtectorCare from your home screen or app list.\"",
      "\"You're using the app\" — what the page shows when you open it from the installed app.",
      "\"Link copied\" — the page's address is on your clipboard, ready to send to your other device."
    ],
    "errors": [
      {
        "message": "Available in Chrome and Edge.",
        "meaning": "You're on a computer and your browser didn't offer a one-tap install. Installing on a computer works in Chrome and Edge.",
        "fix": "Open the page in Chrome or Edge. If you're already in one of them, check your app list: ProtectorCare may already be installed."
      },
      {
        "message": "On iPhone/iPad, install is only available in Safari.",
        "meaning": "This note always shows on an iPhone or iPad: only Safari can add ProtectorCare to the home screen.",
        "fix": "If you're not in Safari, open the link in Safari, then follow the numbered steps."
      },
      {
        "message": "Couldn't copy — long-press the link to copy",
        "meaning": "Your browser didn't let the page copy the link.",
        "fix": "Select the link shown next to the QR code and copy it yourself (on a phone, long-press it)."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/branding-and-install.md#install-protectorcare-on-a-device",
    "checks": [
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Install app"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Install App"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Open on your phone"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Copy link"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Back to dashboard"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Installed!"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Open ProtectorCare from your home screen or app list."
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "You're using the app"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Link copied"
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Available in Chrome and Edge."
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "On iPhone/iPad, install is only available in Safari."
      },
      {
        "file": "src/pages/Install.tsx",
        "text": "Couldn't copy — long-press the link to copy"
      }
    ]
  },
  {
    "id": "export-import-data",
    "version": 1,
    "title": "Export or import a module's data",
    "summary": "Download one module's records as a CSV, Excel, JSON or XML file, or add records to a module from a file, with a preview before anything is saved.",
    "keywords": [
      "export",
      "import",
      "backup",
      "csv",
      "excel",
      "spreadsheet",
      "download data",
      "json",
      "xml"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/data-exchange",
    "when": [
      "For an import, have a CSV, JSON or XML file whose column headings are the column names the page lists for that module.",
      "An import only adds records. Importing the same file twice creates every record twice.",
      "Save a spreadsheet as CSV before you import it. In a CSV file, a value that contains a comma, such as an address, moves the columns after it."
    ],
    "steps": [
      {
        "text": "Click the Control Wizard icon (two sliders) at the top right of the page, to the left of the notification bell."
      },
      {
        "text": "Click Data, then Export Data.",
        "route": "/data-exchange"
      },
      {
        "text": "Under the assistant panel at the top of the page, choose the Module, for example Clients or Employees."
      },
      {
        "text": "Choose the Format: CSV, Excel (.xls), JSON or XML."
      },
      {
        "text": "To export, open the Export tab under Module and Format, and click the button under Columns included:. The button names the format you chose."
      },
      {
        "text": "To import, open the Import tab, click Select File and choose your file."
      },
      {
        "text": "Check the preview of the first 10 rows, then click Confirm Import."
      }
    ],
    "notes": [
      "\"Exported {module} as {format}\" — the file downloads to your computer, named after the module and today's date.",
      "\"Parsed {count} records from {file}. Review preview then confirm import.\" — the file was read and nothing has been saved yet. The first 10 rows show in a table.",
      "\"Successfully imported {count} records into {module}\" — every row was saved. The line \"{count} records imported successfully\" stays under Confirm Import.",
      "Export in the assistant panel at the top of the page (the Export Assistant) shows \"Export of {dataset} as {format} initiated.\" but no file is made. Export from the Export tab under Module and Format instead."
    ],
    "errors": [
      {
        "message": "No organisation loaded",
        "meaning": "Your organisation's details haven't finished loading.",
        "fix": "Reload the page or sign in again, then try again."
      },
      {
        "message": "Export failed: {reason}",
        "meaning": "The records couldn't be read.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "Parse error: {reason}",
        "meaning": "The file couldn't be read as the format its file name says. A JSON file must hold a list of records.",
        "fix": "Check the file, or save it as CSV and choose it again."
      },
      {
        "message": "Imported {count} records with {errors} errors",
        "meaning": "Some rows were saved and some weren't. Rows are saved in batches of 100, and a refused batch saves none of its rows.",
        "fix": "Read the lines under Confirm Import. Fix only those rows and import just them, so the saved rows aren't added twice."
      },
      {
        "message": "Rows {from}-{to}: {reason}",
        "meaning": "The database refused this batch of rows. The reason comes from the database.",
        "fix": "Fix those rows, for example a value in the wrong format, and import only them again."
      },
      {
        "message": "Export of {dataset} as {format} initiated.",
        "meaning": "You used the Export Assistant in the assistant panel at the top of the page. It shows this message but creates no file.",
        "fix": "Use the Export tab under Module and Format."
      },
      {
        "message": "Previewed {file} ({count} rows shown). Choose the same file in Data Exchange to validate and import it into {target}.",
        "meaning": "You clicked Continue in Data Exchange in the AI Import Assistant at the top of the page. It only previews a file, and nothing was imported.",
        "fix": "Open the Import tab under Module and Format, and click Select File."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/data-export-import-and-deletion.md#export-or-import-a-modules-data",
    "checks": [
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Data"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Export Data"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Module"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Clients"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Employees"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Format"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "CSV"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Excel (.xls)"
      },
      {
        "file": "src/App.tsx",
        "text": "JSON"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "XML"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Export"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Columns included:"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Import"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Select File"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Confirm Import"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Exported"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Parsed"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "records from"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": ". Review preview then confirm import."
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Successfully imported"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "records into"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "records imported successfully"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "Export Assistant"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "Export of"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "initiated."
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "No organisation loaded"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Export failed:"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Parse error:"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Imported"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "records with"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "errors"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Rows"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "Previewed"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "rows shown). Choose the same file in Data Exchange to validate and import it into"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "Continue in Data Exchange"
      },
      {
        "file": "src/components/admin/AIDataAssistants.tsx",
        "text": "AI Import Assistant"
      }
    ]
  },
  {
    "id": "restore-deleted-record",
    "version": 1,
    "title": "Restore something you deleted",
    "summary": "Get back a record that someone deleted, such as an invoice, an employee or a contact.",
    "keywords": [
      "restore",
      "undo delete",
      "recycle bin",
      "deleted",
      "recover",
      "undelete",
      "archive"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/data-recycle",
    "when": [
      "The bin shows the 50 most recently deleted records of each kind. An older deletion may not be listed."
    ],
    "steps": [
      {
        "text": "Click the Control Wizard icon (two sliders) at the top right of the page, to the left of the notification bell."
      },
      {
        "text": "Click Data, then Archive Overview.",
        "route": "/data-recycle"
      },
      {
        "text": "Find the record by its Type, Name and Deleted At."
      },
      {
        "text": "Click Restore on its row."
      }
    ],
    "notes": [
      "\"Record restored\" — the record is back in its module and leaves the list.",
      "Deleted Records shows how many deleted records are listed now.",
      "On the Enterprise page, the Soft-Delete & Archive tab says \"Records soft-deleted across modules. These can be restored by admins.\" but it has no restore button. Restore records from the Data Recycle Bin instead."
    ],
    "errors": [
      {
        "message": "Nothing was restored.",
        "meaning": "Nothing changed. Someone restored or removed the record in the meantime, or your login can't change it. The list has refreshed.",
        "fix": "Check whether the record is back in its module. If it's still in the bin, contact ProtectorCare support."
      },
      {
        "message": "Invoice not restored: these visits must be signed again first.",
        "meaning": "Some subcontractor visits on the invoice no longer have both sign-offs covering their line. Nothing changed.",
        "fix": "Get both sign-offs again in Subcontractor Claims. Each visit is then billed on a new invoice line by itself."
      },
      {
        "message": "Invoice not restored: one of its visits has been billed since.",
        "meaning": "A visit on this invoice was billed on another invoice after this one was deleted. Restoring it would bill the visit twice.",
        "fix": "Leave this invoice deleted. The visit is already billed."
      },
      {
        "message": "Invoice not restored: the participant already has a draft invoice for that week.",
        "meaning": "A new draft invoice was started for that participant and week after this one was deleted.",
        "fix": "Use the newer draft invoice."
      },
      {
        "message": "Restore failed: {reason}",
        "meaning": "The restore was refused for another reason.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/data-export-import-and-deletion.md#restore-something-you-deleted",
    "checks": [
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Data"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Archive Overview"
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Type"
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Name"
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Deleted At"
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Restore"
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Record restored"
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Deleted Records"
      },
      {
        "file": "src/pages/Enterprise.tsx",
        "text": "Soft-Delete & Archive"
      },
      {
        "file": "src/pages/Enterprise.tsx",
        "text": "Records soft-deleted across modules. These can be restored by admins."
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Nothing was restored."
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Invoice not restored: these visits must be signed again first."
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Invoice not restored: one of its visits has been billed since."
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Invoice not restored: the participant already has a draft invoice for that week."
      },
      {
        "file": "src/pages/DataRecycle.tsx",
        "text": "Restore failed:"
      }
    ]
  },
  {
    "id": "bulk-import-csv",
    "version": 1,
    "title": "Bulk-import clients, workers or invoices from a CSV file",
    "summary": "Bring your existing clients, workers or invoices into ProtectorCare from a CSV file, with duplicate checks and a preview before you import.",
    "keywords": [
      "migration",
      "bulk import",
      "csv",
      "move from another system",
      "import clients",
      "import workers",
      "import invoices",
      "template"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [
      "data-migration"
    ],
    "surface": "desktop",
    "route": "/data-migration",
    "when": [
      "Your organisation is on the Enterprise plan and the Data Migration module is switched on.",
      "Your data is in a CSV file with a heading row.",
      "For invoices, rows that name a client aren't saved at the moment."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click Data Migration.",
        "route": "/data-migration"
      },
      {
        "text": "Open the tab for what you're importing: Clients / Participants, Workers / Employees or Invoices."
      },
      {
        "text": "Click Download sample CSV to get a template with the column headings."
      },
      {
        "text": "Replace every row under the headings with your own data, including the row marked \"EXAMPLE — DELETE BEFORE UPLOAD\" and the sample rows under it."
      },
      {
        "text": "Click Select CSV File and choose your file."
      },
      {
        "text": "Under Column Mapping, check that each CSV Column has the right field in Maps To. Choose — Skip — for a column you don't want."
      },
      {
        "text": "Click Validate & preview."
      },
      {
        "text": "In Import preview, check the counts and the rows marked Error."
      },
      {
        "text": "If some records already exist, choose Skip duplicates or Update existing records."
      },
      {
        "text": "Click Import."
      }
    ],
    "notes": [
      "\"Imported {count} new {type}\" — new records were added. \"Updated {count} existing records\" also appears if you chose to update existing ones.",
      "Import complete shows how many records were added, updated, skipped and failed. Download Error Report gives a CSV of each failed row and its reason, and Import More starts again.",
      "The import is recorded in your organisation's audit log. Importing workers creates their staff records only. It doesn't invite anyone to the phone app.",
      "Update existing records says \"Overwrite fields with values from the CSV. Fields not in the CSV stay as they are.\" Some fields change anyway. An update makes every matched worker active, sets a worker's department to Care and a client's status to active when your file has no value for them, and sets an invoice's tax to 0 and its status to draft unless your file gives a status. Include those columns in your file, or change those records by hand.",
      "Invoice rows that name a client pass Validate & preview, but aren't saved: the importer tries to store the matched client in a field that invoices don't have, so each of those rows fails and its reason is in the error report. Invoice rows with no client are saved as drafts that aren't linked to any client. Contact ProtectorCare support before you import invoices."
    ],
    "errors": [
      {
        "message": "Could not parse CSV",
        "meaning": "ProtectorCare couldn't find a heading row in the file.",
        "fix": "Check that the file is a CSV with column headings in the first row."
      },
      {
        "message": "{field} is required.",
        "meaning": "A required column is empty in that row, or isn't mapped. Required fields are marked with * in Maps To.",
        "fix": "Fill in the value, or map the column, then click Validate & preview again."
      },
      {
        "message": "NDIS number must be 9 digits starting with 43 (got \"{value}\", which is {length} characters).",
        "meaning": "The NDIS number in that row isn't 9 digits starting with 43.",
        "fix": "Correct the number in your file and upload it again."
      },
      {
        "message": "{field} isn't a valid date. Use DD/MM/YYYY format (got \"{value}\").",
        "meaning": "A date isn't written as day/month/year.",
        "fix": "Write the date as DD/MM/YYYY."
      },
      {
        "message": "Client \"{name}\" not found — create it first or fix the name.",
        "meaning": "An invoice names a client that isn't in ProtectorCare.",
        "fix": "Add the client first, or correct the name in the file."
      },
      {
        "message": "Multiple clients named \"{name}\" — please rename them or use a unique identifier.",
        "meaning": "More than one client has that name, so the invoice can't be matched.",
        "fix": "Give the clients different names, then import again."
      },
      {
        "message": "{count} rows failed — download error report below",
        "meaning": "Some rows had errors or were refused when saved. The other rows were added, updated or skipped as the counts show.",
        "fix": "Click Download Error Report, fix those rows, and import only them."
      },
      {
        "message": "A record with this unique identifier already exists.",
        "meaning": "This reason in the error report means the database already holds a record with that number or ID.",
        "fix": "Remove the row, or choose Update existing records if it matches a record you want to change."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/data-export-import-and-deletion.md#bulk-import-clients-workers-or-invoices-from-a-csv-file",
    "checks": [
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Data Migration"
      },
      {
        "file": "src/App.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Clients / Participants"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Workers / Employees"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Invoices"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Download sample CSV"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Select CSV File"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Column Mapping"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "CSV Column"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Maps To"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "— Skip —"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Validate &amp; preview"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Import preview"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Error"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Skip duplicates"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Update existing records"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Import"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Imported"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "new"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Updated"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "existing records"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Import complete"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Download Error Report"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Import More"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Overwrite fields with values from the CSV. Fields not in the CSV stay as they are."
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Could not parse CSV"
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "is required."
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "NDIS number must be 9 digits starting with 43 (got \""
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "\", which is"
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "characters)."
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "isn't a valid date. Use DD/MM/YYYY format (got \""
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "\")."
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Client \""
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "\" not found — create it first or fix the name."
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Multiple clients named \""
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "\" — please rename them or use a unique identifier."
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "rows failed — download error report below"
      },
      {
        "file": "src/lib/migration-samples.ts",
        "text": "A record with this unique identifier already exists."
      }
    ]
  },
  {
    "id": "bulk-import-shifts",
    "version": 1,
    "title": "Bulk-import your future roster from a CSV file",
    "summary": "Add future rostered shifts to the roster from a CSV file.",
    "keywords": [
      "import shifts",
      "shifts csv",
      "roster csv",
      "import roster",
      "bulk shifts",
      "upload roster",
      "future shifts",
      "migration"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [
      "data-migration"
    ],
    "surface": "desktop",
    "route": "/data-migration",
    "when": [
      "The clients and workers in your file are already in ProtectorCare, and the workers are active.",
      "Every scheduled shift is today or later, and no more than two years away.",
      "The file has at most 2,000 rows."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Platform, click Data Migration.",
        "route": "/data-migration"
      },
      {
        "text": "Open the Shifts tab."
      },
      {
        "text": "Click Select CSV File and choose your file. Download sample CSV gives a template first if you need one."
      },
      {
        "text": "Under Column mapping, choose the column in your file for each field. Client, Worker, Date, Start time and End time are required. Choose — Not in file — for a field your file doesn't have."
      },
      {
        "text": "Click Check every row."
      },
      {
        "text": "In Dry run — nothing has been imported yet, read the errors on any row marked Error. Click Error report to download them."
      },
      {
        "text": "Click the import button under the rows. It imports every row when all are Ready to import, or only the ready rows when some have errors."
      }
    ],
    "notes": [
      "\"Imported {count} shifts\" — the shifts are saved.",
      "Import complete says \"{count} shifts added to the roster. The import is recorded in the audit log.\" Click Import more to import another file."
    ],
    "errors": [
      {
        "message": "Could not read that CSV",
        "meaning": "ProtectorCare couldn't find a heading row in the file.",
        "fix": "Check that the file is a CSV with column headings in the first row."
      },
      {
        "message": "That file has more than 2,000 rows — split it and import each part.",
        "meaning": "The file is over the 2,000-row limit.",
        "fix": "Split it into smaller files and import each one."
      },
      {
        "message": "The file has no shifts to import.",
        "meaning": "No rows were sent.",
        "fix": "Check that the file has rows under its heading row."
      },
      {
        "message": "Client \"{client}\" not found — import or create the client first, or use their NDIS number or external ID.",
        "meaning": "No client in your organisation matches that row.",
        "fix": "Add the client first, or use their NDIS number or external ID in the file."
      },
      {
        "message": "Worker \"{worker}\" not found — import the worker first, or use their email or external ID.",
        "meaning": "No worker in your organisation matches that row.",
        "fix": "Add the worker first, or use their email or external ID in the file."
      },
      {
        "message": "{count} clients match \"{client}\" — use their NDIS number or external ID.",
        "meaning": "More than one client has that name.",
        "fix": "Use the client's NDIS number or external ID in the file."
      },
      {
        "message": "Worker \"{worker}\" is inactive.",
        "meaning": "The worker on that row is marked inactive.",
        "fix": "Make the worker active, or change the row."
      },
      {
        "message": "{worker} already has a shift then ({date} {start}–{end}).",
        "meaning": "The worker is already rostered at that time.",
        "fix": "Change the row, or move the existing shift."
      },
      {
        "message": "Overlaps row {row} for the same {client or worker}.",
        "meaning": "Two rows in the file overlap for the same client or worker.",
        "fix": "Fix one of the two rows."
      },
      {
        "message": "The date is more than two years away.",
        "meaning": "The shift date is more than two years after today.",
        "fix": "Correct the date, or leave the shift out."
      },
      {
        "message": "Nothing was imported — some rows no longer pass. Review the errors below.",
        "meaning": "Something changed between the check and the import, for example a shift was rostered meanwhile. Nothing was saved.",
        "fix": "Read the errors, fix the file, and check it again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/data-export-import-and-deletion.md#bulk-import-your-future-roster-from-a-csv-file",
    "checks": [
      {
        "file": "src/App.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/DataExchange.tsx",
        "text": "Data Migration"
      },
      {
        "file": "src/lib/billing-week.ts",
        "text": "Shifts"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Select CSV File"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Download sample CSV"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Column mapping"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Client"
      },
      {
        "file": "src/App.tsx",
        "text": "Worker"
      },
      {
        "file": "src/App.tsx",
        "text": "Date"
      },
      {
        "file": "src/lib/shift-import.ts",
        "text": "Start time"
      },
      {
        "file": "src/lib/shift-import.ts",
        "text": "End time"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "— Not in file —"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Check every row"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Dry run — nothing has been imported yet"
      },
      {
        "file": "src/lib/data-exchange.ts",
        "text": "Error"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Error report"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Ready to import"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Imported"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "shifts"
      },
      {
        "file": "src/pages/DataMigration.tsx",
        "text": "Import complete"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Import more"
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "shifts added to the roster. The import is recorded in the audit log."
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Could not read that CSV"
      },
      {
        "file": "src/lib/shift-import.ts",
        "text": "That file has more than 2,000 rows — split it and import each part."
      },
      {
        "file": "src/lib/shift-import.ts",
        "text": "The file has no shifts to import."
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "Client \""
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "\" not found — import or create the client first, or use their NDIS number or external ID."
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "Worker \""
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "\" not found — import the worker first, or use their email or external ID."
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "clients match \""
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "\" — use their NDIS number or external ID."
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "\" is inactive."
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "already has a shift then ("
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "Overlaps row"
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "for the same"
      },
      {
        "file": "supabase/migrations/20261002060300_shift_import.sql",
        "text": "The date is more than two years away."
      },
      {
        "file": "src/components/data-migration/ShiftsImport.tsx",
        "text": "Nothing was imported — some rows no longer pass. Review the errors below."
      }
    ]
  },
  {
    "id": "delete-organisation",
    "version": 1,
    "title": "Delete your organisation (and undo it in 30 days)",
    "summary": "Start deleting your organisation from ProtectorCare, with a 30-day grace period in which a company admin can restore it.",
    "keywords": [
      "delete organisation",
      "close account",
      "leave",
      "restore account",
      "delete account",
      "cancel deletion",
      "grace period"
    ],
    "roles": [
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings?tab=danger",
    "when": [
      "You know the password you sign in with. The wizard checks it by signing you in again.",
      "Export anything you want to keep first, in Data Exchange. Export Data in the wizard opens Data Exchange and ends the wizard, so you start again afterwards.",
      "Deleting doesn't cancel your subscription. Cancel that separately on the Subscription page."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings."
      },
      {
        "text": "Open the Danger Zone tab.",
        "route": "/settings?tab=danger"
      },
      {
        "text": "Click Begin Deletion Process."
      },
      {
        "text": "Type your password in Account Password and click Verify Password."
      },
      {
        "text": "Check the record counts, type your organisation's name exactly in Organisation Name, and click Confirm Name."
      },
      {
        "text": "Click Skip and Continue."
      },
      {
        "text": "Read Final Confirmation — Irreversible Action, then click Delete Organisation."
      }
    ],
    "notes": [
      "\"Organisation marked for deletion. 30-day grace period has started.\" — the request is saved and the organisation is marked as pending deletion.",
      "After you reload the page, company admins and platform admins see a red banner on every page: \"Your account is scheduled for deletion. You have {days left} to restore it before it is archived.\"",
      "Everything else keeps working during the grace period. Your team can still sign in, and the subscription keeps running.",
      "The wizard's wording doesn't match what is built. The record-count box is headed Records that will be permanently deleted, while Final Confirmation — Irreversible Action says the organisation is archived after the grace period and kept for 5 years. The Exit section of the Control Wizard also says deleted organisations are retained for 5 years. Nothing in ProtectorCare was found that archives or removes an organisation when the 30 days end. Ask ProtectorCare support what happens to your data after the grace period, and don't rely on a date.",
      "Unsubscribe in the Control Wizard's Exit section opens the email-unsubscribe page. It doesn't cancel your subscription. Cancel on the Subscription page with Manage billing & cancel."
    ],
    "errors": [
      {
        "message": "Password verification failed",
        "meaning": "The password is wrong.",
        "fix": "Type the password you sign in with. If you've forgotten it, reset it from the sign-in page first."
      },
      {
        "message": "Verification error",
        "meaning": "The password check couldn't run.",
        "fix": "Check your connection and try again."
      },
      {
        "message": "Failed to process deletion request",
        "meaning": "The deletion request couldn't be saved. You may see the server's own reason instead of this text.",
        "fix": "Check that you hold the company admin role, then try again. If it keeps failing, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/data-export-import-and-deletion.md#delete-your-organisation-and-undo-it-in-30-days",
    "checks": [
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Export Data"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Profile &amp; settings"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Danger Zone"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Begin Deletion Process"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Account Password"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Verify Password"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Organisation Name"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Confirm Name"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Skip and Continue"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Final Confirmation — Irreversible Action"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Delete Organisation"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Organisation marked for deletion. 30-day grace period has started."
      },
      {
        "file": "src/components/admin/DeletionRecoveryBanner.tsx",
        "text": "Your account is scheduled for deletion. You have"
      },
      {
        "file": "src/components/admin/DeletionRecoveryBanner.tsx",
        "text": "to restore it before it is archived."
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Records that will be permanently deleted"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Exit"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Control Wizard"
      },
      {
        "file": "src/App.tsx",
        "text": "Unsubscribe"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Manage billing &amp; cancel"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Password verification failed"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Verification error"
      },
      {
        "file": "src/components/admin/DeleteOrganisationWizard.tsx",
        "text": "Failed to process deletion request"
      }
    ]
  },
  {
    "id": "integration-status-check",
    "version": 1,
    "title": "Check which integrations are live",
    "summary": "See which integrations are Live, Beta, Manual (beta), Planned or Disabled, and whether a live check finds their credentials.",
    "keywords": [
      "integration",
      "integrations",
      "live",
      "beta",
      "status",
      "stripe",
      "email",
      "sms",
      "accounting",
      "proda",
      "manual",
      "not configured"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/integrations",
    "steps": [
      {
        "text": "At the bottom of the sidebar, click your name (the Settings menu) and choose Integrations.",
        "route": "/settings/integrations"
      },
      {
        "text": "Read the badge on each card: Live, Beta, Manual (beta), Planned or Disabled."
      },
      {
        "text": "If a card has a Live check: line, read it. It says whether the server credentials for that integration are present right now."
      },
      {
        "text": "If a card has a What you should do: box, follow it."
      }
    ],
    "notes": [
      "Each badge is explained under the card's name: Live \"Fully operational\", Beta \"Working, not battle-tested\", Manual (beta) \"Functionality exists; integration step done by humans during beta\", Planned \"On the roadmap, not yet built\", Disabled \"Explicitly turned off\".",
      "When a live check fails, the card shows a red badge such as Not configured, Degraded or Partly configured, and \"Down — not working right now\" under its name, whatever its written status says.",
      "When the live check answers, the email, SMS, Stripe and accounting cards always show its result. The bank feeds card shows one only when bank feeds aren't set up. Each card also shows \"Last updated {date}\", the date its text was last changed."
    ],
    "errors": [
      {
        "message": "Couldn't load {what}",
        "meaning": "When it names the live integration checks, the live check didn't answer: no card shows a Live check: line, but the written statuses still show. When it names the integration status, the list itself couldn't be read. Either way it is a loading error, not an empty list.",
        "fix": "Click Try again. If it keeps failing, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#check-which-integrations-are-live",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Settings menu"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Integrations"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Live"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Beta"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Manual (beta)"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Planned"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Disabled"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Live check:"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "What you should do:"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Fully operational"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Working, not battle-tested"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Functionality exists; integration step done by humans during beta"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "On the roadmap, not yet built"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Explicitly turned off"
      },
      {
        "file": "src/lib/integration-health.ts",
        "text": "Not configured"
      },
      {
        "file": "src/lib/integration-health.ts",
        "text": "Degraded"
      },
      {
        "file": "src/lib/integration-health.ts",
        "text": "Partly configured"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Down — not working right now"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Last updated"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "connect-own-ai",
    "version": 1,
    "title": "Connect your own AI (Anthropic, OpenAI, MCP or Ollama)",
    "summary": "Run the AI features in ProtectorCare on your organisation's own AI account and key instead of ProtectorCare's.",
    "keywords": [
      "ai",
      "ai connection",
      "claude",
      "anthropic",
      "openai",
      "chatgpt",
      "api key",
      "mcp",
      "ollama",
      "own key",
      "not verified",
      "byo ai"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/ai-connection",
    "when": [
      "For Anthropic (Claude) or OpenAI (ChatGPT), have an API key from that provider ready.",
      "For MCP endpoint or Ollama (self-hosted), have the endpoint's address ready. It must start with https://."
    ],
    "steps": [
      {
        "text": "In the sidebar, open Apps & modules and click Connect API/MCP — free.",
        "route": "/settings/ai-connection"
      },
      {
        "text": "In Connect, choose the Provider: Anthropic (Claude), OpenAI (ChatGPT), MCP endpoint or Ollama (self-hosted)."
      },
      {
        "text": "If you want a particular model, type its name in Model (optional)."
      },
      {
        "text": "For Anthropic or OpenAI, paste the key into API key. For an MCP endpoint or Ollama, type the address into Endpoint URL (https)."
      },
      {
        "text": "Click Connect."
      }
    ],
    "notes": [
      "\"Connection saved — it will be verified on first use\" — the connection is saved, and Status shows connected, not yet verified.",
      "Status changes to connected & verified only after a real AI call through your connection succeeds. If a call fails, Status goes back to connected, not yet verified and shows \"Last attempt failed: {error}\". The call is not re-run on ProtectorCare's AI.",
      "To change the connection later, use Update connection and click Save changes. The form doesn't load your current settings: Provider starts at Anthropic (Claude) and the other boxes start empty, and saving replaces the provider, model and endpoint with what the form holds. Choose the provider again and re-type the model and endpoint each time. Leave API key blank to keep the stored key."
    ],
    "errors": [
      {
        "message": "endpoint URL must be https",
        "meaning": "The endpoint address doesn't start with https://.",
        "fix": "Use the endpoint's https:// address, then click Connect again."
      },
      {
        "message": "forbidden: company_admin required to configure an AI connection",
        "meaning": "Your login is not a company admin or platform admin.",
        "fix": "Ask a company admin to connect it."
      },
      {
        "message": "Last attempt failed: {error}",
        "meaning": "A real call through your connection failed: for example the key is wrong, the account has no credit, the model doesn't exist, or the provider was busy.",
        "fix": "Check the key, credit and model with your AI provider, then update the connection."
      },
      {
        "message": "Your organisation's saved AI key couldn't be read, so nothing was sent — and nothing was sent to ProtectorCare's AI instead. An admin can re-enter the key under Settings → AI connection.",
        "meaning": "The stored key could not be decrypted, so AI calls stop rather than move to ProtectorCare's AI.",
        "fix": "Choose your Provider again, paste the key into API key and click Save changes."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The status of your AI connection couldn't be checked. It does not mean you have no connection.",
        "fix": "Click Try again before you connect again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#connect-your-own-ai-anthropic-openai-mcp-or-ollama",
    "checks": [
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Anthropic (Claude)"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "OpenAI (ChatGPT)"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "MCP endpoint"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Ollama (self-hosted)"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Apps & modules"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Connect API/MCP — free"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Connect"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Provider"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Model (optional)"
      },
      {
        "file": "src/lib/integration-health.ts",
        "text": "API key"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Endpoint URL (https)"
      },
      {
        "file": "src/pages/IntegrationStatus.tsx",
        "text": "Status"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "connected, not yet verified"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Connection saved — it will be verified on first use"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "connected & verified"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Last attempt failed:"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Update connection"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Save changes"
      },
      {
        "file": "supabase/migrations/20260815110000_mcp_ai_connection.sql",
        "text": "endpoint URL must be https"
      },
      {
        "file": "supabase/migrations/20260815110000_mcp_ai_connection.sql",
        "text": "forbidden: company_admin required to configure an AI connection"
      },
      {
        "file": "supabase/functions/_shared/tenant-ai.ts",
        "text": "Your organisation's saved AI key couldn't be read, so nothing was sent — and nothing was sent to ProtectorCare's AI instead. An admin can re-enter the key under Settings → AI connection."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "email-domain-add",
    "version": 1,
    "title": "Send email from your own domain",
    "summary": "Add your organisation's domain so its email goes out from your own address, then publish the DNS records and check that it verifies.",
    "keywords": [
      "email domain",
      "own domain",
      "dns",
      "dkim",
      "ses",
      "from address",
      "sender",
      "verify domain",
      "send email",
      "custom domain"
    ],
    "roles": [
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/email-domain",
    "when": [
      "You need access to your domain's DNS settings, where you add records.",
      "Use a domain your organisation owns. Free email providers (Gmail, Outlook, Yahoo, iCloud) can't be used, and each organisation can have one domain.",
      "If the page shows Amazon SES is not configured, a domain can't be added or verified yet. This is a platform setting: contact ProtectorCare support."
    ],
    "steps": [
      {
        "text": "At the bottom of the sidebar, click your name (the Settings menu) and choose Email domain.",
        "route": "/settings/email-domain"
      },
      {
        "text": "In Add your domain, type your domain in Domain."
      },
      {
        "text": "If you want, fill in From name, From address (the part before the @) and Reply-to (optional)."
      },
      {
        "text": "Click Add domain."
      },
      {
        "text": "Under DNS records to add at your DNS provider, add each record at your DNS provider, copying its Type, Name / host and Value."
      },
      {
        "text": "Click Check status until the badge next to your domain shows Verified."
      }
    ],
    "notes": [
      "\"{domain} added — publish the DNS records below, then check status\" — the domain shows Waiting for DNS and lists the records to publish. The DMARC record is marked recommended: skip it if your domain already has a DMARC record.",
      "\"Status: {status}\" after each Check status. \"Pending domains are re-checked automatically every 30 minutes.\" When Amazon SES confirms the records, the badge shows Verified and your email starts going from your domain.",
      "The domain must verify within 7 days of being added, or the claim expires and is removed. Company admins are notified a day before. A verified domain never expires."
    ],
    "errors": [
      {
        "message": "Enter a domain like example.com.au — no http://, @ or spaces.",
        "meaning": "You typed a web address, an email address or a name with spaces.",
        "fix": "Type only the domain."
      },
      {
        "message": "Free email providers (Gmail, Outlook, Yahoo, iCloud…) cannot be used. Use a domain your organisation owns.",
        "meaning": "The domain belongs to a free email service.",
        "fix": "Use your organisation's own domain."
      },
      {
        "message": "That is a domain ending (like com.au), not your organisation's domain.",
        "meaning": "You typed only the ending.",
        "fix": "Type the full domain."
      },
      {
        "message": "Amazon SES is not configured for this platform, so a domain cannot be added or verified yet.",
        "meaning": "ProtectorCare's email service is not set up, so Add domain is greyed out.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Bounce and complaint tracking (Amazon SNS) is not configured, so a domain cannot be added yet.",
        "meaning": "A platform setting is missing, so Add domain is greyed out.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "The email configuration could not be checked, so a domain cannot be added right now.",
        "meaning": "The page couldn't ask whether ProtectorCare's email service is set up. A red Could not check the email configuration box shows the reason.",
        "fix": "Click Try again in that box. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "Only a company admin of this organisation can add an email domain (platform admins cannot add one on an organisation's behalf).",
        "meaning": "You are signed in as a platform admin without the company admin role.",
        "fix": "Ask a company admin of the organisation to add it."
      },
      {
        "message": "that domain is already set up by another organisation",
        "meaning": "Another organisation on ProtectorCare has this domain.",
        "fix": "If the domain is yours, contact ProtectorCare support."
      },
      {
        "message": "that domain overlaps a domain another organisation has set up",
        "meaning": "Another organisation has verified a parent domain or subdomain of it.",
        "fix": "If the domain is yours, contact ProtectorCare support."
      },
      {
        "message": "that domain was verified by another organisation on this platform. A platform admin must confirm the new owner and release it (Tenant email domains) before it can be added",
        "meaning": "Another organisation verified this domain before.",
        "fix": "Contact ProtectorCare support to confirm you own it."
      },
      {
        "message": "This domain is already registered in the platform's Amazon SES account (an earlier setup that was not removed). Ask platform support to remove it, then try again.",
        "meaning": "An old setup of this domain was never removed.",
        "fix": "Contact ProtectorCare support, then add it again."
      },
      {
        "message": "Amazon SES has not returned the DKIM records for this domain yet. Use “Check status” to fetch them.",
        "meaning": "The records aren't ready yet.",
        "fix": "Click Check status."
      },
      {
        "message": "Verification failed",
        "meaning": "Amazon SES could not confirm the DKIM records, or the domain overlaps one another organisation has verified (a red box under the domain says so).",
        "fix": "Check each record against the table exactly, then click Check status."
      },
      {
        "message": "Amazon SES has no identity for this domain. Remove it and add it again.",
        "meaning": "The domain is missing on the email service.",
        "fix": "Click Remove domain, then add it again and publish the new records."
      },
      {
        "message": "This domain overlaps a domain another organisation on this platform has verified, so it cannot be used. Contact platform support.",
        "meaning": "Another organisation has verified this domain, or a parent domain or subdomain of it, so yours shows Verification failed even if your records are right.",
        "fix": "If the domain is yours, contact ProtectorCare support."
      },
      {
        "message": "Email is being signed for {domain}. The MAIL FROM records (mail.{domain}) are not verified yet",
        "meaning": "Email already goes from your domain, but bounces use Amazon's address.",
        "fix": "Publish the MAIL FROM and SPF records from the table."
      },
      {
        "message": "Status check failed: {detail}",
        "meaning": "Amazon SES didn't answer the check.",
        "fix": "Try Check status again later."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#send-email-from-your-own-domain",
    "checks": [
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Amazon SES is not configured"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Settings menu"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Email domain"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Add your domain"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Domain"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "From name"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "From address"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Reply-to (optional)"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Add domain"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "DNS records to add at your DNS provider"
      },
      {
        "file": "supabase/functions/integration-health/index.ts",
        "text": "Type"
      },
      {
        "file": "src/components/email-domain/DnsRecordsTable.tsx",
        "text": "Name / host"
      },
      {
        "file": "src/components/email-domain/DnsRecordsTable.tsx",
        "text": "Value"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Check status"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Verified"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Waiting for DNS"
      },
      {
        "file": "src/components/email-domain/DnsRecordsTable.tsx",
        "text": "DMARC"
      },
      {
        "file": "src/components/email-domain/DnsRecordsTable.tsx",
        "text": "recommended"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "added — publish the DNS records below, then check status"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Status:"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Pending domains are re-checked automatically every 30 minutes."
      },
      {
        "file": "supabase/functions/_shared/email-domain.ts",
        "text": "Enter a domain like example.com.au — no http://, @ or spaces."
      },
      {
        "file": "supabase/functions/_shared/email-domain.ts",
        "text": "Free email providers (Gmail, Outlook, Yahoo, iCloud…) cannot be used. Use a domain your organisation owns."
      },
      {
        "file": "supabase/functions/_shared/email-domain.ts",
        "text": "That is a domain ending (like com.au), not your organisation's domain."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Amazon SES is not configured for this platform, so a domain cannot be added or verified yet."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Bounce and complaint tracking (Amazon SNS) is not configured, so a domain cannot be added yet."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "The email configuration could not be checked, so a domain cannot be added right now."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Could not check the email configuration"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Only a company admin of this organisation can add an email domain (platform admins cannot add one on an organisation's behalf)."
      },
      {
        "file": "supabase/migrations/20261001030000_tenant_email_domains.sql",
        "text": "that domain is already set up by another organisation"
      },
      {
        "file": "supabase/migrations/20261001030000_tenant_email_domains.sql",
        "text": "that domain overlaps a domain another organisation has set up"
      },
      {
        "file": "supabase/migrations/20261001030000_tenant_email_domains.sql",
        "text": "that domain was verified by another organisation on this platform. A platform admin must confirm the new owner and release it (Tenant email domains) before it can be added"
      },
      {
        "file": "supabase/functions/tenant-email-domain/index.ts",
        "text": "This domain is already registered in the platform's Amazon SES account (an earlier setup that was not removed). Ask platform support to remove it, then try again."
      },
      {
        "file": "src/components/email-domain/DnsRecordsTable.tsx",
        "text": "Amazon SES has not returned the DKIM records for this domain yet. Use “Check status” to fetch them."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Verification failed"
      },
      {
        "file": "supabase/functions/tenant-email-domain/index.ts",
        "text": "Amazon SES has no identity for this domain. Remove it and add it again."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Remove domain"
      },
      {
        "file": "supabase/migrations/20261001030000_tenant_email_domains.sql",
        "text": "This domain overlaps a domain another organisation on this platform has verified, so it cannot be used. Contact platform support."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Email is being signed for"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": ". The MAIL FROM records (mail."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": ") are not verified yet"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "MAIL FROM"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "SPF"
      },
      {
        "file": "supabase/functions/tenant-email-domain/index.ts",
        "text": "Status check failed:"
      }
    ]
  },
  {
    "id": "email-domain-paused",
    "version": 1,
    "title": "Check deliverability and a paused email domain",
    "summary": "See your organisation's email bounce and complaint rates, and what happens when sending from your domain is paused for a review.",
    "keywords": [
      "paused",
      "email paused",
      "domain paused",
      "deliverability",
      "bounce",
      "bounces",
      "complaint",
      "complaint rate",
      "held email",
      "emails not sending"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/email-domain",
    "steps": [
      {
        "text": "At the bottom of the sidebar, click your name (the Settings menu) and choose Email domain.",
        "route": "/settings/email-domain"
      },
      {
        "text": "In the Deliverability card, read Sent, Hard bounces, and the bounce and complaint rates next to their limits."
      },
      {
        "text": "If a red alert says sending from your domain is paused, read the reason under it."
      }
    ],
    "notes": [
      "\"Above either limit, campaign / CRM email from your domain pauses automatically for a review.\" Until enough email has been sent, the card says \"Automatic pausing applies from {n} emails ({sent} so far).\"",
      "When the domain is paused, the page shows \"Sending from {domain} is paused for a deliverability review\" and a Paused badge. Messages, campaigns and workflow email are held, not sent. Invoices, statements and other one-to-one email still go out from the platform address.",
      "Company admins get a notification titled \"Email domain paused: {domain}\"."
    ],
    "errors": [
      {
        "message": "Sending from {domain} is paused for a deliverability review",
        "meaning": "Too many of your emails bounced or drew complaints.",
        "fix": "You can't resume it yourself. Fix the cause (for example remove addresses that bounce), then contact ProtectorCare support: a platform admin reviews it, resumes the domain, and either sends or discards the held email."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#check-deliverability-and-a-paused-email-domain",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Settings menu"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Email domain"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Deliverability"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Sent"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Hard bounces"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Above either limit, campaign / CRM email from your domain pauses automatically for a review."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Automatic pausing applies from"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "emails ("
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "so far)."
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Paused"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Sending from"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "is paused for a deliverability review"
      },
      {
        "file": "supabase/migrations/20261001030000_tenant_email_domains.sql",
        "text": "Email domain paused:"
      }
    ]
  },
  {
    "id": "email-domain-remove",
    "version": 1,
    "title": "Remove your email domain",
    "summary": "Delete your sending domain so your organisation's email goes from the platform address again.",
    "keywords": [
      "remove domain",
      "delete domain",
      "email domain",
      "stop sending",
      "platform address"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/email-domain",
    "when": [
      "A domain is set up on the Email domain page. Remove domain is greyed out while Amazon SES is not configured.",
      "Removing it deletes it from Amazon SES straight away. To use it again, a company admin adds it again and publishes its DNS records, which may change."
    ],
    "steps": [
      {
        "text": "At the bottom of the sidebar, click your name (the Settings menu) and choose Email domain.",
        "route": "/settings/email-domain"
      },
      {
        "text": "Click Remove domain, next to Check status."
      },
      {
        "text": "Type the domain exactly as shown in the box (Type the domain to confirm)."
      },
      {
        "text": "Click Remove."
      }
    ],
    "notes": [
      "\"{domain} removed\" — your email goes from the platform address straight away, and the domain is listed under Previous domains."
    ],
    "errors": [
      {
        "message": "Type the domain exactly to confirm removal.",
        "meaning": "The typed text doesn't match the domain.",
        "fix": "Type the domain exactly as shown."
      },
      {
        "message": "Amazon SES did not delete the domain, so it was not removed: {detail}",
        "meaning": "The email service refused, so nothing changed.",
        "fix": "Try again later. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "No email domain is set up.",
        "meaning": "There is no domain to remove.",
        "fix": "Nothing to do."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#remove-your-email-domain",
    "checks": [
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Email domain"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Remove domain"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Settings menu"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Check status"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Type the domain to confirm"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Remove"
      },
      {
        "file": "src/pages/EmailDomain.tsx",
        "text": "Previous domains"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "removed"
      },
      {
        "file": "supabase/functions/tenant-email-domain/index.ts",
        "text": "Type the domain exactly to confirm removal."
      },
      {
        "file": "supabase/functions/tenant-email-domain/index.ts",
        "text": "Amazon SES did not delete the domain, so it was not removed:"
      },
      {
        "file": "supabase/functions/tenant-email-domain/index.ts",
        "text": "No email domain is set up."
      }
    ]
  },
  {
    "id": "api-client-create",
    "version": 1,
    "title": "Create or revoke an API client",
    "summary": "Create a client ID and secret so another system can use ProtectorCare's API with only the scopes you choose.",
    "keywords": [
      "api",
      "api client",
      "client id",
      "client secret",
      "secret",
      "integration",
      "oauth",
      "sandbox",
      "scopes",
      "revoke",
      "token"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/api-integrations",
    "when": [
      "Know which scopes the other system needs: roster:read, claims:read, participants:read, bookings:write and provider:read.",
      "Be ready to store the secret straight away. It is shown only once."
    ],
    "steps": [
      {
        "text": "In the sidebar, open Platform → API & Integrations.",
        "route": "/api-integrations"
      },
      {
        "text": "In API clients, click Client."
      },
      {
        "text": "In New API client, type a name in Integration name."
      },
      {
        "text": "Under Scopes, tick only the scopes the other system needs."
      },
      {
        "text": "Keep Sandbox (real reads, simulated writes — nothing is ever created) ticked while you test. Untick it for live use."
      },
      {
        "text": "Click Create."
      },
      {
        "text": "In Copy the secret NOW, copy the client_id and the client_secret and store them, then click I've stored it."
      },
      {
        "text": "To revoke a client, click Revoke on its row, then click Revoke client."
      }
    ],
    "notes": [
      "The new client is listed with its client ID and scopes, a sandbox badge if it is a sandbox client, and never used until the other system first asks for a token.",
      "After Revoke client: \"Client revoked — existing tokens die within the hour.\" In fact the API refuses that client's tokens straight away. The row shows revoked, and this can't be undone: create a new client to reconnect.",
      "The API address is shown under the page title. The other system swaps its client ID and secret for a token that lasts one hour."
    ],
    "errors": [
      {
        "message": "Name the integration",
        "meaning": "Integration name is empty.",
        "fix": "Type a name, then click Create."
      },
      {
        "message": "only admins can create API clients",
        "meaning": "Your login is not a company admin or platform admin.",
        "fix": "Ask a company admin."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The list of API clients couldn't be read. It doesn't mean there are no clients.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#create-or-revoke-an-api-client",
    "checks": [
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Platform"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "API & Integrations"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "API clients"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Client"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "New API client"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Integration name"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Scopes"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Sandbox (real reads, simulated writes — nothing is ever created)"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Create"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Copy the secret NOW"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "client_id"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "client_secret"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "I've stored it"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Revoke"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Revoke client"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "sandbox"
      },
      {
        "file": "supabase/functions/_shared/tenant-ai.ts",
        "text": "never used"
      },
      {
        "file": "supabase/migrations/20260815110000_mcp_ai_connection.sql",
        "text": "revoked"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Client revoked — existing tokens die within the hour."
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Name the integration"
      },
      {
        "file": "supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql",
        "text": "only admins can create API clients"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "webhook-endpoint-add",
    "version": 1,
    "title": "Add, disable or redeliver a webhook",
    "summary": "Send signed event notifications to another system's web address, and turn them off or resend them when needed.",
    "keywords": [
      "webhook",
      "webhooks",
      "endpoint",
      "events",
      "signing secret",
      "redeliver",
      "disable webhook",
      "circuit breaker",
      "notifications to another system"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/api-integrations",
    "when": [
      "Have the receiving system's web address ready. It must be a public https:// address.",
      "Decide which events it needs."
    ],
    "steps": [
      {
        "text": "In the sidebar, open Platform → API & Integrations.",
        "route": "/api-integrations"
      },
      {
        "text": "In Webhook endpoints, click Endpoint."
      },
      {
        "text": "In New webhook endpoint, type the address in URL (https)."
      },
      {
        "text": "Under Events, tick the events to send."
      },
      {
        "text": "Click Add."
      },
      {
        "text": "Click Secret on the endpoint's row to copy its signing secret, and give it to the receiving system so it can check each delivery's signature."
      },
      {
        "text": "To stop deliveries, click Disable on the row. Click Re-enable to start them again."
      },
      {
        "text": "To resend a delivery that has stopped retrying (marked dead), find it under Recent deliveries and click Redeliver."
      }
    ],
    "notes": [
      "\"Endpoint added — the signing secret is in the list below.\" — the endpoint is listed as active, with its events.",
      "\"Endpoint disabled — no further deliveries.\" or \"Endpoint re-enabled — the failure counter was reset.\" after Disable or Re-enable. A disabled endpoint shows the reason under it, for example \"disabled by an administrator\".",
      "\"Queued for redelivery (endpoint re-armed if the breaker had tripped).\" — the delivery is tried again on the next run, within about 5 minutes."
    ],
    "errors": [
      {
        "message": "Webhook URL rejected: {reason}",
        "meaning": "The address is not a public https:// address: for example it uses http://, has no full host name, or points at a private or internal address.",
        "fix": "Use the receiving system's public https:// address."
      },
      {
        "message": "Subscribe to at least one event",
        "meaning": "No event is ticked.",
        "fix": "Tick at least one event, then click Add."
      },
      {
        "message": "circuit breaker: {n} consecutive delivery failures (last: {error})",
        "meaning": "Deliveries kept failing, so the endpoint was disabled.",
        "fix": "Fix the receiving system, then click Re-enable, or click Redeliver on a dead delivery to resend it, which also turns the endpoint back on."
      },
      {
        "message": "blocked destination: {reason}",
        "meaning": "When a delivery was tried, the address pointed at a private or internal address, so the endpoint was disabled.",
        "fix": "Change the receiving system to a public https:// address, then add it as a new endpoint."
      },
      {
        "message": "endpoint disabled (circuit breaker)",
        "meaning": "This delivery was waiting when its endpoint was disabled.",
        "fix": "Click Redeliver once the receiving system works again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/integrations.md#add-disable-or-redeliver-a-webhook",
    "checks": [
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Platform"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "API & Integrations"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Webhook endpoints"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "Endpoint"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "New webhook endpoint"
      },
      {
        "file": "src/pages/AiConnection.tsx",
        "text": "URL (https)"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Events"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Add"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Secret"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Disable"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Re-enable"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Recent deliveries"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Redeliver"
      },
      {
        "file": "supabase/migrations/20260815110000_mcp_ai_connection.sql",
        "text": "active"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Endpoint added — the signing secret is in the list below."
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Endpoint disabled — no further deliveries."
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Endpoint re-enabled — the failure counter was reset."
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "disabled by an administrator"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Queued for redelivery (endpoint re-armed if the breaker had tripped)."
      },
      {
        "file": "src/lib/webhook-url.ts",
        "text": "Webhook URL rejected:"
      },
      {
        "file": "src/pages/ApiIntegrations.tsx",
        "text": "Subscribe to at least one event"
      },
      {
        "file": "supabase/functions/deliver-webhooks/index.ts",
        "text": "circuit breaker:"
      },
      {
        "file": "supabase/functions/deliver-webhooks/index.ts",
        "text": "consecutive delivery failures (last:"
      },
      {
        "file": "supabase/functions/deliver-webhooks/index.ts",
        "text": "blocked destination:"
      },
      {
        "file": "supabase/functions/deliver-webhooks/index.ts",
        "text": "endpoint disabled (circuit breaker)"
      }
    ]
  },
  {
    "id": "add-site",
    "version": 1,
    "title": "Add or close an operating site",
    "summary": "Record the sites your organisation operates from, and close or reopen a site.",
    "keywords": [
      "site",
      "sites",
      "location",
      "locations",
      "branch",
      "multi-site",
      "office",
      "add site",
      "close site",
      "reopen site",
      "site code"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "locations"
    ],
    "surface": "desktop",
    "route": "/locations",
    "lead": "No screen assigns clients, staff or shifts to a site yet, so a site's counts stay at 0.",
    "when": [
      "Locations & Multi-site must be switched on for your organisation. If it isn't, there is no link in the sidebar and the page says it is not switched on.",
      "If you use codes, choose a different Code for each site: two sites in your organisation can't share one."
    ],
    "steps": [
      {
        "text": "In the sidebar, under Operations, click Locations & Multi-site.",
        "route": "/locations"
      },
      {
        "text": "In Add a site, type the site's name in Name."
      },
      {
        "text": "If you want, fill in Code, Suburb, State and Postcode."
      },
      {
        "text": "Click Add site."
      },
      {
        "text": "To close a site, click Close in its row in the Sites table."
      },
      {
        "text": "To reopen a closed site, click Reopen in its row."
      }
    ],
    "notes": [
      "The new site appears in the Sites table, in name order, and a short Site added message appears. A new site is open, so its button reads Close. The form is cleared.",
      "After Close or Reopen, a short Site updated message appears and the button changes to the other label. Nothing is deleted: a closed site stays in the table.",
      "When some clients, staff or shifts have no site, a box under the table starting \"Not attributed to any site:\" counts them.",
      "No screen in ProtectorCare assigns a client, a staff member or a shift to a site yet. Every site's Clients, Staff and Shifts stay at 0, and all your records are counted as \"Not attributed to any site\". The page's hint \"No sites yet. Add one to start attributing clients, staff and shifts.\" promises more than is built.",
      "The note under the form says \"State sets the public-holiday jurisdiction for this site.\", but nothing reads a site's state yet. Public holidays still follow your organisation's timezone."
    ],
    "errors": [
      {
        "message": "{field} is required",
        "meaning": "The Name box is empty.",
        "fix": "Type the site's name."
      },
      {
        "message": "{field} must be at least {n} characters",
        "meaning": "The name is shorter than 2 characters.",
        "fix": "Type a longer name."
      },
      {
        "message": "{field} must be {n} characters or fewer",
        "meaning": "The code is longer than 16 characters.",
        "fix": "Shorten the code."
      },
      {
        "message": "Postcode must be 4 digits",
        "meaning": "The postcode isn't 4 digits.",
        "fix": "Type a 4-digit postcode, or leave it empty."
      },
      {
        "message": "Please fix the {n} highlighted fields",
        "meaning": "More than one box has a problem. Each one shows its own message underneath.",
        "fix": "Fix each highlighted box, then click Add site again."
      },
      {
        "message": "A {entity} with this {field} already exists.",
        "meaning": "Another site in your organisation already uses that code.",
        "fix": "Choose a different code, or leave Code empty."
      },
      {
        "message": "You don't have permission to {verb} this {entity}. Ask an administrator for access.",
        "meaning": "Your login no longer has the manager, company admin or platform admin role.",
        "fix": "Reload the page. If you still can't add sites, ask a company admin."
      },
      {
        "message": "Couldn't load sites.",
        "meaning": "The list of sites couldn't be read. It doesn't mean you have no sites.",
        "fix": "Reload the page."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "Locations & Multi-site isn't switched on for your organisation.",
        "fix": "Ask a company admin to switch it on, if your plan includes it."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/locations-and-group-reporting.md#add-or-close-an-operating-site",
    "checks": [
      {
        "file": "src/pages/Locations.tsx",
        "text": "Locations & Multi-site"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Code"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Operations"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Add a site"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Name"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Suburb"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "State"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Postcode"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Add site"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Close"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Sites"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Reopen"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Not attributed to any site:"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Clients"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Staff"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Shifts"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Not attributed to any site"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "No sites yet. Add one to start attributing clients, staff and shifts."
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "State sets the public-holiday jurisdiction for this site."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "is required"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be at least"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "characters"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "must be"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "characters or fewer"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Postcode must be 4 digits"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "Please fix the"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "highlighted fields"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "with this"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "already exists."
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "You don't have permission to"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": "this"
      },
      {
        "file": "src/lib/form-feedback.ts",
        "text": ". Ask an administrator for access."
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "Couldn't load sites."
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "reportSaveSuccess(\"Site\", \"added\")"
      },
      {
        "file": "src/pages/Locations.tsx",
        "text": "reportSaveSuccess(\"Site\", \"updated\")"
      }
    ]
  },
  {
    "id": "care-segment-add",
    "version": 1,
    "title": "Turn a care segment (NDIS or Aged Care) on or off",
    "summary": "Switch NDIS or Aged Care on or off for your whole organisation.",
    "keywords": [
      "aged care",
      "ndis",
      "segment",
      "care segment",
      "residential",
      "care services",
      "second segment",
      "turn off segment",
      "add segment"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/care-services",
    "when": [
      "At least one care segment must stay on, so you can turn one off only while the other is on.",
      "Starter, Growth and Business include two care segments and Enterprise has no limit, so any plan can run NDIS and Aged Care together."
    ],
    "steps": [
      {
        "text": "At the bottom of the sidebar, click your name (the Settings menu) and choose Care Services.",
        "route": "/settings/care-services"
      },
      {
        "text": "Find the segment's card: NDIS or Aged Care."
      },
      {
        "text": "Click the switch at the top right of the card."
      },
      {
        "text": "Read the confirmation box, then click Confirm."
      }
    ],
    "notes": [
      "The card's badge changes to \"Active since {date}\" when the segment is on, or to \"Off\".",
      "When you turn a segment off, the message ends \"Existing data is preserved but hidden.\" Nothing is deleted.",
      "With both segments on, a button showing your current segment appears next to Sign out at the bottom of the sidebar, so each person can choose the segment they work in."
    ],
    "errors": [
      {
        "message": "At least one care segment must be active.",
        "meaning": "Only one segment is on, so its switch is greyed out (the One segment required notice).",
        "fix": "Turn the other segment on first, then turn this one off."
      },
      {
        "message": "Your plan includes {count} care segment{s}. Upgrade to run more.",
        "meaning": "The page counted every care segment your plan includes as already on. Every plan includes at least two, so you shouldn't see this when you turn on NDIS or Aged Care.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Failed to update capability: {error}",
        "meaning": "The change wasn't saved.",
        "fix": "Reload the page and try again. If it keeps failing, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/modules-and-care-segments.md#turn-a-care-segment-ndis-or-aged-care-on-or-off",
    "checks": [
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Settings menu"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Care Services"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Aged Care"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Confirm"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Active since"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Off"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Existing data is preserved but hidden."
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Sign out"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "At least one care segment must be active."
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "One segment required"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Your plan includes"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "care segment"
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": ". Upgrade to run more."
      },
      {
        "file": "src/pages/CareServices.tsx",
        "text": "Failed to update capability:"
      }
    ]
  },
  {
    "id": "customise-prefixes-tax",
    "version": 1,
    "title": "Set invoice prefix, currency, payment terms and tax rate",
    "summary": "Set the defaults that fill in a new invoice you create on the Finance page: the invoice number prefix, the payment terms and the tax rate.",
    "keywords": [
      "invoice number",
      "prefix",
      "currency",
      "gst",
      "tax",
      "payment terms",
      "date format"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings?tab=customize",
    "when": [
      "Your workspace settings must load first. If they can't be loaded, a message at the top of the tab says changes are blocked until they load."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings."
      },
      {
        "text": "Open the Customize tab.",
        "route": "/settings?tab=customize"
      },
      {
        "text": "In Number Formats & Prefixes, type the start of your invoice numbers in Invoice Prefix."
      },
      {
        "text": "Type the start of your sales order numbers in Order Prefix."
      },
      {
        "text": "Check that Currency shows AUD, and choose AUD if it doesn't."
      },
      {
        "text": "Type the number of days until an invoice is due in Payment Terms (days)."
      },
      {
        "text": "Type the tax rate for new invoice lines in Default Tax Rate (%)."
      },
      {
        "text": "Click anywhere outside the box to save your last change."
      }
    ],
    "notes": [
      "\"Saving...\" shows at the bottom of the tab while a change is saved. No other message appears when it works.",
      "Each box saves as soon as you click outside it, and Currency saves as soon as you choose. An empty Invoice Prefix saves as INV, an empty Order Prefix saves as SO, and an empty or 0 Payment Terms (days) saves as 30.",
      "On the Finance page, New Invoice opens Create Invoice with an invoice number made from your prefix (for example INV-0001), a due date that many days after today, and your tax rate on each new line. You can change any of them before you save the invoice.",
      "Changing Currency changes only the currency shown beside amounts on pages such as Finance and Expenses. No amount is converted and billing is in Australian dollars, so keep it on AUD.",
      "Date Format and the Module Defaults card (Default Deal Stage, Default Project Status and Default Task Priority) are saved, but no page reads them yet, so changing them has no effect: dates keep their usual format everywhere.",
      "The Module Defaults are meant for the Sales & CRM and Projects modules, which have no guides yet.",
      "If the Customize tab opens before your saved settings have loaded (for example when you go straight to it from a link), the Currency, Date Format and Module Defaults lists can show the default choices instead of what is saved. Open another tab, then come back to Customize to see the saved choices before you change anything."
    ],
    "errors": [
      {
        "message": "Your settings haven't loaded yet — nothing was saved. Refresh and try again.",
        "meaning": "Your workspace settings hadn't loaded when you changed a box, so nothing was saved.",
        "fix": "Refresh the page and make the change again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/organisation-settings.md#set-invoice-prefix-currency-payment-terms-and-tax-rate",
    "checks": [
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Profile &amp; settings"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Customize"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Number Formats & Prefixes"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Invoice Prefix"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Order Prefix"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Currency"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "AUD"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Payment Terms (days)"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Default Tax Rate (%)"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Saving..."
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "New Invoice"
      },
      {
        "file": "src/components/finance/CreateInvoiceDialog.tsx",
        "text": "Create Invoice"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Date Format"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Module Defaults"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Default Deal Stage"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Default Project Status"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Default Task Priority"
      },
      {
        "file": "src/hooks/use-tenant-settings.ts",
        "text": "Your settings haven't loaded yet — nothing was saved. Refresh and try again."
      }
    ]
  },
  {
    "id": "qualification-expiry-emails",
    "version": 1,
    "title": "Email workers about expiring qualifications",
    "summary": "Add an email to the reminders workers get when one of their qualifications is about to expire.",
    "keywords": [
      "expiry",
      "reminder",
      "qualification",
      "email workers",
      "renew"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings?tab=customize",
    "when": [
      "Check on Integrations status that outbound email is live. The reminder emails go through the platform email queue.",
      "Make sure workers have an email address on their employee record. A worker with no valid email address gets no reminder email."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings."
      },
      {
        "text": "Open the Customize tab.",
        "route": "/settings?tab=customize"
      },
      {
        "text": "In Qualification Expiry Reminders, turn on Email workers too."
      }
    ],
    "notes": [
      "\"Expiry emails on\" — from the next daily run, each new worker reminder is also emailed to the worker. It comes from your own email domain if you have set one up and it is verified, otherwise from your organisation's name at the ProtectorCare no-reply address. A reminder that already went out in-app isn't emailed again.",
      "\"Expiry emails off\" — shown when you turn the switch off. Emails stop; the in-app reminders carry on.",
      "Workers get an in-app reminder 90, 30 and 7 days before a qualification expires and on the day, if they have a login. Managers and admins are told in-app from 30 days."
    ],
    "errors": [
      {
        "message": "Your settings haven't loaded yet — nothing was saved. Refresh and try again.",
        "meaning": "Your workspace settings hadn't loaded when you used the switch, so nothing was saved.",
        "fix": "Refresh the page and turn the switch on again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/organisation-settings.md#email-workers-about-expiring-qualifications",
    "checks": [
      {
        "file": "src/pages/Settings.tsx",
        "text": "Integrations status"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Profile &amp; settings"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Customize"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Qualification Expiry Reminders"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Email workers too"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Expiry emails on"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Expiry emails off"
      },
      {
        "file": "src/hooks/use-tenant-settings.ts",
        "text": "Your settings haven't loaded yet — nothing was saved. Refresh and try again."
      }
    ]
  },
  {
    "id": "approval-response-time",
    "version": 1,
    "title": "Set how long approvals have before they escalate",
    "summary": "Choose how many hours a request on the Approvals and Requests pages can wait before it is overdue.",
    "keywords": [
      "approval",
      "escalate",
      "sla",
      "overdue",
      "hours"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings?tab=customize",
    "when": [
      "Your workspace settings must load first. If they can't be loaded, the hours box is greyed out."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings."
      },
      {
        "text": "Open the Customize tab.",
        "route": "/settings?tab=customize"
      },
      {
        "text": "In Approval response time, type the number of hours in the box before hours (default 48)."
      },
      {
        "text": "Click anywhere outside the box to save it."
      }
    ],
    "notes": [
      "\"Approvals escalate after {hours} h\" — requests raised from now on, on the Requests tab of Approvals and on the Requests page, are due that many hours after they are raised. Requests already waiting keep their due time.",
      "An approval under My approvals follows its workflow step's own time limit when the step has one. When it doesn't, the new number applies straight away, counted from when the approval was raised.",
      "If the number is the one already saved, nothing is saved again and no message appears."
    ],
    "errors": [
      {
        "message": "Enter between 1 and 9,999 hours.",
        "meaning": "The box is empty, or the number is below 1 or above 9,999.",
        "fix": "Type a whole number from 1 to 9,999, then click outside the box."
      },
      {
        "message": "Your settings haven't loaded yet — nothing was saved. Refresh and try again.",
        "meaning": "Your workspace settings hadn't finished loading when you saved.",
        "fix": "Refresh the page and type the hours again."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/organisation-settings.md#set-how-long-approvals-have-before-they-escalate",
    "checks": [
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Profile &amp; settings"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Customize"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Approval response time"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "hours (default 48)"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Requests"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Approvals escalate after"
      },
      {
        "file": "src/pages/Finance.tsx",
        "text": "My approvals"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Enter between 1 and 9,999 hours."
      },
      {
        "file": "src/hooks/use-tenant-settings.ts",
        "text": "Your settings haven't loaded yet — nothing was saved. Refresh and try again."
      }
    ]
  },
  {
    "id": "laya-decisions",
    "version": 1,
    "title": "Turn on Laya decisions",
    "summary": "Switch on Laya, which flags possible urgency, safety concerns and unreported incidents for a person to decide.",
    "keywords": [
      "laya",
      "urgency",
      "safety flag",
      "shadow",
      "suggest"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings?tab=company",
    "when": [
      "Your organisation is on the Enterprise plan, with the AI Assistant module switched on. AI Assistant is an Enterprise add-on, and Laya sends nothing while it is off.",
      "The Connection line on the card must say Healthy. ProtectorCare sets up the Laya server; if it says Not configured, contact ProtectorCare support."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings."
      },
      {
        "text": "Open the Company tab.",
        "route": "/settings?tab=company"
      },
      {
        "text": "On the Laya decisions card, check that the line under Connection says Healthy. Click Re-check to ask the server again."
      },
      {
        "text": "Click Test a decision if you want to see the server answer one fixed test question."
      },
      {
        "text": "Turn on the Laya on switch."
      },
      {
        "text": "In Mode, choose Shadow — record only."
      },
      {
        "text": "Turn on the switch for each check you want, for example Helpdesk triage or Incident check on shift notes."
      },
      {
        "text": "Click Save."
      }
    ],
    "notes": [
      "\"Laya settings saved\" — the badge beside Laya decisions changes to On — Shadow.",
      "In Shadow mode Laya records what it would have flagged under Last 30 days, without showing anyone or sending notifications. When its results match your team's own decisions, choose Suggest — show staff, notify and click Save: staff then see badges on Helpdesk, Live Chat and the review queue, and managers are told about possible urgency, safety concerns and incidents.",
      "\"Last changed {when} by {name}.\" shows beside Save, and every change is recorded in your organisation's audit log.",
      "There is no guide yet for the Laya review queue that the Review queue link opens."
    ],
    "errors": [
      {
        "message": "Not configured. {detail} A platform administrator sets this up (docs/laya-hosting.md); until then Laya cannot be switched on.",
        "meaning": "No Laya server has been set up yet, so Laya on stays greyed out.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Unreachable. {host} ({region}): {reason}. Nothing is being checked while it is down — every assessment is recorded as failed.",
        "meaning": "The Laya server didn't answer its health check.",
        "fix": "Click Re-check later. If it stays unreachable, contact ProtectorCare support."
      },
      {
        "message": "Misconfigured. {host} ({region}): {problem}",
        "meaning": "The Laya server answers, but isn't serving the model it should, so Laya can't be switched on.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Needs a healthy connection{ and the AI Assistant module} first.",
        "meaning": "Laya on stays greyed out until the connection is healthy (and, when the message says so, the AI Assistant module is on).",
        "fix": "Fix what the message names, then click Re-check."
      },
      {
        "message": "The AI Assistant module (your organisation's AI setting) is off. Laya sends nothing while it is off.",
        "meaning": "Your organisation's AI Assistant module is switched off.",
        "fix": "On the Enterprise plan, a company admin switches on AI Assistant in App Store, then comes back. On any other plan, Laya needs the Enterprise plan: contact ProtectorCare sales."
      },
      {
        "message": "Switch on the AI Assistant module (your organisation's AI setting) before turning Laya on.",
        "meaning": "The server refused to switch Laya on because the AI Assistant module is off.",
        "fix": "On the Enterprise plan, a company admin switches on AI Assistant in App Store, then you click Save again. On any other plan, Laya needs the Enterprise plan: contact ProtectorCare sales."
      },
      {
        "message": "Test decision failed: {reason}",
        "meaning": "The test question got no good answer from the Laya server.",
        "fix": "Click Re-check. If the test keeps failing, contact ProtectorCare support."
      },
      {
        "message": "0.05 – 0.95",
        "meaning": "A box under Thresholds holds a number outside 0.05 to 0.95, so Save stays greyed out.",
        "fix": "Type a number from 0.05 to 0.95, or clear the box to use the default."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/organisation-settings.md#turn-on-laya-decisions",
    "checks": [
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Connection"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Healthy"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Not configured"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Profile &amp; settings"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Company"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Laya decisions"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Re-check"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Test a decision"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Laya on"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Mode"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Shadow — record only"
      },
      {
        "file": "src/lib/laya.ts",
        "text": "Helpdesk triage"
      },
      {
        "file": "src/lib/laya.ts",
        "text": "Incident check on shift notes"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "On — Shadow"
      },
      {
        "file": "src/hooks/use-laya.ts",
        "text": "Laya settings saved"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Last 30 days"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Suggest — show staff, notify"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Last changed"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Review queue"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Not configured."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "A platform administrator sets this up (docs/laya-hosting.md); until then Laya cannot be switched on."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Unreachable."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": ". Nothing is being checked while it is down — every assessment is recorded as failed."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Misconfigured."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Needs a healthy connection"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "first."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "The AI Assistant module (your organisation's AI setting) is off. Laya sends nothing while it is off."
      },
      {
        "file": "src/lib/laya.ts",
        "text": "Switch on the AI Assistant module (your organisation's AI setting) before turning Laya on."
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Test decision failed:"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "0.05 – 0.95"
      },
      {
        "file": "src/components/laya/LayaSettingsCard.tsx",
        "text": "Thresholds"
      }
    ]
  },
  {
    "id": "declare-registration",
    "version": 1,
    "title": "Declare your NDIS or aged-care registration",
    "summary": "Tell ProtectorCare, program by program, whether your organisation is registered or works under the Protector & Care umbrella.",
    "keywords": [
      "registered provider",
      "registration",
      "umbrella",
      "claim directly",
      "ndis number",
      "ndis registration number",
      "approved provider number",
      "aged care registration",
      "pending verification",
      "not declared"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin?tab=registration",
    "lead": "Declaring Registered doesn't unlock claiming by itself. The number has to be verified first.",
    "when": [
      "Have your number ready: the NDIS registration number from the NDIS Commission, or your approved provider number for aged care.",
      "If you answered the registration question in the set-up wizard, that program already shows a status here. Change it only if it's wrong: saving a registered declaration again sends it back for verification.",
      "If your workspace belongs to a PRTCAS subcontractor, you can't declare it registered here. Use Registration — leave PRTCAS on the same tab instead."
    ],
    "steps": [
      {
        "text": "Press Ctrl/Cmd+K and choose Admin under Navigation."
      },
      {
        "text": "Open the Registration tab.",
        "route": "/admin?tab=registration"
      },
      {
        "text": "In Provider registration, find NDIS or Aged Care and click Declare registration (it reads Update once the program is declared)."
      },
      {
        "text": "Click Registered if your organisation holds that registration, or Not registered (under umbrella) if it doesn't."
      },
      {
        "text": "If you chose Registered, type your number in the NDIS registration number or Approved provider number box."
      },
      {
        "text": "Click Save."
      }
    ],
    "notes": [
      "\"{program} registration submitted — pending Protector & Care verification before you can claim {program} directly\" — after Registered. The badge changes to Registered — pending verification, every company admin gets a \"{PROGRAM} registration submitted for verification\" notification, and Protector & Care's platform admins are told it is waiting.",
      "\"{program} registration updated\" — after Not registered (under umbrella). The badge changes to Under umbrella. A platform admin sees this message after Registered too, and the badge goes straight to Registered & verified.",
      "If your number matches an active entry in the copy of the official register that ProtectorCare holds, the badge reads Registered & verified \"(register)\" straight away, even though the message says pending.",
      "The Admin page has no sidebar link, and its heading reads Platform Admin even for a company admin."
    ],
    "errors": [
      {
        "message": "Couldn't load registration. Refresh to retry.",
        "meaning": "The tab couldn't read your organisation's declarations.",
        "fix": "Refresh the page. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own.",
        "meaning": "Your workspace belongs to a PRTCAS subcontractor, and a subcontractor can't be registered while it works under PRTCAS.",
        "fix": "If your business is now registered, use We're now registered in Registration — leave PRTCAS on the same tab."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/registration-and-subcontractors.md#declare-your-ndis-or-aged-care-registration",
    "checks": [
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Registration — leave PRTCAS"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Admin"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Registration"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Provider registration"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "NDIS"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Aged Care"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Declare registration"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Update"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Registered"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Not registered (under umbrella)"
      },
      {
        "file": "src/lib/registration.ts",
        "text": "NDIS registration number"
      },
      {
        "file": "src/lib/registration.ts",
        "text": "Approved provider number"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Save"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Registered — pending verification"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "registration submitted — pending Protector & Care verification before you can claim"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "directly"
      },
      {
        "file": "supabase/migrations/20261028150000_resync_function_text_to_repo.sql",
        "text": "registration submitted for verification"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Under umbrella"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Registered &amp; verified"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "registration updated"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "(register)"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Platform Admin"
      },
      {
        "file": "src/components/admin/TenantRegistrationPanel.tsx",
        "text": "Couldn't load registration. Refresh to retry."
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own."
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "We're now registered"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "id: \"admin\", name: \"Admin\""
      }
    ]
  },
  {
    "id": "add-subcontractor",
    "version": 1,
    "title": "Add a non-registered provider as a PRTCAS subcontractor",
    "summary": "Refer a care provider that isn't NDIS or aged-care registered, so PRTCAS can onboard it as a subcontractor.",
    "keywords": [
      "subcontractor",
      "add provider",
      "refer",
      "referral",
      "non-registered",
      "unregistered provider",
      "prtcas",
      "onboard provider",
      "add subcontractor"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin?tab=registration",
    "when": [
      "Make sure the business isn't registered for NDIS or aged care. A registered provider can't be a PRTCAS subcontractor; it signs up for its own workspace instead.",
      "Have the business's legal name and a contact email. The onboarding invite goes to that email address.",
      "The ABN is optional, but if you enter one it must be a real ABN: 11 digits that pass the ATO check."
    ],
    "steps": [
      {
        "text": "Press Ctrl/Cmd+K and choose Admin under Navigation."
      },
      {
        "text": "Open the Registration tab.",
        "route": "/admin?tab=registration"
      },
      {
        "text": "Scroll down to Add a subcontractor."
      },
      {
        "text": "Type the business's legal name in Legal name."
      },
      {
        "text": "Type its Trading name and ABN if you have them."
      },
      {
        "text": "Type the email address of the person who will complete onboarding in Contact email."
      },
      {
        "text": "Click Add subcontractor."
      }
    ],
    "notes": [
      "\"Added. PRTCAS will onboard them — they've been sent an invite, and you'll hear when PRTCAS approves them.\" — the form clears. The business is recorded under PRTCAS, with your organisation as the one that added it, and PRTCAS staff are notified.",
      "When PRTCAS approves or turns down the business, your organisation's managers and admins get a \"Subcontractor approved by PRTCAS\" or \"Subcontractor not approved by PRTCAS\" notification. That outcome is all your organisation is told.",
      "The message appears even if the invite couldn't be sent. If the contact says nothing arrived, ask ProtectorCare support: the business is still recorded, so PRTCAS can follow it up.",
      "Managers can't add a subcontractor. BR-1 says a manager may, and the server would accept one, but the card is only on the Admin page, which managers can't open. Ask a company admin to add the business."
    ],
    "errors": [
      {
        "message": "That business is a registered provider (it is on the NDIS or aged care provider register), so it can't be a PRTCAS subcontractor. A registered provider signs up for its own tenancy.",
        "meaning": "The provider register that ProtectorCare holds lists the business, matched on its ABN or legal name.",
        "fix": "Don't add it. A registered provider signs up for its own workspace."
      },
      {
        "message": "An ABN is 11 digits — this has {count}.",
        "meaning": "Shown under ABN while the number has the wrong length. Add subcontractor stays greyed out.",
        "fix": "Fix the number, or clear the box."
      },
      {
        "message": "That ABN fails the ATO checksum — check for a mistyped or swapped digit.",
        "meaning": "The 11 digits aren't a number the ATO could have issued. Add subcontractor stays greyed out.",
        "fix": "Check the ABN against the business's records, or clear the box."
      },
      {
        "message": "Only an organisation admin or manager can add a subcontractor.",
        "meaning": "Your login no longer holds an admin or manager role in an organisation.",
        "fix": "Ask a company admin to add the business."
      },
      {
        "message": "PRTCAS isn't configured on this platform yet.",
        "meaning": "The platform has no PRTCAS organisation set up to hold subcontractors.",
        "fix": "Contact ProtectorCare support."
      },
      {
        "message": "Your session has expired — sign in again.",
        "meaning": "Your sign-in timed out.",
        "fix": "Sign in again and re-enter the details."
      },
      {
        "message": "could_not_refer",
        "meaning": "The server couldn't record the business and didn't give a reason.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "internal_error",
        "meaning": "Something failed on the server, and the business may not have been added.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/registration-and-subcontractors.md#add-a-non-registered-provider-as-a-prtcas-subcontractor",
    "checks": [
      {
        "file": "src/pages/Admin.tsx",
        "text": "Admin"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Registration"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Add a subcontractor"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Legal name"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Trading name"
      },
      {
        "file": "src/components/OnboardingWizard.tsx",
        "text": "ABN"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Contact email"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Add subcontractor"
      },
      {
        "file": "src/components/subcontractor/SubcontractorRulePanels.tsx",
        "text": "Added. PRTCAS will onboard them — they've been sent an invite, and you'll hear when PRTCAS approves them."
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "Subcontractor approved by PRTCAS"
      },
      {
        "file": "supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql",
        "text": "Subcontractor not approved by PRTCAS"
      },
      {
        "file": "supabase/functions/refer-subcontractor/index.ts",
        "text": "That business is a registered provider (it is on the NDIS or aged care provider register), so it can't be a PRTCAS subcontractor. A registered provider signs up for its own tenancy."
      },
      {
        "file": "supabase/functions/_shared/abn.ts",
        "text": "An ABN is 11 digits — this has"
      },
      {
        "file": "supabase/functions/_shared/abn.ts",
        "text": "That ABN fails the ATO checksum — check for a mistyped or swapped digit."
      },
      {
        "file": "supabase/functions/refer-subcontractor/index.ts",
        "text": "Only an organisation admin or manager can add a subcontractor."
      },
      {
        "file": "supabase/functions/refer-subcontractor/index.ts",
        "text": "PRTCAS isn't configured on this platform yet."
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Your session has expired — sign in again."
      },
      {
        "file": "supabase/functions/refer-subcontractor/index.ts",
        "text": "could_not_refer"
      },
      {
        "file": "supabase/functions/refer-subcontractor/index.ts",
        "text": "internal_error"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "id: \"admin\", name: \"Admin\""
      }
    ]
  },
  {
    "id": "configure-sso",
    "version": 1,
    "title": "Set up single sign-on (Google Workspace or SAML)",
    "summary": "Add a single sign-on configuration for your organisation's email domain, using Google Workspace or a SAML 2.0 identity provider.",
    "keywords": [
      "sso",
      "saml",
      "google workspace",
      "okta",
      "azure",
      "single sign-on",
      "identity provider",
      "enforce sso",
      "domain"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings?tab=sso",
    "lead": "Turning on Enforce SSO does not stop password sign-in yet, and SAML sign-in may not start.",
    "when": [
      "Know the email domain your staff sign in with: the part of their work email after the @.",
      "For SAML 2.0, have your identity provider's entity ID (issuer), sign-in URL and X.509 certificate ready.",
      "Plan to test it with one person on the domain before you tell everyone to use it."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Profile & settings."
      },
      {
        "text": "Open the SSO tab.",
        "route": "/settings?tab=sso"
      },
      {
        "text": "If you use SAML 2.0, copy the ACS URL and Entity ID from Service Provider Details (for your Identity Provider) into your identity provider."
      },
      {
        "text": "Click Add SSO Configuration."
      },
      {
        "text": "In Provider, choose Google Workspace or SAML 2.0."
      },
      {
        "text": "In Email Domain, type your organisation's email domain."
      },
      {
        "text": "For SAML 2.0, fill in SAML Entity ID (Issuer), SAML SSO URL and SAML Certificate (X.509) from your identity provider."
      },
      {
        "text": "Leave the Enforce SSO switch off. Today it only adds an Enforced badge to the row, and people can still sign in with their password."
      },
      {
        "text": "Click Save Configuration."
      }
    ],
    "notes": [
      "\"SSO configuration saved\" — the configuration is listed under its domain with an Active badge, and a Google Workspace or SAML badge.",
      "On the sign-in page, people click Sign in with SSO, type their Work email and click Continue with SSO. ProtectorCare looks up their email domain and, for Google Workspace, sends them to Google to sign in. SAML 2.0 sign-in may not start yet.",
      "To turn a configuration off without deleting it, use the switch on its row (\"SSO {enabled or disabled} for @{domain}\"); the badge changes to Disabled. The bin removes it straight away, with no confirmation (\"SSO config for @{domain} removed\").",
      "Enforce SSO (block password login for this domain) does nothing yet: nothing checks it at sign-in, so people on the domain can still sign in with their password. The Enforced badge, and the line above the list (\"When enforced, users with matching email domains must use SSO to sign in.\"), describe a rule that isn't in force. Nothing in ProtectorCare registers a SAML identity provider with the sign-in service, so SAML 2.0 sign-in may not start at all. Contact ProtectorCare support before you rely on single sign-on.",
      "Google Workspace sign-in starts only if Google sign-in is switched on for ProtectorCare's sign-in service, which nothing on this page can check. Your domain is passed to Google only as a hint, so Google doesn't stop someone finishing the sign-in with an account outside your domain. Test with one person before anyone relies on it."
    ],
    "errors": [
      {
        "message": "Domain is required",
        "meaning": "The Email Domain box is empty.",
        "fix": "Type your organisation's email domain."
      },
      {
        "message": "Please enter a valid domain (e.g. acme.com)",
        "meaning": "The domain has characters a domain can't have, such as an @, a space or https://.",
        "fix": "Type only the domain: letters, numbers, dots and hyphens, ending in a dot and at least two letters."
      },
      {
        "message": "All SAML fields are required",
        "meaning": "You chose SAML 2.0 and left one of the three SAML boxes empty.",
        "fix": "Fill in all three boxes from your identity provider."
      },
      {
        "message": "Failed to save SSO config",
        "meaning": "The configuration wasn't saved. Usually the server's own reason appears instead of this text, for example when that domain already has a configuration in your organisation.",
        "fix": "Check the list. To replace a configuration, remove the old one first."
      },
      {
        "message": "Failed to update SSO config",
        "meaning": "The switch didn't change the configuration.",
        "fix": "Reload the page and try again."
      },
      {
        "message": "Failed to remove SSO config",
        "meaning": "The configuration wasn't removed.",
        "fix": "Reload the page and try again."
      },
      {
        "message": "Enter your work email address.",
        "meaning": "On the sign-in page, the Work email box doesn't hold a full email address.",
        "fix": "Type the whole work email address."
      },
      {
        "message": "Single sign-on isn’t set up for that email domain. Sign in with your password instead.",
        "meaning": "On the sign-in page, no switched-on configuration matches the domain typed. The configuration is missing, switched off, or the domain is spelt differently.",
        "fix": "Check that the domain shows Active on the SSO tab. Meanwhile, sign in with a password."
      },
      {
        "message": "Single sign-on couldn’t start. Ask your administrator to check the SSO setup, or sign in with your password.",
        "meaning": "The domain lookup failed (for example, too many tries from the same network), or Google or the identity provider couldn't be started. For SAML this is expected today.",
        "fix": "Sign in with a password. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/security-policy-and-sso.md#set-up-single-sign-on-google-workspace-or-saml",
    "checks": [
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SAML 2.0"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Profile &amp; settings"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SSO"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "ACS URL"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Entity ID"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Service Provider Details (for your Identity Provider)"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Add SSO Configuration"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Provider"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Google Workspace"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Email Domain"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SAML Entity ID (Issuer)"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SAML SSO URL"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SAML Certificate (X.509)"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Enforce SSO"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Enforced"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Save Configuration"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Active"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SAML"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SSO configuration saved"
      },
      {
        "file": "src/components/auth/SsoSignIn.tsx",
        "text": "Sign in with SSO"
      },
      {
        "file": "src/components/auth/SsoSignIn.tsx",
        "text": "Work email"
      },
      {
        "file": "src/components/auth/SsoSignIn.tsx",
        "text": "Continue with SSO"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Disabled"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "for @"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "SSO config for @"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "removed"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Enforce SSO (block password login for this domain)"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "When enforced, users with matching email domains must use SSO to sign in."
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Domain is required"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Please enter a valid domain (e.g. acme.com)"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "All SAML fields are required"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Failed to save SSO config"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Failed to update SSO config"
      },
      {
        "file": "src/components/admin/SSOConfigManager.tsx",
        "text": "Failed to remove SSO config"
      },
      {
        "file": "src/components/auth/SsoSignIn.tsx",
        "text": "Enter your work email address."
      },
      {
        "file": "src/components/auth/SsoSignIn.tsx",
        "text": "Single sign-on isn’t set up for that email domain. Sign in with your password instead."
      },
      {
        "file": "src/components/auth/SsoSignIn.tsx",
        "text": "Single sign-on couldn’t start. Ask your administrator to check the SSO setup, or sign in with your password."
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "{isAdmin && <TabsTrigger value=\"sso\">"
      }
    ]
  },
  {
    "id": "trial-add-payment-details",
    "version": 1,
    "title": "Add payment details during your free trial",
    "summary": "Put a card on file before the 30-day trial ends, so the workspace keeps running without a lock.",
    "keywords": [
      "add card",
      "credit card",
      "card",
      "payment details",
      "add payment",
      "trial",
      "free trial",
      "days left",
      "trial ends",
      "before trial ends"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/subscription",
    "when": [
      "Your workspace is in its free trial. A bar at the top of each page shows how many days are left.",
      "Pick your plan and billing cycle first if you want to: checkout uses the plan you are trialling (Starter if you haven't chosen one) and its cycle."
    ],
    "steps": [
      {
        "text": "Click Add payment details on the trial bar at the top of the page.",
        "route": "/settings/subscription"
      },
      {
        "text": "On the Subscription page, click Add payment details in the free-trial box."
      },
      {
        "text": "In Stripe's checkout, enter your card details and confirm."
      }
    ],
    "notes": [
      "Stripe brings you back to the Subscription page. Once Stripe has confirmed the card, the trial box says \"Your payment details are on file.\" and shows the date your subscription starts.",
      "The bar at the top of each page changes to \"Free trial: {days} left. Your subscription starts {when} — the card on file is charged then.\"",
      "With less than 48 hours of the trial left, there is no trial box: your plan shows as active straight away, and nothing is charged until the trial's end date."
    ],
    "errors": [
      {
        "message": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you.",
        "meaning": "Stripe has no price for this plan and billing cycle yet.",
        "fix": "Email the address in the message, or try the other billing cycle."
      },
      {
        "message": "You already have a subscription — change plan from Apps & modules instead of starting a new one.",
        "meaning": "Your workspace already has a Stripe subscription, so a second checkout is refused.",
        "fix": "Use Manage billing & cancel to update the card on that subscription."
      },
      {
        "message": "Only company admins can change the plan.",
        "meaning": "Your login doesn't have the company admin role.",
        "fix": "Ask a company admin to add the payment details."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/trial-plans-and-billing.md#add-payment-details-during-your-free-trial",
    "checks": [
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Add payment details"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Your payment details are on file."
      },
      {
        "file": "src/lib/trial.ts",
        "text": "Free trial:"
      },
      {
        "file": "src/lib/trial.ts",
        "text": "left. Your subscription starts"
      },
      {
        "file": "src/lib/trial.ts",
        "text": "— the card on file is charged then."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "You already have a subscription — change plan from Apps & modules instead of starting a new one."
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Manage billing &amp; cancel"
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "Only company admins can change the plan."
      }
    ]
  },
  {
    "id": "trial-activate",
    "version": 1,
    "title": "Activate your subscription after the trial or a failed payment",
    "summary": "Unlock your workspace when it shows \"Activate your subscription\" after the trial or a failed payment.",
    "keywords": [
      "trial",
      "locked",
      "activate",
      "expired",
      "payment failed",
      "grace",
      "pay now"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/subscription",
    "when": [
      "The lock appears when the 30-day trial ends without payment details, or 10 days after a failed payment that is still unpaid.",
      "While it is locked, back-office pages show Activate your subscription instead of their content. The Subscription page and the MFA page still open, so you can always pay.",
      "To activate on a different plan, click Choose a different plan on the lock screen and pick the plan first."
    ],
    "steps": [
      {
        "text": "On the lock screen, click Activate your subscription. After a failed payment the button reads Activate — pay now."
      },
      {
        "text": "In Stripe, enter or update your card and pay."
      },
      {
        "text": "Go back to ProtectorCare and reload the page if it still shows the lock."
      }
    ],
    "notes": [
      "The lock lifts once Stripe confirms the payment.",
      "As the Subscription page says: \"Nothing has been deleted — your workspace picks up exactly where it left off.\""
    ],
    "errors": [
      {
        "message": "Ask your organisation's admin to activate the subscription. Nothing has been deleted.",
        "meaning": "Your login isn't a company admin, so you can't activate.",
        "fix": "Ask a company admin in your organisation."
      },
      {
        "message": "Your 30-day free trial ended {on date}.",
        "meaning": "The trial ended without payment details.",
        "fix": "Click Activate your subscription."
      },
      {
        "message": "The first payment after your free trial didn't go through, and the 10-day grace period has ended.",
        "meaning": "The first charge failed and wasn't paid within 10 days.",
        "fix": "Click Activate — pay now and pay with a working card."
      },
      {
        "message": "Your subscription payment didn't go through, and the 10-day grace period has ended.",
        "meaning": "A renewal charge failed and wasn't paid within 10 days.",
        "fix": "Click Activate — pay now and pay with a working card."
      },
      {
        "message": "No billing account was found for this workspace. Choose a plan on the Subscription page.",
        "meaning": "There is no Stripe customer on file for this workspace.",
        "fix": "Click Choose a different plan and pick a plan."
      },
      {
        "message": "Couldn't open the payment page. Please try again.",
        "meaning": "Stripe's payment page couldn't be opened.",
        "fix": "Try again. If it keeps failing, contact ProtectorCare support."
      },
      {
        "message": "Couldn't load your subscription. Reload the page and try again.",
        "meaning": "Your plan details didn't load, so checkout can't start.",
        "fix": "Reload the page, then click the button again."
      },
      {
        "message": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you.",
        "meaning": "Stripe has no price for this plan and billing cycle yet.",
        "fix": "Email the address in the message."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/trial-plans-and-billing.md#activate-your-subscription-after-the-trial-or-a-failed-payment",
    "checks": [
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Activate your subscription"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Choose a different plan"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Activate — pay now"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Nothing has been deleted — your workspace picks up exactly where it left off."
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Ask your organisation's admin to activate the subscription. Nothing has been deleted."
      },
      {
        "file": "src/lib/trial.ts",
        "text": "Your 30-day free trial ended"
      },
      {
        "file": "src/lib/trial.ts",
        "text": "The first payment after your free trial didn't go through, and the 10-day grace period has ended."
      },
      {
        "file": "src/lib/trial.ts",
        "text": "Your subscription payment didn't go through, and the 10-day grace period has ended."
      },
      {
        "file": "src/components/billing/ActivateSubscriptionButton.tsx",
        "text": "No billing account was found for this workspace. Choose a plan on the Subscription page."
      },
      {
        "file": "src/components/billing/ActivateSubscriptionButton.tsx",
        "text": "Couldn't open the payment page. Please try again."
      },
      {
        "file": "src/components/billing/ActivateSubscriptionButton.tsx",
        "text": "Couldn't load your subscription. Reload the page and try again."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you."
      }
    ]
  },
  {
    "id": "subscription-change-plan",
    "version": 1,
    "title": "Change your plan or billing cycle",
    "summary": "Upgrade, downgrade or switch to annual billing, and see when you're charged.",
    "keywords": [
      "plan",
      "upgrade",
      "downgrade",
      "annual",
      "monthly",
      "billing",
      "subscription",
      "pricing"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/subscription",
    "when": [
      "During the free trial, before you add payment details, switching plans is free and instant, and no card is needed.",
      "With a paid subscription, upgrades are charged pro-rata today, and downgrades wait until your next renewal.",
      "Enterprise is a tailored agreement: its button opens an email to the sales team."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Subscription.",
        "route": "/settings/subscription"
      },
      {
        "text": "In Current plan, click Change plan. It says Choose a plan if no plan is on file yet."
      },
      {
        "text": "In Choose a plan, pick Monthly or Annual — 2 months free."
      },
      {
        "text": "Click the button on the plan you want, for example Switch now — free during trial, Upgrade — pro-rata today or Downgrade — next cycle."
      },
      {
        "text": "To change only how often you're billed, click Switch to annual billing — 2 months free or Switch to monthly billing next to Change plan instead."
      }
    ],
    "notes": [
      "\"Plan switched — free during your trial. Reloading your workspace…\" — the page reloads with the new plan's modules.",
      "\"Upgraded — the pro-rata difference has been invoiced. Reloading your workspace…\" — Stripe has charged the difference for the rest of this billing period.",
      "\"Downgrade scheduled for {date} — you keep your current plan until then\" — until then, the Subscription page shows which plan you're moving to and when.",
      "Managers can see buttons that lead to the Subscription page, such as Upgrade Plan on Settings → Subscription & Billing and Upgrade plan on a module that isn't switched on. They take a manager back to their home page instead. Ask a company admin to change the plan."
    ],
    "errors": [
      {
        "message": "Annual billing isn't available for this plan yet.",
        "meaning": "That plan has no annual price, so its button is greyed out.",
        "fix": "Choose Monthly, or another plan."
      },
      {
        "message": "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again.",
        "meaning": "Stripe couldn't take the upgrade charge, so nothing changed.",
        "fix": "Update the card through Manage billing & cancel, then try again."
      },
      {
        "message": "Your subscription isn't active — update your payment details in the billing portal first.",
        "meaning": "Stripe doesn't have the subscription as active.",
        "fix": "Update the card through Manage billing & cancel, then try again."
      },
      {
        "message": "Your trial has ended — add payment details to change plans.",
        "meaning": "The trial ended while you were switching.",
        "fix": "Follow Activate your subscription after the trial or a failed payment."
      },
      {
        "message": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you.",
        "meaning": "Stripe has no price for this plan and billing cycle yet.",
        "fix": "Email the address in the message."
      },
      {
        "message": "Only company admins can change the plan.",
        "meaning": "Your login doesn't have the company admin role.",
        "fix": "Ask a company admin."
      },
      {
        "message": "stripe_error",
        "meaning": "Stripe refused the change for another reason.",
        "fix": "Try again later. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/trial-plans-and-billing.md#change-your-plan-or-billing-cycle",
    "checks": [
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Subscription"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Current plan"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Change plan"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Choose a plan"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Monthly"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Annual — 2 months free"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Switch now — free during trial"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Upgrade — pro-rata today"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Downgrade — next cycle"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Switch to annual billing — 2 months free"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Switch to monthly billing"
      },
      {
        "file": "src/hooks/use-plan-switch.ts",
        "text": "Plan switched — free during your trial. Reloading your workspace…"
      },
      {
        "file": "src/hooks/use-plan-switch.ts",
        "text": "Upgraded — the pro-rata difference has been invoiced. Reloading your workspace…"
      },
      {
        "file": "src/hooks/use-plan-switch.ts",
        "text": "Downgrade scheduled for"
      },
      {
        "file": "src/hooks/use-plan-switch.ts",
        "text": "— you keep your current plan until then"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Upgrade Plan"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Subscription & Billing"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Annual billing isn't available for this plan yet."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again."
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Manage billing &amp; cancel"
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "Your subscription isn't active — update your payment details in the billing portal first."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "Your trial has ended — add payment details to change plans."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you."
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "Only company admins can change the plan."
      },
      {
        "file": "supabase/functions/billing/change-plan.ts",
        "text": "stripe_error"
      }
    ]
  },
  {
    "id": "compare-plans",
    "version": 1,
    "title": "Compare plans and what each includes",
    "summary": "See each plan's modules and limits; admins confirm changes.",
    "keywords": [
      "plan",
      "compare",
      "modules",
      "include",
      "enterprise",
      "growth",
      "business",
      "starter",
      "price",
      "cost",
      "how much",
      "per worker"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/apps",
    "when": [
      "Every plan includes the dashboard, settings, branding and Apps & modules. Reporting comes with the Growth plan and above.",
      "Plans are billed per active worker, never below the plan's minimum."
    ],
    "steps": [
      {
        "text": "Open Apps & modules from the Platform group in the sidebar.",
        "route": "/apps"
      },
      {
        "text": "Click a plan card to see every module it includes and its limits. Back to Apps & modules takes you back to the plan cards."
      },
      {
        "text": "To move to a plan, click Upgrade to {plan} or Switch to {plan} on its detail, or Upgrade, Downgrade or Choose on its card. For Enterprise, Contact sales opens an email to the sales team."
      },
      {
        "text": "Read the confirmation: the Billing change, the modules added or removed, and the plan's limits. Nothing changes until you confirm."
      },
      {
        "text": "If you are a company admin, click the confirm button, for example Confirm upgrade — pay pro-rata today, Confirm downgrade — change next cycle or Continue to checkout. To back out, click Cancel — keep {plan}."
      }
    ],
    "notes": [
      "The change happens exactly as on the Subscription page, with the same messages, for example \"Plan switched — free during your trial. Reloading your workspace…\".",
      "On a downgrade the confirmation says \"Records in removed modules are kept, not deleted — they come back if you upgrade again.\"",
      "The Enterprise plan card says it includes \"SSO, IP allowlists\". IP allow-lists are not built. Single sign-on can be set up, but its Enforce SSO switch doesn't block password sign-in. Check with ProtectorCare support before relying on either.",
      "Apps & modules says \"Every plan also includes the platform: dashboard, settings, reporting, branding and Apps & modules.\" Reporting isn't in every plan: it comes with the Growth plan and above. On the Free and Starter plans, the Reporting page says its module is not switched on."
    ],
    "errors": [
      {
        "message": "Your tenant admin confirms plan changes.",
        "meaning": "You're a manager. You can compare plans but not change them.",
        "fix": "Ask a company admin to make the change."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The plans or your subscription didn't load.",
        "fix": "Click Try again."
      },
      {
        "message": "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again.",
        "meaning": "Stripe couldn't take the upgrade charge, so nothing changed.",
        "fix": "Update the card through Manage billing & cancel, then try again."
      },
      {
        "message": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you.",
        "meaning": "Stripe has no price for this plan yet.",
        "fix": "Email the address in the message."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/trial-plans-and-billing.md#compare-plans-and-what-each-includes",
    "checks": [
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Apps & modules"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Platform"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Back to Apps & modules"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Upgrade to"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Switch to"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Upgrade"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Downgrade"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Choose"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Contact sales"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Billing change"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Confirm upgrade — pay pro-rata today"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Confirm downgrade — change next cycle"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Continue to checkout"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Cancel — keep"
      },
      {
        "file": "src/hooks/use-plan-switch.ts",
        "text": "Plan switched — free during your trial. Reloading your workspace…"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Records in removed modules are kept, not deleted — they come back if you upgrade again."
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "SSO, IP allowlists"
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Every plan also includes the platform: dashboard, settings, reporting, branding and Apps & modules."
      },
      {
        "file": "src/pages/AppsModules.tsx",
        "text": "Your tenant admin confirms plan changes."
      },
      {
        "file": "src/components/billing/ActivateSubscriptionButton.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again."
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Manage billing &amp; cancel"
      },
      {
        "file": "src/lib/stripe.ts",
        "text": "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you."
      }
    ]
  },
  {
    "id": "subscription-update-card-cancel",
    "version": 1,
    "title": "Update your card, see invoices or cancel",
    "summary": "Open the Stripe billing portal to change your card or cancel, and see ProtectorCare invoices.",
    "keywords": [
      "card",
      "credit card",
      "cancel",
      "invoices",
      "billing portal",
      "stripe",
      "receipt"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/subscription",
    "when": [
      "Payment details have been added through Stripe. Invoices and Manage billing & cancel appear only after that.",
      "During the free trial with no card on file yet, click Add payment details in the free-trial box instead."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Subscription.",
        "route": "/settings/subscription"
      },
      {
        "text": "Scroll to Invoices and click View, Pay or PDF on an invoice."
      },
      {
        "text": "To change your card or cancel, click Manage billing & cancel under your plan."
      },
      {
        "text": "In Manage your subscription, click Open billing portal."
      },
      {
        "text": "In Stripe's billing portal, update your payment method or cancel the subscription."
      }
    ],
    "notes": [
      "\"Cancelling keeps access until the end of your current period.\" — the Manage your subscription box says this before you open the portal.",
      "Changes you make in Stripe's portal reach ProtectorCare automatically, and the portal links you back to the Subscription page.",
      "\"Showing the latest 36 — older invoices are in the Stripe billing portal.\" appears when you have more invoices than the list shows.",
      "Recent Invoices on Settings → Subscription & Billing lists your organisation's own invoices, not ProtectorCare's. ProtectorCare invoices are under Invoices on the Subscription page.",
      "Unsubscribe in the Control Wizard's Exit section opens the email-unsubscribe page. It doesn't cancel your subscription. Cancel with Manage billing & cancel instead."
    ],
    "errors": [
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "ProtectorCare couldn't open Stripe's billing portal. The message is the same whatever the reason.",
        "fix": "Try again. If it keeps happening, contact ProtectorCare support."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The invoice list couldn't be read from Stripe.",
        "fix": "Click Try again."
      },
      {
        "message": "Stripe has no invoices for this workspace yet.",
        "meaning": "Stripe hasn't raised an invoice yet, for example during the trial.",
        "fix": "Nothing to do. Invoices appear after the first charge."
      },
      {
        "message": "Nothing has been invoiced yet — invoices appear here once payment details are added.",
        "meaning": "No Stripe customer is on file for this workspace.",
        "fix": "Add payment details first."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/trial-plans-and-billing.md#update-your-card-see-invoices-or-cancel",
    "checks": [
      {
        "file": "src/components/billing/BillingInvoicesCard.tsx",
        "text": "Invoices"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Manage billing &amp; cancel"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Add payment details"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Subscription"
      },
      {
        "file": "src/components/billing/BillingInvoicesCard.tsx",
        "text": "View"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Pay"
      },
      {
        "file": "src/components/billing/BillingInvoicesCard.tsx",
        "text": "PDF"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Manage your subscription"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Open billing portal"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Cancelling keeps access until the end of your current period."
      },
      {
        "file": "src/components/billing/BillingInvoicesCard.tsx",
        "text": "Showing the latest 36 — older invoices are in the Stripe billing portal."
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Recent Invoices"
      },
      {
        "file": "src/pages/Settings.tsx",
        "text": "Subscription & Billing"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Unsubscribe"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Control Wizard"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Exit"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      },
      {
        "file": "src/components/billing/ActivateSubscriptionButton.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Try again"
      },
      {
        "file": "src/components/billing/BillingInvoicesCard.tsx",
        "text": "Stripe has no invoices for this workspace yet."
      },
      {
        "file": "src/components/billing/BillingInvoicesCard.tsx",
        "text": "Nothing has been invoiced yet — invoices appear here once payment details are added."
      }
    ]
  },
  {
    "id": "sync-billable-workers",
    "version": 1,
    "title": "Update the worker count you're billed for",
    "summary": "Send your active worker count to Stripe now, so your next invoice uses it (never fewer than the plan minimum).",
    "keywords": [
      "workers",
      "seats",
      "bill",
      "count",
      "minimum",
      "per worker"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings/subscription",
    "when": [
      "Your plan is billed per worker and payment details have been added. Sync workers now appears only then.",
      "Add or deactivate employee records first. The count is of active employee records."
    ],
    "steps": [
      {
        "text": "Click your avatar in the top-right corner (the Account menu) and choose Subscription.",
        "route": "/settings/subscription"
      },
      {
        "text": "In Current plan, check the Billable workers figure."
      },
      {
        "text": "Click Sync workers now."
      }
    ],
    "notes": [
      "\"Stripe updated: {count} billable workers from your next invoice\" — Stripe's count changed. Nothing is charged now.",
      "\"Up to date: {count} billable workers\" — Stripe already had this count.",
      "The line under the figures shows \"Last synced to Stripe {time}.\""
    ],
    "errors": [
      {
        "message": "Edge Function returned a non-2xx status code",
        "meaning": "The count couldn't be sent to Stripe. The message is the same whatever the reason.",
        "fix": "Try again later. Stripe also gets the count before each renewal. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/trial-plans-and-billing.md#update-the-worker-count-youre-billed-for",
    "checks": [
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Sync workers now"
      },
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Subscription"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Current plan"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Billable workers"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Stripe updated:"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "billable workers from your next invoice"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Up to date:"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "billable workers"
      },
      {
        "file": "src/pages/SubscriptionSettings.tsx",
        "text": "Last synced to Stripe"
      },
      {
        "file": "src/lib/edge-function-error.ts",
        "text": "Edge Function returned a non-2xx status code"
      }
    ]
  },
  {
    "id": "change-user-role",
    "version": 1,
    "title": "Make someone a manager or company admin, or remove a role",
    "summary": "Give or remove a role for someone who already has a login in your organisation.",
    "keywords": [
      "role",
      "admin",
      "manager",
      "permission",
      "promote",
      "rights",
      "remove admin",
      "access",
      "company admin",
      "viewer",
      "employee",
      "last admin",
      "auditor"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin?tab=users",
    "when": [
      "The person must already have a login in your organisation, so that they are listed in Users & Role Management. A new office login comes from ProtectorCare support.",
      "To take company_admin away from someone, another person in your organisation must already hold it."
    ],
    "steps": [
      {
        "text": "In the search box at the top of the page, type admin and choose Admin under Modules.",
        "route": "/admin?tab=users"
      },
      {
        "text": "On the Users & Roles tab, find the person in Users & Role Management."
      },
      {
        "text": "To give a role, open Add role... in their row and choose the role, for example manager or company_admin."
      },
      {
        "text": "To remove a role, click the × on that role's badge under Current Roles."
      },
      {
        "text": "In the confirmation box, click Remove role."
      }
    ],
    "notes": [
      "\"Role added\" or \"Role removed\" — their row changes straight away. If they are signed in, their own screens catch up when their app next loads their account, for example when they reload the page or sign in again.",
      "\"They already have the {role} role.\" or \"They no longer had the {role} role.\" — someone else made the same change first, so nothing more changed.",
      "If you remove your own company_admin role, the confirmation box warns \"You will lose access to this Admin page immediately.\" Unless you are also a platform admin, the server refuses any role change you try from then on, and the Admin page closes for you when your account next loads.",
      "The Permissions tab (Permissions Matrix) saves ticks for each role, but nothing in ProtectorCare reads them. Changing these has no effect today, even when the page confirms the change.",
      "In the Control Wizard, Users & Permissions only opens Settings. It has no role controls."
    ],
    "errors": [
      {
        "message": "This is the organisation's only company admin. Make someone else a company admin first.",
        "meaning": "You tried to remove the last company_admin in your organisation.",
        "fix": "Give company_admin to someone else first, then remove it."
      },
      {
        "message": "You don't have permission to change this person's roles. A company admin can change roles only for people in their own organisation.",
        "meaning": "The person no longer belongs to your organisation, or you are no longer a company admin.",
        "fix": "Reload the page and check their row. If you have lost the role, ask another company admin."
      },
      {
        "message": "This is an auditor login. Auditor logins stay read-only and can't hold any other role — this person needs a separate login for staff work.",
        "meaning": "The person signs in with an auditor login.",
        "fix": "Contact ProtectorCare support for a separate staff login for them."
      },
      {
        "message": "That login no longer exists.",
        "meaning": "The login was deleted after the page loaded.",
        "fix": "Reload the page."
      },
      {
        "message": "The role was not added — the server did not confirm the change. Refresh and check before trying again.",
        "meaning": "The server answered without confirming the change.",
        "fix": "Reload the page and check their row before you try again."
      },
      {
        "message": "The role was not removed — the server did not confirm the change. Refresh and check before trying again.",
        "meaning": "The server answered without confirming the change.",
        "fix": "Reload the page and check their row before you try again."
      },
      {
        "message": "Role changes are unavailable until the latest server update is applied. Try again later.",
        "meaning": "The server doesn't have the update that role changes need yet.",
        "fix": "Try again later. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/users-and-roles.md#make-someone-a-manager-or-company-admin-or-remove-a-role",
    "checks": [
      {
        "file": "src/pages/Admin.tsx",
        "text": "Users & Role Management"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "company_admin"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Admin"
      },
      {
        "file": "src/components/GlobalSearch.tsx",
        "text": "Modules"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Users & Roles"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Add role..."
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "manager"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Current Roles"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Remove role"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Role added"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Role removed"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "They already have the"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "role."
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "They no longer had the"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "You will lose access to this Admin page immediately."
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Permissions"
      },
      {
        "file": "src/components/PermissionsMatrix.tsx",
        "text": "Permissions Matrix"
      },
      {
        "file": "src/components/admin/GlobalControlWizard.tsx",
        "text": "Users & Permissions"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "This is the organisation's only company admin. Make someone else a company admin first."
      },
      {
        "file": "src/lib/user-roles.ts",
        "text": "You don't have permission to change this person's roles. A company admin can change roles only for people in their own organisation."
      },
      {
        "file": "src/lib/user-roles.ts",
        "text": "This is an auditor login. Auditor logins stay read-only and can't hold any other role — this person needs a separate login for staff work."
      },
      {
        "file": "src/lib/user-roles.ts",
        "text": "That login no longer exists."
      },
      {
        "file": "src/lib/user-roles.ts",
        "text": "The role was not added — the server did not confirm the change. Refresh and check before trying again."
      },
      {
        "file": "src/lib/user-roles.ts",
        "text": "The role was not removed — the server did not confirm the change. Refresh and check before trying again."
      },
      {
        "file": "src/lib/user-roles.ts",
        "text": "Role changes are unavailable until the latest server update is applied. Try again later."
      },
      {
        "file": "src/lib/modules.ts",
        "text": "id: \"admin\", name: \"Admin\""
      },
      {
        "file": "src/lib/search/module-search.ts",
        "text": "\"data-migration\", \"admin\", \"webhooks\""
      }
    ]
  },
  {
    "id": "own-audit-log",
    "version": 1,
    "title": "See what changed in your organisation",
    "summary": "See the audit trail recorded for your organisation, newest first, 15 entries per page.",
    "keywords": [
      "audit log",
      "audit trail",
      "history",
      "who changed",
      "activity",
      "changes",
      "log"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin?tab=audit",
    "lead": "The audit trail shows the action and when it happened, not who made the change.",
    "steps": [
      {
        "text": "In the search box at the top of the page, type admin and choose Admin under Modules."
      },
      {
        "text": "Open the Audit Log tab.",
        "route": "/admin?tab=audit"
      },
      {
        "text": "Read the Audit Trail: each row shows the Action, the Entity (the kind of record), the start of the Entity ID and the Time."
      },
      {
        "text": "To show one kind of record, choose it in the All entities list."
      },
      {
        "text": "Click Next for older entries, and Previous to go back."
      }
    ],
    "notes": [
      "The All entities list offers only the kinds of record on the page you are looking at. The kind you chose stays chosen when you click Next or Previous, so a page with none of that kind shows \"No audit entries found.\"",
      "A role change shows the action user_role_granted or user_role_revoked, with the entity user_roles.",
      "The trail doesn't show who made a change, which person a role change was for, or the values before and after."
    ],
    "errors": [
      {
        "message": "No audit entries found.",
        "meaning": "Nothing is recorded on this page, or nothing on it matches the kind of record you chose.",
        "fix": "Choose All entities, or click Previous to go back a page."
      },
      {
        "message": "This is a loading error, not an empty list.",
        "meaning": "The audit trail couldn't be loaded. It does not mean nothing was recorded.",
        "fix": "Reload the page. If it keeps happening, contact ProtectorCare support."
      }
    ],
    "doc": "docs/platform/staff-admin/setup/users-and-roles.md#see-what-changed-in-your-organisation",
    "checks": [
      {
        "file": "src/pages/Admin.tsx",
        "text": "Admin"
      },
      {
        "file": "src/components/GlobalSearch.tsx",
        "text": "Modules"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Audit Log"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Audit Trail"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Action"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Entity"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Entity ID"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Time"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "All entities"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Next"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Previous"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "No audit entries found."
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "This is a loading error, not an empty list."
      },
      {
        "file": "src/lib/modules.ts",
        "text": "id: \"admin\", name: \"Admin\""
      }
    ]
  }
];
