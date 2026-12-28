# Duplicate File Finder

A small desktop app that finds duplicate files (video, audio, documents, images, archives, other), shows every file detail in its own column, compares copies, removes extras safely, and merges folders.

It runs locally on your computer, in its own window. Nothing goes to the internet.

## Start on Windows 11

### One-click app (no install)

1. Double-click **`dist\DuplicateFileFinder.exe`**.
2. The app opens in its own window (no address bar or tabs). It uses Microsoft Edge, Google Chrome or Brave when one is installed, in a special app window. If none is found, your normal browser opens `http://localhost:8765` instead.
3. Keep the black window open while you use the app. Close it to stop the app.

The .exe has everything inside it: the app, the page files and the file readers. You do not need Node.js.
Windows may show a SmartScreen warning because the .exe is not signed. Click **More info**, then **Run anyway**.

Logs go to `logs\action-log.csv` in the same folder as the .exe.

### No internet connection needed

You can use the app with Wi-Fi and cable internet off. The app window loads the page from the local server (`127.0.0.1` on your computer). All page files are inside the `.exe`, and no page file is loaded from the internet. Scan, Compare, Merge folders, Sort by type, Quarantine and Undo work the same offline. Only the build step (`node build-windows.mjs`) and the web links in this file need internet.

### Desktop shortcut without installing

To start the app from your Desktop without installing it, double-click **`desktop-shortcut.bat`** (in this folder or in `dist`, next to the .exe). It makes the shortcut **Duplicate File Finder** on your Desktop. The shortcut starts the exe where it is now, so do not move the exe after that. It does not copy the app and does not add a Send to shortcut. To remove it, delete **Duplicate File Finder.lnk** from your Desktop. The setup program and `setup.bat` already make a Desktop shortcut too, together with the installed copy.

### Install with the setup program (one step)

Double-click **`dist\DuplicateFileFinderSetup.exe`**. The installer copies the app to `%LOCALAPPDATA%\Programs\DuplicateFileFinder` and adds:
- a **Duplicate File Finder** shortcut on the Desktop,
- a **Duplicate File Finder** entry in the **Send to** menu (right-click a folder, **Show more options**, **Send to > Duplicate File Finder**),
- a **Duplicate File Finder** entry in the Start menu and in **Settings > Apps > Installed apps**, where you can uninstall it.

The installer runs for your user account only. It needs no admin rights. The app is not signed, so SmartScreen may show a warning: click **More info**, then **Run anyway**. Logs are in the `logs` folder inside the install folder.

To build the setup program again after a code change, the build needs **NSIS** (`makensis`). On Windows, install NSIS from https://nsis.sourceforge.io and run `node build-windows.mjs`. On Linux, install the `nsis` package or set `MAKENSIS` to the `makensis` path. If NSIS is not found, the build skips the setup .exe and still writes `dist\setup.bat`.

### Install with setup.bat (no NSIS needed)

1. Double-click **`setup.bat`** in this folder (or **`dist\setup.bat`** next to the .exe).
2. The script copies the .exe to `%LOCALAPPDATA%\Programs\DuplicateFileFinder` and makes two shortcuts:
   - **Duplicate File Finder** on the Desktop — starts the app.
   - **Duplicate File Finder** in the **Send to** menu — right-click a folder, choose **Show more options** (Windows 11), then **Send to > Duplicate File Finder**.
3. No admin rights are needed. The script does not start the app.

To remove the app, delete the two shortcuts and the folder `%LOCALAPPDATA%\Programs\DuplicateFileFinder`. Logs are in the `logs` folder there.

### With Node.js (for development)

1. Install **Node.js LTS** from https://nodejs.org (one time).
2. Double-click **`start.bat`**.
3. The app opens in its own window at `http://localhost:8765`. Keep the black window open while you use the app.

To build the .exe again after a code change, run `node build-windows.mjs` in this folder (needs Node.js 24 and internet on the first run). The new file is written to `dist\DuplicateFileFinder.exe`.

## How to use it

