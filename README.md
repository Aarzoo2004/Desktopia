# DiskScan (Desktopia)

DiskScan turns your Windows drives into **Desktopia** — an interactive 3D planet and isometric village explorer — paired with **Mario**, a read-only AI **Storage Assistant** that answers questions about your files and document contents.

> **Image note:** This repository does not track local screenshots in git. Each screenshot slot below shows the matching filename from your local `images/` folder — drag and drop those files into GitHub's README editor (or replace each placeholder with your hosted image URL) when publishing.

---

## 1. About the Project

### Purpose
Managing large Windows drives (`C:`, `D:`, etc.) using standard folder lists makes it hard to see what is taking up space, which files haven't been touched in years, or which document contains a specific topic.

### Key Idea
DiskScan separates **scanning**, **storage/AI**, and **exploration** into three simple steps:
1. **Scan locally on Windows:** A fast C# scanner (`DiskScan.Cli.exe`) and PowerShell scripts read **only file metadata** (names, paths, sizes, and dates — never file contents unless you explicitly opt a folder into document search) and upload the snapshot to Supabase.
2. **Store & process safely:** **Supabase (PostgreSQL)** stores the file index and extracted document snippets behind read-only views and allow-listed functions. Local **n8n** workflows power the AI chatbot and document summarizer.
3. **Explore visually:** The React web app turns your drives into **Desktopia** (drives as continents on a 3D globe, folders as isometric villages of houses) and provides **Mario** in the **Storage Assistant** panel to answer natural-language questions without ever modifying or deleting your files.

> *Desktopia 3D globe view showing `OS (C:)` and `New Volume (D:)` continents, the `INDEX` status board, and the Desktopia description card.*
<img width="1917" height="871" alt="frontend " src="https://github.com/user-attachments/assets/2c07062a-ee6a-4352-93a3-c7040748ec1c" />

### Tech Stack

| Layer | Technologies Used |
|---|---|
| **PC Scanner** | C# on **.NET 8** (`DiskScan.Core`, `DiskScan.Cli`), Windows NTFS MFT & folder walk, **PdfPig** (`0.1.16`) for PDF text extraction |
| **Automation & Scripts** | **Windows PowerShell** (`guide/scripts/*.ps1`), optional local **Node.js** HTTP helper (`helper/explorer-helper.mjs`) |
| **Database & Auth** | **Supabase** — **PostgreSQL** (`pg_trgm` fuzzy search, `tsvector` full-text search, Row Level Security, `rpc/api_*` PostgREST functions) & **Supabase Auth** |
| **Backend AI & Workflows** | Self-hosted **n8n** (localhost `127.0.0.1:5678`), LangChain Agent & LLM Chain nodes, **Groq** (`openai/gpt-oss-20b`) |
| **Frontend** | **React 19**, **TypeScript**, **Vite 8**, **Tailwind CSS 4**, **`react-globe.gl`**, **Three.js**, **`motion`**, **`polygon-clipping`**, **`@supabase/supabase-js`**, `@fontsource/*` |
| **Testing** | **Vitest** (frontend), **xUnit** (`tests/DiskScan.Tests`), **Node test runner** (`node --test`), PowerShell + PostgreSQL schema/script tests |

---

## 2. Directory Structure

```text
DiskScan/
├── frontend/          # React + TypeScript web app (Desktopia 3D globe, villages & Mario chat)
├── guide/             # Setup & run guides, PowerShell scripts (scripts/), and SQL files (supabase/)
├── n8n/               # Production n8n workflows + workflow generator/dev files (n8n/dev/)
├── src/               # C# .NET 8 scanner (DiskScan.Core & DiskScan.Cli)
├── demo/              # Offline Demo Mode dataset (demo-index.json)
├── helper/            # Optional local Node server (127.0.0.1:5680) for Settings helper runs
├── samples/           # Redacted sample scan/webhook payloads used by automated tests
├── tests/             # Unit & integration tests (.NET, frontend, n8n, helper, scripts, SQL)
├── artifacts/         # (Local only, git-ignored) Compiled DiskScan.Cli.exe build output
├── reports/           # (Local only, git-ignored) Scan reports & .ndjson catalogs from your PC
└── dev/               # (Local only, git-ignored) Archived planning notes, audits & unused templates
```

