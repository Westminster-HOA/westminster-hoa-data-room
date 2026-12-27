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
- `DATA_ROOM_DEPLOY_HOOK`: Cloudflare Workers Builds deploy-hook URL for the
  **Data Room** Worker. The sync fails before changing files if this is missing.
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`: credentials from an R2 token with
  **Object Read & Write** permission restricted to `westminster-hoa-data`

Also set the Actions repository variable `R2_ENDPOINT` to the S3 API endpoint
shown in your Cloudflare R2 overview (`https://<ACCOUNT_ID>.r2.cloudflarestorage.com`).
Do not put credentials in source files or commit them.

The mirror lives exclusively in `shared-files/`. Do not edit that directory
manually: Drive deletions and changes replace it on the next sync. Git metadata,
this README, and workflows remain outside the mirror. Desktop metadata is
excluded. TIFFs (`.tif` and `.tiff`, case-insensitive) up to **25 MiB
(26,214,400 bytes)** are synced to GitHub and published as ordinary Worker assets
in their original folders. Larger TIFFs are not downloaded or automatically
uploaded to R2; their manual upload remains separate.

The general mirror first removes old TIFF copies, then a size-filtered copy
restores eligible TIFFs. This also removes deleted, renamed, moved, or newly
oversized TIFFs from the next published archive. Eligible TIFFs are recopied on
each sync. Their original bytes are preserved; browsers without TIFF support
show the existing download fallback rather than an inline preview.

Other documents larger than 25 MiB are uploaded
to R2 before the commit, then removed from the GitHub working copy and replaced
by their entries in `r2-files.json`. This also keeps future large documents below
GitHub's per-file limit. Existing historical Git commits are not rewritten.

Export preference is `xlsx,pptx,pdf`: rclone chooses the first supported format,
so Sheets become XLSX, Slides become PPTX, and Docs become PDF. Putting PDF
first would also export Sheets and Slides as PDF.

The sync also records original Drive file and folder modification times in
`drive-metadata.json`, using the same export formats as the mirror. This metadata
is committed separately so a Git checkout or Worker rebuild cannot reset the
dates. The public manifest exposes these as `modifiedAt` (UTC ISO timestamps).
Paths no longer in Drive are removed on the next sync. Missing dates and the
manually maintained R2 TIFFs have `null` dates, never fabricated checkout times.
Malformed dates fail the sync instead of publishing misleading metadata.
Duplicate Drive paths produce a warning, preserving rclone's existing duplicate
handling; if their dates differ, the date is unknown rather than guessed.
Only paths and timestamps are retained from the listing.

## Independent Data Room Worker

This repository deploys `westminster-hoa-data-room` independently of the portal:

```sh
npm ci
npm test
npm run check
```

The build produces `dist/files/`, `dist/files_manifest.json`, and
`dist/repo_index.json` from the public mirror plus `r2-files.json`. File URLs use
`https://data.westminsterhoa.com/files/<encoded-relative-path>`. Text indexing
is limited to supported text formats and 6,000 characters per file; PDF/Office
text is not extracted. Missing input, symlinks, invalid R2 metadata, duplicate
paths, and unprocessed files over 25 MiB fail the build.

Static assets serve ordinary files and indexes. The Worker streams missing
assets from the existing `westminster-hoa-data` R2 binding, preserving byte
ranges, conditional reads, HEAD requests, and existing root plat-map paths.
The `/download/` prefix adds attachment headers without changing inline preview
URLs. Browser reads use public CORS; no credentials are required or permitted
for these public documents. Only GET, HEAD, and OPTIONS are supported.

The portal fetches the manifest at runtime and reads the search index through
its `DATA_ROOM` service binding. Neither repository's build clones or deploys the
other. The portal retains redirects for old `/files/*` and index URLs.

### Deployment and cutover

1. Connect this repository's `main` branch to a separate Cloudflare Worker named
   `westminster-hoa-data-room`. Use `npm test` as the build command and
   `npm run deploy` as the deploy command. Workers Builds installs dependencies
   from the lockfile; Wrangler runs the archive build before publishing.
2. Keep the existing R2 custom domain `data.westminsterhoa.com` and its DNS/TLS
   configuration. The checked-in Worker **route** `data.westminsterhoa.com/*`
   runs in front of it; do not replace it with a competing Worker custom domain.
   Bind `ARCHIVE` to the existing bucket, without creating or deleting objects.
3. Under the Data Room Worker's **Settings > Builds > Deploy Hooks**, create a
   hook for `main`. Save it as this repository's `DATA_ROOM_DEPLOY_HOOK` Actions
   secret before publishing the updated sync workflow. Never reuse the portal
   deploy-hook URL.
4. Verify the public manifest, ordinary file, oversized R2 file, CORS, and
   download endpoint before deploying the portal's runtime-consumer changes.
5. Run the Drive workflow manually and verify that only the Data Room Worker
   rebuilds. A manual sync retries the hook even when documents have not changed.
   Hook failures fail the workflow instead of reporting successful publication.

Removing the new Worker route restores direct R2-domain delivery if a route
rollback is needed. Do not remove the bucket custom domain or existing objects.
Keep the prior portal deployment available until archive verification completes.

### Automatic oversized-file uploads

[sync-r2.mjs](scripts/sync-r2.mjs) uploads mirrored files larger than exactly 25 MiB to
`westminster-hoa-data/files/<original-relative-path>`. The metadata records their
path, byte size, and SHA-256 digest; no document content or credentials go into
that metadata. Uploads must all succeed before metadata and document deletions
are committed. Missing credentials or an upload failure fails the workflow.
Oversized TIFFs are excluded before this step and remain manually managed.

Uploads use checksums and revalidation headers so changes replace the published
object without leaving a long-lived cached copy. Files removed from Drive
disappear from the next manifest. Old R2 objects are not automatically deleted,
so a sync cannot remove the manually maintained TIFFs or other bucket assets.
Review obsolete objects and storage usage periodically to stay within the free
tier.

```sh
npm test
```

The five large plat-map TIFFs are managed separately in the Cloudflare R2 bucket
`westminster-hoa-data`, not uploaded here. They are served from
`https://data.westminsterhoa.com/`; their URLs are configured in this repository's
manifest builder.
The legacy five TIFF links are preserved, not created by this deployment.
Missing manual objects remain 404 until uploaded. Only documents approved for
public distribution belong in either store.