1. **Choose folders** — click `+ Add folder`, pick folders, choose file types and subfolders.
   - **Drag and drop:** drag one or more folders from File Explorer and drop them on the app window. The folders are added to step 1. Browsers do not tell a page the full path of a dropped folder, only its name, so the app looks for that name in your home folder (3 levels deep), next to the folders already in your list, and on other drives (2 levels deep). If it finds one match, the folder is added. If it finds none or more than one, use `+ Add folder` instead.
   - **Send to shortcut (Windows):** run `setup.bat` once (see **Install with shortcuts** above). It adds **Duplicate File Finder** to the Explorer **Send to** menu and puts a shortcut on the Desktop. To add only the Send to shortcut, run `install-send-to.bat` instead. Then right-click a folder, choose **Show more options** (Windows 11), then **Send to > Duplicate File Finder**. The app opens with that folder already in step 1. If the app is already running, the folder goes to the running app and a new app window opens. To remove the shortcut, delete `Duplicate File Finder.lnk` from `shell:sendto`.
2. **Scan for duplicates** — the app reads name, size, folder path, length, quality, created and modified dates for every file. Files are compared by full content (SHA-256), so only exact copies count as duplicates. A 720p and a 1080p copy of the same video are not duplicates.
3. **Duplicate groups tab** — pick a group on the left, see every copy with all its details on the right, one column per attribute: file name, size, type, length, quality, date created, date modified, folder path. The **Columns...** button adds Resolution, Codec and Bitrate columns or hides any column you do not need. You can also **right-click a column header** to show or hide columns. The choice is saved and also applies to the All files table. **Click a column header** to sort the copies by that column; click it again to reverse the order. The KEEP copy stays first when two copies have the same value. Choose the copy to keep with the radio button, or use the rule list for all groups. The default rule keeps the newest file, then the largest file, then the shortest path. Other rules: newest, oldest, shortest path. `Compare copies side by side` shows a table of attributes and marks the rows that differ.
4. **Near-identical files tab** — lists videos and songs that are **not** byte-for-byte copies but look like the same content in another quality: same file type (video or audio), almost the same length (video/audio length within 1 s, or 0.2% of the length, at most 5 s), and a different size, resolution or quality. For example a 720p and a 1080p copy of one video. These groups are suggestions only: equal length alone does not prove the same content, so use **Compare** before you remove anything. The suggested copy to keep is the largest file. Exact copies stay in **Duplicate groups**. Length is read from the file bytes, so unreadable files (shown as `—`) and images are not checked.
5. **Remove** — `Remove other copies` moves them to a quarantine folder (default: `YOUR_FOLDER\_quarantine`). In the confirmation window you can also pick **Send to the Recycle Bin** (Windows only: the files go to the Windows Recycle Bin, so you can restore them from there) or **Delete permanently**. Permanent delete asks for confirmation one more time and then deletes the files for good. **Remove extras in all groups...** at the top of the Duplicate groups tab does the same for every group at once: it first shows the full list of extra copies (grouped, with the copy to keep and the total size), then you pick quarantine, Recycle Bin or permanent delete and confirm once.
5. **All files tab** — a flat table of every scanned file with its details. Filter by name, type, quality (480p, 720p, 1080p, 1440p, 4K, 8K) or size (Extra large: over 1 GB, Large: over 500 MB, Medium: over 200 MB, Small: over 1 MB, Extra small: under 1 MB), tick files, then compare or remove them. The Quality and Resolution columns show the quality class of each video and image.
6. **Merge folders** — click **Merge folders...** in step 1 (no scan needed) or use the **Merge folders** tab after a scan, to move or copy all files from the folders in step 1 into one target folder. Exact copies are skipped, and files with the same name get a number like `clip (1).mp4`. A confirmation window first shows the plan: how many files go to each folder, the target paths and the duplicate count. Nothing changes until you click **Confirm**. Tick **Dry run** to see the plan only: no files move or copy, no folders are made and no logs are written.
7. **Sort by type** — use the **Sort by type** tab to move or copy files from the folders in step 1 into one folder per type inside a target folder: `Video`, `Music`, `Documents`, `Images`, `Archives` and `Other`. Tick the types you want. Exact copies are skipped, files with the same name get a number like `clip (1).mp4`, and the log is `TARGET\sort_log.csv`. The scanned counts per type are shown next to the type list. A confirmation window first shows how many files go to each type folder and the target paths; nothing changes until you click **Confirm**. Tick **Dry run** to see the plan only and change nothing.
8. **Remove empty folders** — the button next to *Scan for duplicates* lists every folder in your chosen folders that holds no files (and no subfolders with files), asks you first, then removes those folders. The top folders from step 1 are never removed, and a folder that holds a `_quarantine` folder is kept. `Include subfolders` controls whether the check goes into subfolders.

