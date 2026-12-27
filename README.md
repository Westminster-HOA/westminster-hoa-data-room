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
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`: credentials from an R2 token with
  **Object Read & Write** permission restricted to `westminster-hoa-data`

Also set the Actions repository variable `R2_ENDPOINT` to the S3 API endpoint
shown in your Cloudflare R2 overview (`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`).
Do not put credentials in source files or commit them.

The mirror lives exclusively in `shared-files/`. Do not edit that directory
manually: Drive deletions and changes replace it on the next sync. Git metadata,
this README, and workflows remain outside the mirror. TIFFs (including uppercase
extensions) and desktop metadata are excluded and removed from the mirror.
Native file contents are preserved. Documents larger than 25 MiB are uploaded
to R2 before the commit, then removed from the GitHub working copy and replaced
by their entries in `r2-files.json`. This also keeps future large documents below
GitHub's per-file limit. Existing historical Git commits are not rewritten.

Export preference is `xlsx,pptx,pdf`: rclone chooses the first supported format,
so Sheets become XLSX, Slides become PPTX, and Docs become PDF. Putting PDF
first would also export Sheets and Slides as PDF.

## Portal connection

The `westminster-hoa-portal` build clones this repository's `main` branch and
bundles `shared-files/` as public site assets, merging `r2-files.json` for larger
documents. Both repositories must remain
public for that unauthenticated checkout. Run the first Drive sync before
building the portal. An oversized file that has not passed through the R2 upload
step still fails the portal build rather than being silently omitted.

### Automatic oversized-file uploads

[sync-r2.mjs](scripts/sync-r2.mjs) uploads files larger than exactly 25 MiB to
`westminster-hoa-data/files/<original-relative-path>`. The metadata records their
path, byte size, and SHA-256 digest; no document content or credentials go into
that metadata. Uploads must all succeed before metadata and document deletions
are committed. Missing credentials or an upload failure fails the workflow.

Uploads use checksums and revalidation headers so changes replace the published
object without leaving a long-lived cached copy. Files removed from Drive
disappear from the next manifest. Old R2 objects are not automatically deleted,
so a sync cannot remove the manually maintained TIFFs or other bucket assets.
Review obsolete objects and storage usage periodically to stay within the free
tier.

```sh
node --test tests/sync-r2.test.mjs
```

The five large plat-map TIFFs are managed separately in the Cloudflare R2 bucket
`westminster-hoa-data`, not uploaded here. They are served from
`https://data.westminsterhoa.com/`; their URLs are configured in the portal's
manifest builder.

To activate a new setup: push this workflow to `main`, verify the secrets,
run it manually, then configure the portal build and deploy hook as described
in the portal README. A manual sync retries the deploy hook even when no
documents changed. Hook HTTP failures fail the workflow instead of reporting
a successful publication.
