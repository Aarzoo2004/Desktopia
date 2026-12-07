# Demo data (for the hosted showcase)

A fictional PC (owner "Sam Rivera", machine `DEMO-PC`) so the app can be shown publicly **without any real data**.

| | Real data | Demo data |
|---|---|---|
| Where it lives | Supabase project (your index), written by the scanner scripts | `demo/demo-index.json` in this repo (about 1.9 MB, static file) |
| How the app reads it | `api_*` functions with your sign-in | the frontend's demo mode reads the JSON (built into the website, no login, no Supabase, no n8n) |
| Contains | your files | generated names only; checked by `validate-demo-data.mjs` for any real name |
| Marked as | normal | `meta.demo = true`, drive labels end in "(demo)", `meta.notice` text for a "Demo data" badge |

Contents: 6,117 listed files, 144 folder rows, drives `C:` (170 GB indexed, 516,900 files skipped as noise) and `D:` (162 GB, 41,000 skipped); a few huge files (a VM disk, backups, camera videos), realistic folders (Users, Documents, Downloads, Projects, Photos by year and month), some documents with fake summaries and tags (contracts, study notes, reports) and one harmless "prompt injection" text file.

## Files
- `generate-demo-data.mjs`: seeded generator (same seed, same result). `node demo/generate-demo-data.mjs`
- `validate-demo-data.mjs`: no orphan or duplicate folders, children never bigger than parents, root totals match, nothing real. `node demo/validate-demo-data.mjs`
- `demo-index.json`: the output.

## JSON shape (columns match the real api functions)
- `drives[]`: `drive, root_path, label, file_system, capacity_bytes, free_bytes, indexed_at, scan_status, files_listed, folders_listed, indexed_bytes, excluded_files, excluded_bytes` (same as `api_list_drives` / `api_drive_coverage`).
- `folders[]`: `drive, path, name, parent_path, bytes, files` (a folder row exists only if the folder holds at least 1 MiB). `child_folder_count` and `direct_file_count` are not stored (the real api functions compute them too): count them from `folders` and `files` by `parent_path`.
- `files[]`: `drive, path, name, ext, size_bytes, modified, created, accessed, content_status, content_summary, content_tags`.

## Not done here (frontend work)
The switch (for example `VITE_DEMO=true`) that makes the frontend read this file instead of Supabase, a "Demo data" badge, and canned chat answers in place of the n8n chatbot. Paths use Windows backslashes like the real data.