- **`frontend/`**: Contains the React 19, Three.js, and Tailwind CSS web interface that turns your drives into Desktopia and hosts the Storage Assistant (Mario). It also holds `.env.example` for configuring local live mode.
- **`guide/`**: Holds [`indexing-guide.md`](guide/indexing-guide.md), [`summarizer-guide.md`](guide/summarizer-guide.md), all PowerShell scripts (`guide/scripts/`), and all Supabase SQL files (`guide/supabase/`). Both the Settings download dialogs and the README setup steps point here.
- **`n8n/`**: Stores the two runtime workflow JSON files (`explorer-chatbot.workflow.json` and `content-summarizer.workflow.json`) ready to import into local n8n. Its `n8n/dev/` subfolder keeps the Node generator scripts and modular node code tested by `tests/n8n/`.
- **`src/`**: Holds the .NET 8 C# source code (`DiskScan.Core` and `DiskScan.Cli`) that reads NTFS Master File Table or folder metadata and extracts opening text from supported documents. Building this project produces the local scanner executable.
- **`demo/`**: Provides the built-in fictional PC snapshot (`demo-index.json`) used when **Demo mode** is enabled. This lets anyone explore Desktopia and Mario offline without setting up Supabase or n8n.
- **`helper/`**: Contains an optional localhost-only Node HTTP wrapper (`explorer-helper.mjs` and `lib.mjs`) that can trigger indexing or extraction jobs from `guide/scripts/`. It is not required when running the PowerShell scripts manually.
- **`samples/`**: Stores anonymized `EXAMPLE-PC` report and webhook JSON payloads. Automated tests use these fixtures to validate report parsing without exposing any real computer paths.
- **`tests/`**: Groups automated test suites for the C# scanner (`DiskScan.Tests`), n8n workflows (`n8n/`), Supabase schema (`supabase/`), helper service (`helper/`), and PowerShell scripts (`scripts/`).
- **`artifacts/`**, **`reports/`**, **`dev/`** *(git-ignored, never pushed to GitHub)*: `artifacts/` stores the compiled scanner built locally, `reports/` holds your PC's real scan output, and `dev/` archives old planning logs, audits, and template workflows kept out of the public repository.

---

## 3. Local Setup Guide

Everything you need to configure your database, build the scanner, and run scripts lives inside the [`guide/`](guide) folder (`guide/indexing-guide.md`, `guide/summarizer-guide.md`, `guide/scripts/`, and `guide/supabase/`).

> *(Just want to preview the UI with built-in sample data? Skip to **Step 3** and set `VITE_DATA_SOURCE=mock` — no Supabase, scanner, or n8n setup is required.)*

### Placeholders You Need to Fill In
Before running the steps below, gather these values and replace every `<PLACEHOLDER>` with your own details:

| Placeholder | What to put there | Where to find / choose it |
|---|---|---|
| `<PATH_TO_REPO>` | Local folder where you cloned DiskScan | e.g. `D:\Projects\DiskScan` |
| `<YOUR_PROJECT_REF>` | Your Supabase project ID | Supabase Dashboard → **Project Settings → General** (`Project ID`) or **Data API** (`https://<YOUR_PROJECT_REF>.supabase.co`) |
| `<YOUR_PUBLISHABLE_OR_ANON_KEY>` | Public client key for `frontend/.env.local` | Supabase Dashboard → **Project Settings → API Keys** (`Publishable key` or legacy `anon` key) |
| `<YOUR_SECRET_KEY>` | Admin upload key (hidden prompt in `Set-SupabaseConfig.ps1`) | Supabase Dashboard → **Project Settings → API Keys** (`Secret key` `sb_secret_...` or legacy `service_role` key — never put in frontend or n8n) |
| `<YOUR_READER_DB_PASSWORD>` | New strong password for the chatbot DB role | Choose your own; paste into `02-reader-password.sql` (`REPLACE-WITH-A-NEW-STRONG-PASSWORD`) and n8n's `Supabase explorer_reader` credential |
| `<YOUR_SUMMARIZER_DB_PASSWORD>` | New strong password for the summarizer DB role | Choose your own; paste into `05-summarizer-password.sql` (`REPLACE-WITH-A-NEW-STRONG-PASSWORD`) and n8n's `Supabase content summarizer` credential |
| `<YOUR_POSTGRES_POOLER_HOST>` | Supabase Postgres Session pooler hostname | Supabase Dashboard → **Connect** (e.g. `aws-0-<region>.pooler.supabase.com`, port `5432`) |
| `<YOUR_EMAIL>` | Email for your single owner account | The email you add under **Authentication → Users** and insert into `explorer_allowed_users` |
| `<YOUR_GROQ_API_KEY>` | API key for the AI chatbot and summarizer | Create a free key in the Groq Console (`console.groq.com`) |
| `<DRIVE_LETTERS>` | Windows drives to scan and index | e.g. `C:,D:` or `C:` |
| `<PATH_TO_YOUR_FOLDER>` | Folder containing documents to summarize | e.g. `D:\Documents\ToSummarize` |
| `<WORD_LIMIT>` | *(Optional)* Max words read per document (`50`–`20000`) | Default is `1500` if omitted |
| `<SUPABASE_ACCESS_TOKEN>` | *(Optional)* Signed-in user JWT bearer token | Browser DevTools / Supabase Auth session (only needed if triggering the summarizer webhook directly) |
| `<user>` | *(Optional)* Windows username in chatbot hints | Inside `ExplorerAgent`'s system message/tool descriptions in n8n if you want `"my documents"` / `"downloads"` pre-filled with your username |

