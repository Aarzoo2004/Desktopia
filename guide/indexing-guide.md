# DiskScan Drive Indexing Guide

This guide explains the one-time setup on your Windows PC and how to run drive indexing manually in PowerShell. The DiskScan web app never runs scans on its own — `Index-Explorer.ps1` scans only file and folder metadata (names, paths, sizes, and dates) and uploads the index to your Supabase project.

---

## Prerequisites (One-Time on This PC)

Before `Index-Explorer.ps1` can scan your drives and upload the index, complete these one-time setup steps on your computer.

### 1. Requirements

Make sure the following are available on your computer (there is no command to run for this step — it is just a checklist):

- **Windows 10 or Windows 11** (with NTFS drives)
- **PowerShell**
- **.NET 8 SDK** *(needed to build the scanner in the next step)*

### 2. Build the Scanner (`DiskScan.Cli.exe`)

`Index-Explorer.ps1` does not scan drives by itself — it launches `artifacts\publish\DiskScan.Cli.exe`. Build that executable once from the source code:

1. Open **PowerShell**.
2. Move to your DiskScan repository folder (replace `<PATH_TO_REPO>` with your actual folder path, for example `D:\Projects\DiskScan`):
   ```powershell
   cd <PATH_TO_REPO>
   ```
3. Run the build script and wait until it finishes creating the `artifacts\` folder (`artifacts\publish\DiskScan.Cli.exe`) and prints `Published to: ...\artifacts\publish`:
   ```powershell
   .\guide\scripts\Publish-DiskScan.ps1
   ```

### 3. Configure Your Supabase URL and Secret Key

After scanning your drives, `Index-Explorer.ps1` uploads the catalog to your Supabase database using `Upload-Catalog.ps1`. Save your Supabase connection details once on this PC:

1. Open your project in the **Supabase Dashboard**:
   - Copy your **Project URL** from **Project Settings → API** (for example `https://abcdefghijklmnop.supabase.co`).
   - Copy your **Secret key** from **Project Settings → API Keys** (`sb_secret_...`, or `service_role` on older projects — do **not** use the public `publishable` / `anon` key).
2. In PowerShell (still inside `<PATH_TO_REPO>`), replace `https://<YOUR_PROJECT_REF>.supabase.co` with your real Project URL and run:
   ```powershell
   .\guide\scripts\Set-SupabaseConfig.ps1 -Url https://<YOUR_PROJECT_REF>.supabase.co
   ```
3. When it prompts `Paste the Supabase SECRET key (input is hidden):`, paste your Secret key and press **Enter** *(nothing appears on screen while typing or pasting because input is hidden for security)*.
4. Confirm it completes and creates both configuration files inside `guide\scripts\`:
   - `guide\scripts\supabase.config.json` (your Project URL)
   - `guide\scripts\supabase.key` (your Secret key, locked to your Windows user account)

---

## Run Drive Indexing

Once the one-time prerequisites above are complete, make sure `Index-Explorer.ps1` is saved inside `<PATH_TO_REPO>\guide\scripts\` alongside `Upload-Catalog.ps1`.

### 1. Opening PowerShell (Admin vs Normal)

- **Run as administrator** → Uses the **fast** scan (reads Windows' NTFS Master File Table directly; about 90 seconds for ~1.2 million files).
- **Normal PowerShell** → Still works, just uses a **slower** folder-by-folder scan (around 5 minutes).
- Either way, it only reads file names, paths, sizes, and dates — it never changes your files.

Move to your DiskScan repository folder:

```powershell
cd <PATH_TO_REPO>
```

### 2. The Main Command

Run this from `<PATH_TO_REPO>`:

```powershell
.\guide\scripts\Index-Explorer.ps1 -Drives C:,D:
```

This does two things automatically:
1. Scans the drives you listed and saves the catalog to `reports\index\`.
2. Uploads that index to your Supabase database (using the URL and key from the Prerequisites step).

### 3. Changing `-Drives` & Optional `-SkipUpload`

- **`-Drives C:,D:`** — Replace `C:,D:` with whichever drives you want to index:
  - Only C drive: `-Drives C:`
  - C, D, and E drives: `-Drives C:,D:,E:`
- **`-SkipUpload`** *(optional)* — Only add this if you want to test scanning **without** uploading to Supabase yet:
  ```powershell
  .\guide\scripts\Index-Explorer.ps1 -Drives C:,D: -SkipUpload
  ```

### 4. If PowerShell Blocks the Script (`-ExecutionPolicy Bypass`)

- **Only use this if the main command gets blocked** by Windows with an error like *"running scripts is disabled on this system"*:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\guide\scripts\Index-Explorer.ps1 -Drives C:,D:
  ```
- If the main command runs normally, ignore this one.

### 5. Finishing Up

- Wait until PowerShell prints:
  `Done: the Explorer index is up to date.`
- Then **refresh the DiskScan web page** in your browser to see your updated drives and folders.