## Quarantine manager

Click **Quarantine...** next to the Scan button to see the files in your quarantine folder.

- The folder box starts with your usual quarantine folder (the first folder in step 1 plus `_quarantine`). Type another folder or click **Browse...** to look in a different quarantine folder, then click **Show files**.
- The list shows each file, its size, when it went into quarantine, and the old path it came from. The old path is read from the app log.
- Tick files, then click **Restore selected** to move them back to their old folders, or **Delete selected permanently** to delete them for good.
- A confirmation window shows the list and the total size first. Nothing changes until you click Confirm.
- Restore skips a file if a file already exists at its old path, or if the app log has no old path for it. The list says why.
- Restored files go back into the saved last scan if they were in it before.
- Restores and deletes are written to `logs/action-log.csv` as `QUARANTINE-RESTORE` and `QUARANTINE-DELETE`.

## Sign the app (stop the SmartScreen warning)

Windows shows **Windows protected your PC** because the .exe has no signature. A signature proves who made the file. You can sign it with a code signing certificate.

**1. Get a code signing certificate** (from a certificate authority, for example DigiCert, Sectigo, GlobalSign or SSL.com):
- An **OV** certificate is cheaper. The private key must be on a hardware token (USB key) or in a cloud service, as the rules require since June 2023. Many authorities install it in the Windows certificate store.
- An **EV** certificate costs more and also needs a hardware token. It gives SmartScreen trust right away.
- A brand-new OV certificate does not remove the SmartScreen warning at once. SmartScreen builds trust over time as people download the file. During that time, users click **More info**, then **Run anyway**.
- **Azure Trusted Signing** (Microsoft) is a cloud signing service with a low monthly price. It is a different flow; this build script does not call it yet.

**2. Install the signing tool.** Install the **Windows SDK** (Signing Tools for Desktop Apps). It gives you `signtool.exe`. The build script finds it on PATH or in `C:\Program Files (x86)\Windows Kits\10\bin`.

**3. Build with your certificate.** The build script signs the .exe after it packs the program. Set one of these before you run `node build-windows.mjs`:

Certificate in the Windows store (USB token or installed .pfx). Use the thumbprint (40 hex characters, no spaces):
```
set DEDUPER_SIGN_THUMBPRINT=1234ABCD...
node build-windows.mjs
```
or the certificate name:
```
set DEDUPER_SIGN_SUBJECT=Your Name
node build-windows.mjs
```

A `.pfx` file and its password:
```
set DEDUPER_SIGN_PFX=C:\certs\mycert.pfx
set DEDUPER_SIGN_PASSWORD=your-password
node build-windows.mjs
```

Optional settings:
- `DEDUPER_SIGN_TS` — timestamp server. Default: `http://timestamp.digicert.com`. A timestamp keeps the signature valid after the certificate expires.
- `SIGNTOOL` — full path of `signtool.exe`, if it is not on PATH.
- If no signing setting is found, the build prints `Signing: skipped` and makes an unsigned .exe, as before.
- If signing is set but `signtool.exe` is missing or signing fails, the build stops with an error. Keep the `.pfx` password out of files and this repo. Use a secret or type it in the terminal only.

**4. Check the signature.** In PowerShell:
```
Get-AuthenticodeSignature .\file-deduper\dist\DuplicateFileFinder.exe
```
`Status` must be `Valid` and `SignerCertificate` must show your name. Or run `signtool verify /pa /v DuplicateFileFinder.exe`.

## Live duplicates during a scan

When a scan finds the first duplicate group, a window opens and lists the groups while the scan still runs:

