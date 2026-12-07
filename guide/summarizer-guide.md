# DiskScan Content Summarizer Guide

This guide explains how document summarization works in DiskScan and how to run it manually on your Windows PC. The web app never runs scripts, extracts files, or triggers n8n workflows on its own.

---

## Overview: How the Summarizer Works (2 Stages)

1. **Stage 1 — Extract & upload document text on your PC (PowerShell scripts)**
   - n8n cannot read files directly on your Windows drives.
   - You choose a folder and run the PowerShell scripts below. They call the local C# scanner (`DiskScan.Cli.exe extract`) in read-only mode to pull the first **1,500 words** (configurable from `50` to `20000`) of each supported document and upload that text to your Supabase database (`content_docs` table) with status `pending`.
2. **Stage 2 — Summarize `pending` documents in n8n**
   - The **Content Summarizer** n8n workflow (`n8n/content-summarizer.workflow.json`) picks up `pending` documents one at a time, sends each document's extracted text to Groq (`openai/gpt-oss-20b`), and stores a short summary + tags back in Supabase (status `done`).
   - Once summarized (or even while `pending`), the chatbot's `SearchContents` tool can search inside those documents.

### Supported files & folder rules
- **Supported extensions:** `.pdf`, `.docx`, `.xlsx`, `.pptx`, `.txt`, `.md`, `.csv`
- **Skipped automatically:** legacy Office/text formats (`.doc`, `.xls`, `.ppt`, `.rtf`, `.odt`), files larger than `50 MB` (`--max-mb`), empty/image-only files with no extractable text, and Office lock files (`~$...`).
- **Blocked folders:** whole drive roots (`C:\`), `\Windows`, `\Program Files`, `\Program Files (x86)`, `\ProgramData`, `\$Recycle.Bin`, `\System Volume Information`, `\AppData\`, UNC network paths, and overlapping parent/child folders.

> **Want to summarize only specific documents?**
> The extractor and webhook work at the **folder** level. Put the specific documents you want summarized into a dedicated folder (for example `D:\Documents\ToSummarize`) and pass that folder path as `<PATH_TO_YOUR_FOLDER>` below.

---

## Prerequisites (One-Time Setup)

1. **Save the downloaded scripts** into your DiskScan repository's `guide\scripts\` folder (`<PATH_TO_REPO>\guide\scripts\`), replacing existing files if asked:
   - `Add-ContentFolder.ps1`
   - `Index-Content.ps1`
   - `lib-supabase.ps1` *(required in the same `guide\scripts\` folder; `Add-ContentFolder.ps1` and `Index-Content.ps1` load it automatically)*
   - `Start-LocalN8n.ps1` *(used to run local n8n)*
2. **Build the scanner** (requires Windows 10/11, PowerShell, and the .NET 8 SDK) from the repository root:
   ```powershell
   cd <PATH_TO_REPO>
   .\guide\scripts\Publish-DiskScan.ps1
   ```
   This creates `artifacts\publish\DiskScan.Cli.exe`.
3. **Configure your Supabase upload credentials** (one-time; writes `guide\scripts\supabase.config.json` and `guide\scripts\supabase.key`):
   ```powershell
   .\guide\scripts\Set-SupabaseConfig.ps1 -Url https://<YOUR_PROJECT_REF>.supabase.co
   ```
   When prompted, paste your Supabase **secret** key (`sb_secret_...` or `service_role` key).
4. **Apply the Supabase SQL scripts** (in the Supabase SQL Editor, if not already done):
   - `guide/supabase/04-content.sql`
   - `guide/supabase/05-summarizer-password.sql`
   - `guide/supabase/11-summarizer-jobs.sql`
5. **Set up the n8n workflow** (one-time):
   - Install local n8n once if needed:
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Start-LocalN8n.ps1 -Install
     ```
   - Start n8n:
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Start-LocalN8n.ps1
     ```
   - Open `http://localhost:5678`, import `n8n/content-summarizer.workflow.json`, and connect your **Groq** credential plus your **Postgres (`Supabase content summarizer`)** credential on all four Postgres nodes (`StartAll`, `StartJob`, `NextDoc`, `SaveSummary`).

---

## Stage 1: Extract & Upload Your Chosen Folder

Open PowerShell in `<PATH_TO_REPO>`:

```powershell
cd <PATH_TO_REPO>
```

### 1. Register the folder you want to summarize
Replace `<PATH_TO_YOUR_FOLDER>` with your folder path (for example `D:\Work\Contracts`):

```powershell
.\guide\scripts\Add-ContentFolder.ps1 -Folder "<PATH_TO_YOUR_FOLDER>"
```

Optional variations:
```powershell
# Use a custom word limit (50 to 20000; default is 1500)
.\guide\scripts\Add-ContentFolder.ps1 -Folder "<PATH_TO_YOUR_FOLDER>" -Words <WORD_LIMIT>

# List folders currently configured for content search
.\guide\scripts\Add-ContentFolder.ps1 -List

# Remove a folder and delete its extracted documents from Supabase
.\guide\scripts\Add-ContentFolder.ps1 -Remove -Folder "<PATH_TO_YOUR_FOLDER>"
```

### 2. (Optional) Dry run to check what will be read
Counts readable/skipped/unreadable documents without uploading anything:

```powershell
.\guide\scripts\Index-Content.ps1 -Folder "<PATH_TO_YOUR_FOLDER>" -DryRun
```

### 3. Extract and upload the documents
Reads the first words of each supported file and uploads them to Supabase as `pending` (unchanged files keep their existing summaries; changed files are re-queued as `pending`):

```powershell
.\guide\scripts\Index-Content.ps1 -Folder "<PATH_TO_YOUR_FOLDER>"
```

- Omit `-Folder "<PATH_TO_YOUR_FOLDER>"` to process all folders listed in `guide\scripts\content.config.json`.
- If Windows PowerShell blocks `.ps1` execution, run:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Index-Content.ps1 -Folder "<PATH_TO_YOUR_FOLDER>"
  ```

---

## Stage 2: Trigger the n8n Summarizer Workflow

The **Content Summarizer** workflow has **three triggers**:
1. **`TriggerManually`** (Manual Trigger) — summarizes **all** `pending` documents in Supabase.
2. **`Summarize webhook`** (`POST /webhook/explorer-summarize`) — summarizes **only** the `pending` documents inside one specific folder.
3. **`ScheduleTrigger`** — ships **disabled** with an empty interval so nothing runs in the background unless you configure and enable it in n8n.

Because the workflow uses Groq's free tier, it pauses **25 seconds** between documents (and **65 seconds** after a rate limit), stopping after 3 rate-limit/empty failures in a row. Only one summarizer job can run at a time.

### Option A — Run all pending documents from n8n (simplest)
1. Ensure local n8n is running:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Start-LocalN8n.ps1
   ```
2. Open `http://localhost:5678` in your browser and open the **Content Summarizer** workflow.
3. Click **Execute workflow** on **`TriggerManually`**.
   This calls `summarize_job_start_all()` and summarizes every `pending` document one by one.

### Option B — Trigger the webhook for one specific folder
1. Ensure the **Content Summarizer** workflow is **published / active** in n8n (`http://localhost:5678`).
2. Replace `<PATH_TO_YOUR_FOLDER>` with the same folder path you extracted in Stage 1, and replace `<SUPABASE_ACCESS_TOKEN>` with your allow-listed Supabase user JWT access token:
   ```powershell
   $body = @{ folder = '<PATH_TO_YOUR_FOLDER>' } | ConvertTo-Json
   Invoke-RestMethod -Method Post -Uri 'http://localhost:5678/webhook/explorer-summarize' -Headers @{ Authorization = 'Bearer <SUPABASE_ACCESS_TOKEN>' } -ContentType 'application/json' -Body $body
   ```
3. The webhook returns `202` immediately (`{ "ok": true, "jobId": "...", "folder": "...", "total": ... }`) and continues processing the folder's `pending` documents in the background.