### Prerequisites
- **Windows 10 or Windows 11** (NTFS drives) with **PowerShell**
- **.NET 8 SDK** *(to build the scanner)*
- **Node.js 18+** *(developed on Node 22; needed for the frontend and local n8n)*
- A free **Supabase** project
- A free **Groq** API key *(from Groq Console, for the AI chatbot and summarizer)*

---

### Step 1: Set Up Supabase (Database & Auth)
All SQL setup files are inside [`guide/supabase/`](guide/supabase).

1. **Create a Supabase project** and copy `<YOUR_PROJECT_REF>`, `<YOUR_PUBLISHABLE_OR_ANON_KEY>`, and `<YOUR_SECRET_KEY>`.
2. **Disable public sign-ups:** go to **Authentication → Sign In / Providers** and turn **OFF** *Allow new users to sign up*.
3. **Run the SQL files in order** inside **Supabase → SQL Editor → New query** (all scripts are safe to re-run):

   | Order | File | Notes |
   |---|---|---|
   | 1 | `guide/supabase/01-schema.sql` | Creates `index_runs`, `files`, `folders`, read-only views, and role `explorer_reader`. |
   | 2 | `guide/supabase/02-reader-password.sql` | Replace `'REPLACE-WITH-A-NEW-STRONG-PASSWORD'` with `<YOUR_READER_DB_PASSWORD>` **only inside the SQL Editor** before running (do not save the password into git). |
   | 3 | `guide/supabase/03-tools.sql` | Creates chatbot search tools (`find_files`, `space_usage`, `unused_files`). |
   | 4 | `guide/supabase/04-content.sql` | Creates `content_docs`, search functions, and role `content_summarizer`. |
   | 5 | `guide/supabase/05-summarizer-password.sql` | Replace `'REPLACE-WITH-A-NEW-STRONG-PASSWORD'` with `<YOUR_SUMMARIZER_DB_PASSWORD>` **only inside the SQL Editor** before running. |
   | 6 | `guide/supabase/06-browse.sql` | Creates `explorer_allowed_users` and all `api_*` functions used by the frontend. |
   | 7 | `guide/supabase/06b-browse-index.sql` | Adds browse performance index on `files`. |
   | 8 | `guide/supabase/06c-folders-index.sql` | Adds folder listing index on `folders`. |
   | 9 | `guide/supabase/07-drive-capacity.sql` | Adds drive label, file system, capacity, and free-space columns to `index_runs`. *(Skip `07b-drive-capacity-values.sql` — it contains sample test values.)* |
   | 10 | `guide/supabase/08-drive-coverage.sql` | Adds `api_drive_coverage()` (also used by n8n to verify user tokens). |
   | 11 | `guide/supabase/09-fast-drives.sql` | Optimized drive queries. |
   | 12 | `guide/supabase/10-globe-start.sql` | Single startup RPC (`api_globe_start`) for Desktopia. |
   | 13 | `guide/supabase/11-summarizer-jobs.sql` | Creates `summarize_jobs` and progress/cancel functions for the summarizer. |

   *(Leave `09-fast-drives-rollback.sql` and `11-summarizer-jobs-rollback.sql` untouched — they are only for rolling back if ever needed.)*

4. **Create and allow-list your owner user:**
   - Go to **Authentication → Users → Add user**, create your login with `<YOUR_EMAIL>` and auto-confirm enabled.
   - Run this in the **SQL Editor** (replacing `<YOUR_EMAIL>`):
     ```sql
     insert into public.explorer_allowed_users (user_id, note)
     select id, 'owner' from auth.users where email = '<YOUR_EMAIL>'
     on conflict do nothing;
     ```

---

### Step 2: Build the Scanner & Index Your Drives
Full instructions are in [`guide/indexing-guide.md`](guide/indexing-guide.md). Open PowerShell in `<PATH_TO_REPO>`:

```powershell
cd <PATH_TO_REPO>
```