- Each group appears as soon as the scan finds it. For every copy the table shows the file name, file type, file path, size, length and other details of that file type: quality, resolution, codec, bitrate (for video, audio, images and documents where they exist; other types show `—`). The copy the keep rule picks is marked **KEEP**.
- **Right-click a column header** to open a list of columns. Tick a column to add it, or untick it to hide it. Your choice is saved. The same right-click menu works on the tables in the results tabs.
- **Click a column header** in the All files table or in a duplicate group table to sort by that column. Click it again to reverse the order. The arrow in the header shows the active column and the order. Dates and sizes sort as numbers. Sorting changes only the view, not the files.
- Tick a copy to select it for removal. The number of ticked files is shown at the bottom of the window.
- When the scan ends, click **Done**. The ticked files stay selected in the **All files** tab, so you can use **Move selected to quarantine** or **Delete selected** there. Nothing is removed without your confirmation.
- Click **Stop scan** to end the scan. Close the window to hide it; the scan keeps going. While the scan runs, the **Found duplicates (N)** button next to Stop opens the window again.

## Time stamps and Time log

The app records when each process starts and finishes, and how long it takes.

- After a scan, the line above the results shows the finish time and the scan time (for example `Last scan: finished 28/12/2026, 10:31:20 · took 15 s`). Hover the line to see the start time too. Recent scans show the time taken in their tooltip.
- The **Merge**, **Sort by type**, **Undo** and **Export report** result windows show the start time, finish time and time taken.
- Click **Time log** next to the Scan button to see every process: Scan, Move to quarantine, Send to Recycle Bin, Permanent delete, Remove empty folders, Merge folders (and dry run), Sort by type (and dry run), Undo last action and Export report. Each row shows the process, start time, finish time, time taken and the result. **Clear** empties the list. The last 50 processes are saved in your browser settings.
- The CSV logs hold the time of every change: `logs/action-log.csv` (Time column), `TARGET/merge_log.csv` and `TARGET/sort_log.csv`.
- Exported reports show the scan start time, scan finish time and scan time in the summary.

## Recent scans and Scan again

Every finished scan is saved in **Recent scans** in step 1. The app keeps the last 8 scans and saves them in your browser settings.

- Click a recent item to load its folders (and the subfolder setting) and start the scan at once.
- Hover an item to see the full folder paths and the time of the last scan.
- Click **Clear** to empty the list.
- In the results, click **Scan again** to scan the same folders again with the same settings (types, exclusions, keep rules). The last scan time is shown next to the button.

## Saved last scan and hash cache

The result of the last finished scan is saved to `.cache/last-scan.json` next to the app (or in this folder when you run with Node.js).

- Reload the page or start the app again, and the result is still there: the duplicate groups, the near-identical groups, the file table, the keepers and the summary tiles. The line above the results then ends with **saved result**.
- If step 1 has no folders after a restart, the folders of the saved scan go back into step 1.
- When you remove files (quarantine, Recycle Bin or permanent delete), merge with Move, or Sort by type with Move, the saved result drops those files at once, so removed files do not come back after a reload. This also works with the progress bar (Merge folders and Sort by type).
- When **Undo last action** moves files back to their old folders, those files go into the saved result again, with their groups.
- A stopped scan does not replace the saved result.
- File hashes are cached in `.cache/hash-cache.json` by file path, size and modified time. When you scan again, only new or changed files are read; unchanged files reuse their hash. The Time log shows how many hashes came from the cache, for example `12 files, 2 duplicate groups, 8 hashes reused from cache`.
- Entries not used for 180 days are dropped from the cache. You can delete the `.cache` folder at any time; the app makes it again and scans a bit slower the next time.

## Keep rule per file type

The **Rule:** box in the **Duplicate groups** tab sets the main rule for every group: keep the newest file then the largest (default), keep the newest file, keep the oldest file, or keep the shortest path.

Click **Per-type rules...** to give a file type its own rule. You can set one rule for each type: Video, Music, Documents, Images, Archives and Other. A type set to **Same as main rule** follows the **Rule:** box. Click **Save rules** to apply them. The list is saved in your browser settings.

After you save, the copy to keep in each group is chosen again by the rules. A copy that you picked by hand in a group goes back to the rule. You can always pick another copy by hand after that.

The rules apply to exact duplicate groups (the **Duplicate groups** tab) and to the keeper shown in group buttons and previews. Near-identical files still suggest the largest file first.

## Exclusions

Click **Exclusions...** in step 1 to list folder names and file names to skip. One name or pattern per line. `*` matches any text and `?` matches one character. Matching ignores upper and lower case.

