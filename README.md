# westminster-hoa-data-room

Public document mirror for the Westminster at Crabapple HOA portal.
Only put documents approved for **public distribution** in the source Drive
folder. Files and their Git history are public; this is not the resident
directory or an archive for confidential board records.

## Google Drive sync

The [workflow](.github/workflows/sync-drive.yml) runs daily at 08:00 UTC, when its
configuration changes on `main`, and from GitHub Actions with **Run workflow**.
The path-filtered push trigger bootstraps the first sync without looping on
document commits. It uses the existing read-only OAuth application, not a
service account.

Configure these repository Actions secrets:

- `GDRIVE_CLIENT_ID`
- `GDRIVE_CLIENT_SECRET`
- `GDRIVE_TOKEN`: the complete rclone OAuth token JSON, including its refresh token
- `GDRIVE_FOLDER_ID`
- `CF_WORKERS_DEPLOY_HOOK`: Cloudflare Workers Builds deploy-hook URL for the
  **portal** Worker; without it, document changes require a manual portal rebuild

The mirror lives exclusively in `shared-files/`. Do not edit that directory
manually: Drive deletions and changes replace it on the next sync. Git metadata,
this README, and workflows remain outside the mirror. TIFFs (including uppercase
extensions) and desktop metadata are excluded and removed from the mirror.
Native files are otherwise preserved.

Export preference is `xlsx,pptx,pdf`: rclone chooses the first supported format,
so Sheets become XLSX, Slides become PPTX, and Docs become PDF. Putting PDF
first would also export Sheets and Slides as PDF.

## Portal connection

The `westminster-hoa-portal` build clones this repository's `main` branch and
bundles `shared-files/` as public site assets. Both repositories must remain
public for that unauthenticated checkout. Run the first Drive sync before
building the portal. Files over 25 MiB cause the portal build to fail with the
offending path; move those assets to R2 instead of silently omitting them.

The five large plat-map TIFFs are managed separately in the Cloudflare R2 bucket
`westminster-hoa-data`, not uploaded here. They are served from
`https://data.westminsterhoa.com/`; their URLs are configured in the portal's
manifest builder.

To activate a new setup: push this workflow to `main`, verify the secrets,
run it manually, then configure the portal build and deploy hook as described
in the portal README. A manual sync retries the deploy hook even when no
documents changed. Hook HTTP failures fail the workflow instead of reporting
a successful publication.