1. **Build `DiskScan.Cli.exe`** (creates `artifacts\publish\`):
   ```powershell
   .\guide\scripts\Publish-DiskScan.ps1
   ```
2. **Save your Supabase URL and Secret key locally** (creates git-ignored `guide\scripts\supabase.config.json` and `guide\scripts\supabase.key`):
   ```powershell
   .\guide\scripts\Set-SupabaseConfig.ps1 -Url https://<YOUR_PROJECT_REF>.supabase.co
   ```
   When prompted, paste `<YOUR_SECRET_KEY>` (hidden input).
3. **Scan & upload your drives** (right-click PowerShell → **Run as administrator** for the fast NTFS MFT scan; normal PowerShell uses a slower folder walk):
   ```powershell
   .\guide\scripts\Index-Explorer.ps1 -Drives <DRIVE_LETTERS>
   # Example: .\guide\scripts\Index-Explorer.ps1 -Drives C:,D:
   ```
   Wait for `Done: the Explorer index is up to date.`.

---

### Step 3: Set Up & Run the Frontend
From `<PATH_TO_REPO>`:

```powershell
cd frontend
copy .env.example .env.local
```

Edit `frontend/.env.local` with your **public** Supabase settings (never put `<YOUR_SECRET_KEY>` here):
```env
VITE_DATA_SOURCE=live
VITE_SUPABASE_URL=https://<YOUR_PROJECT_REF>.supabase.co
VITE_SUPABASE_ANON_KEY=<YOUR_PUBLISHABLE_OR_ANON_KEY>
VITE_CHAT_URL=http://localhost:5678/webhook/explorer-chat
```

Install dependencies and start the app:
```powershell
npm install
npm run dev
```
Open **`http://localhost:5173`** and sign in with `<YOUR_EMAIL>`.

---

### Step 4: Set Up Local n8n & Workflows
1. **Install n8n once** (stores data outside the repo in `%LOCALAPPDATA%\DiskScan\n8n-local`, or `D:\n8n-local` if present; override with `-Home_ "<YOUR_N8N_HOME>"`) and start it:
   ```powershell
   cd <PATH_TO_REPO>
   powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Start-LocalN8n.ps1 -Install
   powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Start-LocalN8n.ps1
   ```
   *(Optional: update `GENERIC_TIMEZONE` in `guide\scripts\Start-LocalN8n.ps1` if you are outside `Asia/Kolkata`.)*
2. Open **`http://localhost:5678`** and create your local n8n owner account.
3. **Add n8n Credentials:**
   - **Groq API** — paste `<YOUR_GROQ_API_KEY>`.
   - **Postgres (`Supabase explorer_reader`)** — Host: `<YOUR_POSTGRES_POOLER_HOST>`, Port: `5432`, Database: `postgres`, User: `explorer_reader.<YOUR_PROJECT_REF>`, Password: `<YOUR_READER_DB_PASSWORD>`, SSL: enabled.
   - **Postgres (`Supabase content summarizer`)** *(if using the summarizer)* — Host: `<YOUR_POSTGRES_POOLER_HOST>`, Port: `5432`, Database: `postgres`, User: `content_summarizer.<YOUR_PROJECT_REF>`, Password: `<YOUR_SUMMARIZER_DB_PASSWORD>`, SSL: enabled.
4. **Import & Publish the workflows:**
   - Import `n8n/explorer-chatbot.workflow.json`, attach your **Groq API** credential and **Postgres (`Supabase explorer_reader`)** credential to the nodes *(optionally replace `<user>` with your Windows username in `ExplorerAgent`)*, and click **Publish**.
   - Import `n8n/content-summarizer.workflow.json`, attach your **Groq API** credential and **Postgres (`Supabase content summarizer`)** credential to `StartAll`, `StartJob`, `NextDoc`, and `SaveSummary`, and click **Publish**.

---

### Step 5: Summarize Documents (Optional)
Full instructions are in [`guide/summarizer-guide.md`](guide/summarizer-guide.md):

```powershell
# 1. Register a folder for content search (optional: add -Words <WORD_LIMIT>)
.\guide\scripts\Add-ContentFolder.ps1 -Folder "<PATH_TO_YOUR_FOLDER>"

# 2. Extract first words and upload to Supabase as "pending"
.\guide\scripts\Index-Content.ps1 -Folder "<PATH_TO_YOUR_FOLDER>"
```
Then open **Content Summarizer** at `http://localhost:5678` and click **Execute workflow** on `TriggerManually` (or POST to `http://localhost:5678/webhook/explorer-summarize` using `<SUPABASE_ACCESS_TOKEN>` as documented in [`guide/summarizer-guide.md`](guide/summarizer-guide.md)).

> **Local-only files ignored by Git:** Files created during local setup (`artifacts/`, `reports/`, `frontend/.env.local`, `frontend/node_modules/`, `frontend/dist/`, `guide/scripts/supabase.key`, `guide/scripts/supabase.config.json`, `guide/scripts/content.config.json`, `n8n-local/`, `.n8n/`, `dev/`, `images/`) are listed in [`.gitignore`](.gitignore) so they are never pushed to GitHub.

---

## 4. Backend Workflows

All runtime automation runs on a self-hosted local **n8n** instance (`http://localhost:5678`) using two production workflows in `n8n/`. *(Development/generator scripts and unit-test fixtures live in `n8n/dev/`.)*

---

### Workflow 1: `Explorer chatbot`
**File:** `n8n/explorer-chatbot.workflow.json`

**What it does:** Powers the **Storage Assistant (Mario)** chat panel. It receives questions from the frontend via webhook, verifies the signed-in user against Supabase, enforces rate limits, lets an AI agent query up to 6 read-only Supabase database tools, and replies in Markdown.

> *Overview of the `Explorer chatbot` workflow in n8n.*
<img width="1642" height="831" alt="explorer_chatbot" src="https://github.com/user-attachments/assets/a24c498c-bc3d-4a43-9c13-893595e58e7f" />


#### Nodes in `Explorer chatbot`
| Node | Type | Role |
|---|---|---|
| **Chat webhook** | Webhook | Listens for `POST /webhook/explorer-chat` requests sent by the frontend chat panel. |
| **Check request** | Code | Checks the allowed browser origin, Bearer JWT token format/expiry, `sessionId`, and message length (`1..2000` chars). |
| **Request ok?** | If | Sends valid requests to `Verify user` and invalid requests directly to `Respond`. |
| **Verify user** | HTTP Request | Calls Supabase `rpc/api_drive_coverage` with the user's Bearer token to verify the session and allow-list membership. |
| **Gate** | Code | Maps Supabase auth errors (`401`, `403`, `503`), enforces per-user rate limits (`12/min`, `200/day`), and builds a per-user `memoryKey`. |
| **Allowed?** | If | Sends authorized requests to `ExplorerAgent` and rejected/rate-limited requests to `Respond`. |
| **ExplorerAgent** | AI Agent | Orchestrates reasoning ("Explorer AI"), calls up to 3 read-only database tools per question, and produces a grounded Markdown answer. |
| **Groq Chat Model** | LLM (`openai/gpt-oss-20b`) | Main language model connected to `ExplorerAgent`. |
| **Google Gemini Chat Model** | LLM (Gemini) | Secondary model node kept in the workflow as an optional fallback/replacement (unconnected by default). |
| **Chat memory** | Buffer Window Memory | Stores the last 4 message turns per `userId:sessionId` so follow-up questions keep context. |
| **FindFiles** | Postgres Tool (`find_files`) | Searches indexed files by name (typo-tolerant), file kind/extension, folder, or dates (`modified`, `created`, `accessed`). |
| **SpaceUsage** | Postgres Tool (`space_usage`) | Finds the biggest files, biggest folders, or disk usage grouped by file type. |
| **UnusedFiles** | Postgres Tool (`unused_files`) | Lists old or untouched files sorted largest first, with size totals and risk notes. |
| **IndexInfo** | Postgres Tool (`index_info`) | Reports when each drive was indexed, file/folder counts, and how many noise files were skipped. |
| **SearchContents** | Postgres Tool (`search_contents`) | Searches inside opted-in documents (`pending` and `done`) using full-text search, summaries, tags, and highlighted snippets. |
| **ContentInfo** | Postgres Tool (`content_info`) | Lists which folders are enabled for content search and how many documents are summarized vs still pending. |
| **Build answer** | Code | Wraps valid AI replies as HTTP `200 { ok: true, output, sessionId }`, or returns `503` if the model produced an empty answer. |
| **Build failure** | Code | Catches agent/model/tool errors and returns HTTP `503` (`busy` with `retryAfterSeconds` on `429` rate limits, or `unavailable`). |
| **Respond** | Respond to Webhook | Sends the final JSON status and body back to the frontend. |

---

### Workflow 2: `Content Summarizer`
**File:** `n8n/content-summarizer.workflow.json`

**What it does:** Summarizes extracted documents stored as `pending` in `content_docs`. It processes documents one by one using Groq, writes a short 2–3 sentence summary and tags back to Supabase, tracks job progress in `summarize_jobs`, and pauses between requests to respect free-tier rate limits.

> *Overview of the `Content Summarizer` workflow in n8n.*
<img width="1646" height="822" alt="content_summarizer" src="https://github.com/user-attachments/assets/5206a8ce-3cb8-4bca-b151-35913c7ffce0" />


#### Nodes in `Content Summarizer`
| Node | Type | Role |
|---|---|---|
| **Summarize webhook** | Webhook | Listens for `POST /webhook/explorer-summarize` to trigger summarization for a specific folder. |
| **Check request** | Code | Validates origin, Bearer JWT format/expiry, and the target `folder` path in the JSON body. |
| **Request ok?** | If | Routes valid requests to `Verify user` and bad requests to `Respond`. |
| **Verify user** | HTTP Request | Calls Supabase `rpc/api_drive_coverage` with the caller's Bearer token to verify allow-list access. |
| **Gate** | Code | Checks Supabase's status (`200`, `401`, `403`, `503`) and passes verified `{ sub, folder }` forward. |
| **Allowed?** | If | Sends authorized webhook triggers to `StartJob` and rejected ones to `Respond`. |
| **StartJob** | Postgres (`summarize_job_start`) | Starts a single active job scoped to the requested folder in `summarize_jobs`. |
| **TriggerManually** | Manual Trigger | Lets you manually start summarizing all `pending` documents from inside n8n. |
| **ScheduleTrigger** | Schedule Trigger | Optional timer trigger (ships disabled so nothing runs automatically in the background). |
| **StartAll** | Postgres (`summarize_job_start_all`) | Starts a job across **all** `pending` documents in `content_docs` (no folder filter). |
| **Start result** | Code | Parses the job-start outcome (`started`, `jobId`, or `400/403/409/503` conflict/error responses). |
| **Via webhook?** | If | Sends webhook-started runs to `Respond` immediately before looping, and manual/scheduled runs straight to `NextDoc`. |
| **Respond** | Respond to Webhook | Replies right away with `202` (job started) or an error while the workflow keeps processing documents in the background. |
| **NextDoc** | Postgres (`summarize_job_next`) | Picks the next `pending` document (oldest `id` first), updates `current_file`, or finishes the job (`done` / `cancelled`) when none remain. |
| **Basic LLM Chain** | LLM Chain | Prompts the model with the file's name, extension, and extracted words to output strict JSON (`{ "summary": "...", "tags": [...] }`). |
| **Groq** | LLM (`openai/gpt-oss-20b`) | Language model connected to `Basic LLM Chain` that writes the summary and tags. |
| **Evaluate** | Code | Parses the model JSON or classifies errors: counts up to 3 temporary/rate-limit failures (`fails`) before setting `stop: true`. |
| **IsTemporary** | If | Routes temporary error #1 and #2 straight to `Pause` (keeping the document `pending`); sends summaries, bad-doc errors, and 3rd-time aborts to `SaveSummary`. |
| **SaveSummary** | Postgres (`summarize_job_*`) | Calls `summarize_job_save`, `summarize_job_fail`, `summarize_job_beat`, or `summarize_job_abort` depending on `Evaluate`'s decision. |
| **Pause** | Wait | Waits `25s` after a normal document, `65s` after a rate-limit error, or `1s` on abort, then loops back to `NextDoc`. |

---

## 5. Supabase

Supabase (PostgreSQL + Auth) is defined by the SQL files in [`guide/supabase/`](guide/supabase). Row Level Security (RLS) is enabled on every table with no public policies — the frontend reads only through allow-listed `api_*` RPC functions, and n8n connects through least-privilege roles (`explorer_reader` and `content_summarizer`).

### 1. `public.index_runs`
Tracks each drive scan upload and stores drive-level capacity and metadata (`guide/supabase/01-schema.sql`, `07-drive-capacity.sql`).

| Column | Purpose |
|---|---|
| `id` | Unique UUID for the index run (primary key). |
| `drive` | Drive letter (e.g. `C:`, `D:`). |
| `status` | Run state (`loading`, `complete`, `failed`, `superseded`). |
| `started_at` | Timestamp when upload began. |
| `finished_at` | Timestamp when upload finished and became active. |
| `machine` | Computer name reported by the scanner. |
| `scan_method` | Scan mode used (`mft` or `directory_walk`). |
| `scan_status` | Scanner completion status (`complete`, `partial`, or `failed`). |
| `files_expected` | File count reported by the scanner before upload. |
| `folders_expected` | Folder count reported by the scanner before upload. |
| `files_loaded` | File rows actually uploaded to Supabase. |
| `folders_loaded` | Folder rows actually uploaded to Supabase. |
| `excluded_files` | Count of files skipped inside noisy folders (`node_modules`, `Windows`, caches). |
| `excluded_bytes` | Total bytes inside skipped folders. |
| `note` | Optional status or error note. |
| `label` | Volume label (e.g. `OS`, `New Volume`). |
| `file_system` | Drive file system (e.g. `NTFS`). |
| `capacity_bytes` | Total drive capacity in bytes. |
| `free_bytes` | Free space on the drive in bytes. |

---

### 2. `public.files`
Stores metadata for every indexed file linked to an `index_runs` row (`guide/supabase/01-schema.sql`).

| Column | Purpose |
|---|---|
| `run_id` | UUID of the `index_runs` entry this file belongs to. |
| `drive` | Drive letter (`C:`, `D:`). |
| `path` | Full Windows path of the file. |
| `name` | File name including extension. |
| `ext` | Lowercase file extension without dot. |
| `size_bytes` | File size in bytes. |
| `modified` | Last modified timestamp. |
| `created` | File creation timestamp. |
| `accessed` | Last opened/accessed timestamp. |

---

### 3. `public.folders`
Stores folder paths and recursive size/file totals for every indexed folder (`guide/supabase/01-schema.sql`).

| Column | Purpose |
|---|---|
| `run_id` | UUID of the `index_runs` entry this folder belongs to. |
| `drive` | Drive letter (`C:`, `D:`). |
| `path` | Full folder path. |
| `name` | Folder name. |
| `bytes` | Total bytes inside the folder (including sub-folders and skipped noise totals). |
| `files` | Total number of files inside the folder. |

---

### 4. `public.content_docs`
Stores extracted first words, AI summaries, tags, and search vectors for opted-in document folders (`guide/supabase/04-content.sql`).

| Column | Purpose |
|---|---|
| `id` | Auto-incrementing document ID (primary key). |
| `path` | Unique full file path. |
| `folder` | Registered content folder containing this file. |
| `name` | File name. |
| `ext` | Lowercase file extension (`pdf`, `docx`, `xlsx`, `pptx`, `txt`, `md`, `csv`). |
| `size_bytes` | File size in bytes. |
| `modified` | Last modified timestamp (used to detect changed files). |
| `words` | Number of words extracted. |
| `text` | First N extracted words (default `1500`). |
| `status` | Processing state (`pending`, `done`, `skipped`, `failed`). |
| `extract_error` | Error or skip reason if extraction or summarization failed. |
| `summary` | 2–3 sentence AI summary written by the Content Summarizer workflow. |
| `tags` | Array of searchable lowercase keyword tags. |
| `summarized_at` | Timestamp when summary was saved. |
| `extracted_at` | Timestamp when text was extracted and uploaded. |
| `last_seen_run` | UUID of the last `Index-Content.ps1` sync run (used to prune deleted files). |
| `search` | PostgreSQL `tsvector` full-text index updated automatically by trigger. |

---

### 5. `public.summarize_jobs`
Logs the execution history and live progress of `Content Summarizer` runs (`guide/supabase/11-summarizer-jobs.sql`).

| Column | Purpose |
|---|---|
| `id` | Unique job UUID (primary key). |
| `folder` | Target folder path, or `NULL` when summarizing all pending docs. |
| `state` | Job status (`running`, `done`, `failed`, `cancelled`). |
| `total` | Total `pending` documents when the run started. |
| `done` | Number of documents summarized in this run. |
| `failed` | Number of individual documents marked failed in this run. |
| `current_file` | Path of the document currently being processed. |
| `error` | Error message if the run aborted or stalled. |
| `cancel_requested` | Flag set to `true` when cancellation is requested. |
| `started_by` | User UUID (for webhook-triggered runs). |
| `started_at` | Timestamp when the job started. |
| `updated_at` | Heartbeat timestamp updated during the run. |
| `finished_at` | Timestamp when the job finished, failed, or cancelled. |

---

### 6. `public.explorer_allowed_users`
Allow-list controlling which signed-in Supabase Auth users can read the index or use n8n endpoints (`guide/supabase/06-browse.sql`).

| Column | Purpose |
|---|---|
| `user_id` | UUID referencing `auth.users(id)` (primary key). |
| `note` | Label for the allowed account (e.g. `owner`). |
| `added_at` | Timestamp when the user was added. |

---

## 6. Guide & Scripts (`guide/`)

All guides, Supabase SQL scripts, and Windows PowerShell scripts are grouped inside [`guide/`](guide):
- [`guide/indexing-guide.md`](guide/indexing-guide.md) — step-by-step instructions for building the scanner, saving Supabase config, and indexing drives.
- [`guide/summarizer-guide.md`](guide/summarizer-guide.md) — step-by-step instructions for Stage 1 (document text extraction) and Stage 2 (n8n summarization).
- [`guide/supabase/`](guide/supabase) — all PostgreSQL schema, tool, security, and job SQL files.
- [`guide/scripts/`](guide/scripts) — PowerShell automation scripts:

| Script | Purpose |
|---|---|
| **Publish-DiskScan.ps1** | Builds the C# scanner (`src/DiskScan.Cli`) in Release mode into `artifacts\publish\DiskScan.Cli.exe`. |
| **Set-SupabaseConfig.ps1** | One-time setup: stores your Supabase URL in `supabase.config.json` and saves your Secret key (hidden input) in `supabase.key` locked to your Windows account. |
| **Index-Explorer.ps1** | Scans chosen drives (e.g. `-Drives C:,D:`) into `reports\index\` and runs `Upload-Catalog.ps1` to update Supabase. Uses fast MFT scan if run as Administrator. |
| **Upload-Catalog.ps1** | Reads the scan report and catalog files, registers an `index_runs` record, uploads `files` and `folders` in batches, and atomically swaps each drive's active index. |
| **Add-ContentFolder.ps1** | Registers (`-Folder`), lists (`-List`), or removes (`-Remove`) folders allowed for document content extraction in `content.config.json`. |
| **Index-Content.ps1** | Calls `DiskScan.Cli.exe extract` to read the first N words of supported documents in registered folders and uploads them to `content_docs` as `pending`. |
| **Start-LocalN8n.ps1** | Installs n8n once (`-Install`) outside the repo (`D:\n8n-local` if present, otherwise `%LOCALAPPDATA%\DiskScan\n8n-local`) and starts it at `http://localhost:5678`, passing public Supabase settings from `frontend\.env.local`. |
| **lib-supabase.ps1** | Shared PowerShell helper loaded by the upload and content scripts to read config/keys and handle HTTP retries safely. |
| **Start-ExplorerHelper.ps1** | *(Optional)* Starts the local Node helper (`http://127.0.0.1:5680`) wrapping indexing and content extraction jobs. |
| **Run-DiskScan.ps1** | *(Optional)* Fixed-config wrapper for unattended scheduled scans using validated `diskscan.config.json`. |
| **Install-DiskScanTask.ps1** | *(Optional, Admin)* Installs the scanner to Program Files and registers the `DiskScan-Run` Windows Scheduled Task. |
| **Uninstall-DiskScanTask.ps1** | *(Optional, Admin)* Removes the `DiskScan-Run` scheduled task (and optionally the installed files). |

> *Running `Publish-DiskScan.ps1` and `Set-SupabaseConfig.ps1` in PowerShell.*
<img width="1336" height="362" alt="command_Exec" src="https://github.com/user-attachments/assets/1722cbfe-396d-4f2d-abf6-30d286c06fd0" />

> *Running `Index-Explorer.ps1 -Drives C:,D:` in Administrator PowerShell (fast MFT scan).*
<img width="852" height="1007" alt="command_exec2" src="https://github.com/user-attachments/assets/27c9f88c-cfd9-4c37-9750-8d1e29768de6" />

> *Scan summary and batch upload completion (`Done: the Explorer index is up to date.`).*
<img width="1107" height="577" alt="command_exec3" src="https://github.com/user-attachments/assets/77aa37dc-e99c-4812-860f-3cefca839500" />

---

## 7. Frontend

### Overall Concept & Creative Idea
The frontend (`frontend/`, built with React 19, TypeScript, Vite, Tailwind CSS, `react-globe.gl`, Three.js, and `motion`) transforms dry file-tree tables into a playable world called **Desktopia**:

1. **Planet View (Desktopia):** Your PC appears as a rotating 3D globe floating in a starfield. Each Windows drive is a continent whose land area reflects capacity, folders are nested provinces sized by bytes, and free space appears as pale aqua lagoons.
2. **Isometric Village View:** Zooming into any continent or folder reveals a grass-and-cobblestone isometric town where every sub-folder is a house (scaled into cottages, houses, or castles based on folder size), complete with trees, a town fountain, and your mascot guide walking along the paths.
3. **Storage Assistant (Mario) & Manual Tools:** A frosted-glass chat panel lets you ask **Mario** about your files or document contents via n8n, while a **Settings** menu lets you download the indexing/summarizer scripts and guides from `guide/` or toggle **Demo mode** (a built-in fictional PC dataset that works offline without Supabase or n8n).

> *Animated startup loader (`StartupLoader` / `OrbitLoader`) showing "Planet is loading..." with orbiting file and folder icons.*
<img width="1917" height="865" alt="startup_loader" src="https://github.com/user-attachments/assets/1320b1a5-079d-4c2d-90dd-2a775ebec875" />

> *Isometric village view (`IsometricMap`) with the `Desktopia` wooden breadcrumb signpost, sized folder houses, mascot guide, and excluded-files sticky note.*
<img width="1917" height="867" alt="neighbourhood" src="https://github.com/user-attachments/assets/6c52e104-ae59-4d30-8eea-ded9e643c5c9" />

> *Desktopia globe with the bottom-left `Settings` menu open and the sharp-edged `Storage Assistant` (`Mario`) panel open on the right.*
<img width="1917" height="865" alt="chatbot_setting_frontend" src="https://github.com/user-attachments/assets/689f401f-34ce-4830-a59a-0cd7e5c0008c" />

### Major Frontend Components & Elements
- **Authentication & Loading (`AuthGate.tsx`, `LoginScreen.tsx`, `LoadGate.tsx`, `StartupLoader.tsx`, `OrbitLoader.tsx`):** Handles owner sign-in via Supabase Auth, loading skeletons, retry countdowns on rate limits, and the animated planet startup screen.
- **Desktopia Globe (`GlobeView.tsx`, `IndexBoard.tsx`, `ZoomToolbar.tsx`, `globeStarfield.ts`, `engravedLabels.ts`):** Renders the 3D globe, drive continents, folder provinces, free-space lagoons, the top-right `INDEX` board showing when each drive was last indexed, and zoom/reset controls.
- **Isometric Villages (`IsometricMap.tsx`, `GlobeVillageLayer.tsx`, `HouseNode.tsx`, `FolderSignboard.tsx`, `Breadcrumb.tsx`, `VillageActors.tsx`, `MascotGuide.tsx`, `LiveVillageNote.tsx`):** Converts the current folder into a village of sized houses, manages smooth globe-to-village zoom transitions, provides the wooden signpost breadcrumb back to `🌍 Desktopia`, and animates the walking mascot guide.
- **File Explorer & Search (`InteriorModal.tsx`, `FileObject.tsx`, `FileDetails.tsx`, `SearchBox.tsx`, `SimulationBar.tsx`, `ConfirmSimulation.tsx`):** Opens any house to browse its files and sizes, supports live/mock search, and allows safe preview/simulation in mock mode without touching real files.
- **Storage Assistant — Mario (`ChatOverlay.tsx`, `ChatClient.ts`, `RealChatClient.ts`, `markdown.tsx`):** Renders the sharp-edged frosted-glass chat panel, quick prompt suggestions, Markdown tables/snippets, retry timers, and the compact mascot launcher icon.
- **Settings & Offline Demo (`SettingsMenu.tsx`, `IndexDialog.tsx`, `SummarizerDialog.tsx`, `GlassDialog.tsx`, `DemoBadge.tsx`):** Provides script and `.md` guide downloads (`Index-Explorer.ps1`, `indexing-guide.md`, `summarizer-guide.md`, and stage 1/2 scripts) plus the **Demo mode** toggle.