- **Folder names to skip** — for example `backups`, `OneDrive*`, `_quarantine`. A matched folder is skipped with all its subfolders.
- **File names to skip** — for example `Thumbs.db`, `*.tmp`, `~$*`. A matched file is not listed, compared, moved or copied.
- The list applies to **Scan**, **Merge folders**, **Sort by type** and **Remove empty folders**. A folder name in the list is also never removed as empty.
- Built-in skips always stay on: `_quarantine`, `.git`, `node_modules`, `$RECYCLE.BIN`, `System Volume Information`. Top folders that you add in step 1 are always scanned.
- The list is saved in your browser settings. Click **Save exclusions**, then scan again to apply the changes.

## Preview in Compare

The Compare window shows preview thumbnails above the details table. Images show their picture. Videos show a frame at about 1 second and have a small player: press play or move the time bar to check more. Other file types show "No preview for this type".

The preview is drawn by your browser from the local file, through `/api/media` (only image, video and audio extensions are served). The browser can show only formats it can play, for example MP4 with H.264 or WebM. If a format cannot be shown, the thumbnail says so; the attribute table still works.

## Export a report

After a scan, click **Export report** at the top right.

- **HTML report (.html)** — one file that opens in any browser: summary, duplicate groups, near-identical groups and the full file table. The kept copy of each group is marked.
- **CSV file (.csv)** — one table for Excel: `Section, Group, Keep, File name, Size (bytes), Size, Type, Length, Quality, Resolution, Codec, Bitrate, Date created, Date modified, Folder path, Full path, Note`. The Section column is `Summary`, `Duplicate group N`, `Near-identical group N` or `All files`.
- Tick what to include, pick the folder (Browse...) and the file name. The extension is added for you. If the name is in use, a number like ` (1)` is added. The app shows the full path of the saved file.

The report is a snapshot of the last scan. It does not change any file, and it is not updated when you remove files later.

## Progress bar and Stop

When you confirm a Merge or Sort by type, the tab shows a progress bar and a **Stop** button. The line under the bar starts with the percentage complete (for example "50% · Copying 8 of 16 files · about 2 min left"), then files done and data copied or moved. The scan progress line also starts with the percentage, then the time needed to complete. The **Found duplicates** window shows the scan percentage in its title, for example "Scanning 42%: 3 duplicate groups found so far". **Stop** ends the run before the next file, or right away during a copy: a part-copied file is removed, and the result window shows what was done and what was skipped. Files already moved or copied stay at their new path, and the log lists them. The same **Undo last action** button can move moved files back.

## Undo last action

Click **Undo last action** next to the Scan button. The app reads its log file (`logs/action-log.csv`), finds the last action that moved files, and shows a list first: old path, current path, size and a note for each file. Nothing changes until you click **Restore files**.

- Works for **quarantine** (Move other copies / Move selected to quarantine), **Merge folders** with Move, and **Sort by type** with Move. Files go back to their old folders. Old folders that no longer exist are made again.
- A file is **skipped** if a file already exists at its old path, or if the moved file is gone. The list says why.
- **Copy** actions and **permanent delete** cannot be undone: a copy left the source in place, and a deleted file is gone. Files sent to the Recycle Bin are not restored by Undo; restore them from the Windows Recycle Bin instead.
- Click **Undo last action** again to go one action further back. Every undo is written to the log as `UNDO`.

## Logs

- `logs/action-log.csv` — every quarantine and delete action (in this folder, or next to the .exe in the app build).
- `logs/error.log` — an unexpected app error, if one happens. The app stays open and writes the details here.
- `TARGET/merge_log.csv` — every merge action (in the target folder).
- `.cache/last-scan.json` — the result of the last finished scan.
- `.cache/hash-cache.json` — file hashes by path, size and modified time.

## Notes

- The server listens on `127.0.0.1` only. Set `DEDUPER_PORT` to change the port (8765 is the default).
- The .exe opens the app window by default. Run it with `--no-open` to stop that.
- Metadata (length, resolution, codec, bitrate, pages, words) is read from the file bytes. Formats: MP4/MOV/M4A/M4V, MKV/WebM, AVI, MP3, WAV, FLAC, OGG/Opus, PNG, JPEG, GIF, BMP, WebP, PDF, DOCX/XLSX/PPTX, ODT/ODS/ODP, and text files. Unknown formats show `—`.
- Moving files between drives copies the data, so it takes time for large videos.
