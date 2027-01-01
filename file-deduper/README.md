# Duplicate File Finder

A small desktop app that finds duplicate files (video, audio, documents, images, archives, other), shows every file detail in its own column, compares copies, removes extras safely, and merges folders.

It runs locally on your computer, in its own window. Nothing goes to the internet.

## Start on Windows 11

### One-click app (no install)

1. Double-click **`dist\DuplicateFileFinder.exe`**.
2. The app opens in its own window (no address bar or tabs). It uses Microsoft Edge, Google Chrome or Brave when one is installed, in a special app window. If none is found, your normal browser opens `http://localhost:8765` instead.
3. Keep the black window open while you use the app. Close the app window to stop the app: the server stops and the black window closes by itself.

The app window has its own name, **Duplicate File Finder**, and its own icon in the title bar and on the taskbar (a white copy symbol on an indigo tile). The icon files are in `public` (`favicon.ico`, `icon-32.png`, `icon-192.png`, `icon-512.png`, `icon.png`) with `manifest.webmanifest`, and they are built into the .exe. The window asks again for the page icon each time it opens.

The .exe has everything inside it: the app, the page files, the icons and the file readers. You do not need Node.js.
Windows may show a SmartScreen warning because the .exe is not signed. Click **More info**, then **Run anyway**.

Logs go to `logs\action-log.csv` in the same folder as the .exe.

### No internet connection needed

You can use the app with Wi-Fi and cable internet off. The app window loads the page from the local server (`127.0.0.1` on your computer). All page files are inside the `.exe`, and no page file is loaded from the internet. Scan, Compare, Merge folders, Sort files, Quarantine and Undo work the same offline. Only the build step (`node build-windows.mjs`) and the web links in this file need internet.

### Desktop shortcut without installing

To start the app from your Desktop without installing it, double-click **`desktop-shortcut.bat`** (in this folder or in `dist`, next to the .exe). It makes the shortcut **Duplicate File Finder** on your Desktop. The shortcut starts the exe where it is now, so do not move the exe after that. It does not copy the app and does not add a Send to shortcut. To remove it, delete **Duplicate File Finder.lnk** from your Desktop. The setup program and `setup.bat` already make a Desktop shortcut too, together with the installed copy.

### Install with the setup program (one step)

Double-click **`dist\DuplicateFileFinderSetup.exe`**. The installer copies the app to `%LOCALAPPDATA%\Programs\DuplicateFileFinder` and adds:
- a **Duplicate File Finder** shortcut on the Desktop,
- a **Duplicate File Finder** entry in the **Send to** menu (right-click a folder, **Show more options**, **Send to > Duplicate File Finder**),
- a **Find duplicates with Duplicate File Finder** entry in the folder right-click menu,
- a **Duplicate File Finder Background** shortcut in the Windows **Startup** folder. It starts the app with `--background` when you sign in, so scheduled scans run with no app window. You can delete this shortcut at any time; the app still works when you start it by hand,
- a **Duplicate File Finder** entry in the Start menu and in **Settings > Apps > Installed apps**, where you can uninstall it.

The installer runs for your user account only. It needs no admin rights. If the app is running (also with no window, for background scheduled scans), the installer closes it first, then copies the new files. The app is not signed, so SmartScreen may show a warning: click **More info**, then **Run anyway**. Logs are in the `logs` folder inside the install folder.

When you uninstall from Settings > Apps, the uninstaller removes the app, the shortcuts and the registry entries. It keeps the `logs` folder and the `.cache` folder (settings, saved scans, hash cache, downloaded updates) unless you tick **Also remove logs, settings and quarantine files in the app folder** on the uninstall page. If it finds a quarantine folder inside the app folder (a `_quarantine` folder, or a file path in the log inside the app folder), it shows a warning first. Click **OK** to delete the app folder with the quarantine files, or **Cancel** to keep them; only the app is removed.

To build the setup program again after a code change, the build needs **NSIS** (`makensis`). On Windows, install NSIS from https://nsis.sourceforge.io and run `node build-windows.mjs`. On Linux, install the `nsis` package or set `MAKENSIS` to the `makensis` path. If NSIS is not found, the build skips the setup .exe and still writes `dist\setup.bat`.

### Install with setup.bat (no NSIS needed)

1. Double-click **`setup.bat`** in this folder (or **`dist\setup.bat`** next to the .exe).
2. The script copies the .exe to `%LOCALAPPDATA%\Programs\DuplicateFileFinder` and makes three shortcuts:
   - **Duplicate File Finder** on the Desktop — starts the app.
   - **Duplicate File Finder** in the **Send to** menu — right-click a folder, choose **Show more options** (Windows 11), then **Send to > Duplicate File Finder**.
   - **Duplicate File Finder Background** in the **Startup** folder — starts the app with `--background` when you sign in, so scheduled scans run with no app window. Delete this shortcut if you do not want the app to start by itself.
   It also adds **Find duplicates with Duplicate File Finder** to the folder right-click menu.
3. No admin rights are needed. The script does not start the app.

To remove the app, delete the shortcuts, the right-click menu entry and the folder `%LOCALAPPDATA%\Programs\DuplicateFileFinder`. Logs are in the `logs` folder there.

### With Node.js (for development)

1. Install **Node.js LTS** from https://nodejs.org (one time).
2. Double-click **`start.bat`**.
3. The app opens in its own window at `http://localhost:8765`. Keep the black window open while you use the app; it closes by itself when you close the app window.

To build the .exe again after a code change, run `node build-windows.mjs` in this folder (needs Node.js 24 and internet on the first run). The new file is written to `dist\DuplicateFileFinder.exe`.

## Check for updates

Click **Check for updates** at the top of the app. The app reads a small update file on the internet and compares its version number with the version you have (shown in the window).

- If a newer version is ready, the window shows the new version number, the notes, an **Open download page** button and a clickable link. When the update file has a SHA-256 hash, the window also shows **Download and install update**. Click it to let the app download the setup file, check its SHA-256 (a fingerprint of the file) and start the installer. The app closes while the installer runs, so it can replace its own .exe. Start Duplicate File Finder again after the install. If the hash does not match, the app installs nothing and shows a message.
- You can also download the new build by hand and run its installer, or replace the .exe. Your folders, settings, logs and quarantine stay as they are.
- If your version is the newest, the window says so and shows when it checked.
- If the check fails (no internet connection or a bad update file), the window says why and shows the update address. It changes nothing on your computer.

The update file is `version.json` in the app folder. Its default address is `https://raw.githubusercontent.com/dclindo-pixel/Testsites/main/file-deduper/version.json`. To use another address, set the environment variable `DEDUPER_UPDATE_URL` before the app starts. The file is plain JSON: `{"version": "1.6.1", "notes": "What is new", "download": "https://example.com/DuplicateFileFinderSetup.exe", "sha256": "<64 hex characters, the SHA-256 of the setup .exe>"}`. The version number must have the form `1.6.0`. The current app version is `1.6.14` in `server.mjs` (`APP_VERSION`). Without `sha256`, **Open download page** still works, but **Download and install update** is not shown.

**Publish an update:** set the new version in `server.mjs` and `installer.nsi`, write the notes in `version.json`, and run `node build-windows.mjs`. The build writes the new setup's SHA-256 into `version.json`. Then commit `file-deduper/version.json` and `file-deduper/dist/DuplicateFileFinderSetup.exe` (the other files in `dist` stay out of git) and merge to `main`. The app reads both files from `main`, so an installed older version can find and install the new one. Only a version newer than the installed one shows the update.

## Self-check

Click **Self-check** at the top right to check that the app works on this computer. It checks:

- **Port** — the app answers on `http://localhost:<port>` on `127.0.0.1`. If the normal port is in use, the app takes the next free port and the check says so.
- **App window** — which browser shows the app (Microsoft Edge, Google Chrome or Brave), and whether the app opened its own window. If no such browser is found, the app opens in the normal browser.
- **Recycle Bin** — on Windows, the app starts Windows PowerShell with the Recycle Bin script on a file that does not exist, so nothing changes. A clear message shows if PowerShell is missing or blocked.
- **Logs folder and Cache folder** — the app writes and deletes a small test file in each folder. A clear message shows the folder path and the reason when a write fails.
- **Scan, quarantine and restore** — the app makes three small test files in a temp folder, finds the two equal copies, moves one copy to quarantine, then restores it. The temp folder is deleted after the check. Nothing in your folders, logs, cache or saved scans changes.

Each line shows **OK**, **Note** or **Problem** with a short message. Click **Check again** to run the checks again.

### Automated tests

Run the tests in the `file-deduper` folder with Node.js 24:
```
node --test
```
The tests start the app in a temp copy with a free port and use temp folders for test files. They change nothing in your real folders, logs or cache. They cover hard links, background scheduled scans, action history and undo, the Recycle Bin list, the Self-check, the settings saved on the server, the online-only file skip, the similar-photo fingerprints and their cache, and the update download with its SHA-256 check. The Windows Recycle Bin restore step, signing, the Windows notification and the automatic installer start are not tested by these tests.

### Repair shortcuts

The Self-check window also has a **Repair shortcuts** button. It rebuilds the two shortcuts so they point at the current `DuplicateFileFinder.exe` (the .exe that is running now):

- **Desktop** — `Duplicate File Finder.lnk` on your Desktop.
- **Send to** — `Duplicate File Finder.lnk` in `shell:sendto`.

Use it after you move the .exe or the app folder, when a shortcut points at an old place. It runs on Windows with the .exe build only, and it writes the same shortcuts as `setup.bat`. The window shows which shortcuts were repaired with the new path, or a short message when one fails.

## How to use it

1. **Choose folders** — click `+ Add folder`, pick folders, choose file types and subfolders.
   - **Drag and drop:** drag one or more folders from File Explorer and drop them on the app window. The folders are added to step 1. Browsers do not tell a page the full path of a dropped folder, only its name, so the app looks for that name in your home folder (3 levels deep), next to the folders already in your list, and on other drives (2 levels deep). If it finds one match, the folder is added. If it finds none or more than one, use `+ Add folder` instead.
   - **Send to shortcut (Windows):** run `setup.bat` once (see **Install with shortcuts** above). It adds **Duplicate File Finder** to the Explorer **Send to** menu and puts a shortcut on the Desktop. To add only the Send to shortcut, run `install-send-to.bat` instead. Then right-click a folder, choose **Show more options** (Windows 11), then **Send to > Duplicate File Finder**. The app opens with that folder already in step 1. If the app is already running, the folder goes to the running app and a new app window opens. To remove the shortcut, delete `Duplicate File Finder.lnk` from `shell:sendto`.
2. **Scan for duplicates** — in step 1, the **Extensions** box limits the scan to the extensions you type (for example `.jpg, .mp4`, with or without the dot, separated by commas), and the file type chips limit it to the chosen types. The **File size** list limits the scan to files of one size: over or under 1 GB, 500 MB, 100 MB, 50 MB or 10 MB, over 1 MB, or under 1 MB. Files of other sizes are skipped and do not appear in the results. The app reads name, size, folder path, length, quality, created and modified dates for every file. Files are compared by full content (SHA-256), so only exact copies count as duplicates. Several files are compared at the same time (up to 8; set **Files read at once** in step 1 to 1, 2, 4, 8 or Automatic to use less disk and CPU), so a scan of many files is faster. A 720p and a 1080p copy of the same video are not duplicates. **Hard links:** two paths can point to the same file on disk (a hard link). These are not two copies, so the scan does not list them as extra copies. It says how many it skipped, and the **All files** table marks such files with a `hard link` tag. Removing a hard link frees no space.
3. **Duplicate groups tab** — pick a group on the left, see every copy with all its details on the right, one column per attribute: file name, size, type, length, quality, date created, date modified, folder path. The **Columns...** button adds Resolution, Codec and Bitrate columns or hides any column you do not need. You can also **right-click a column header** to show or hide columns. **Drag the line between two column headers** to change a column width; double-click the line to reset the widths. The choice is saved and also applies to the All files table. **Click a column header** to sort the copies by that column; click it again to reverse the order. The KEEP copy stays first when two copies have the same value. Choose the copy to keep with the radio button, or use the rule list for all groups. To delete duplicates for good, click **Delete other copies permanently** (confirms twice). You can also tick copies in the **Delete** column — any copy, also the one marked KEEP, or all copies with the header box — then click **Delete ticked permanently** or **Remove ticked** to quarantine, recycle or delete them. The default rule keeps the newest file, then the largest file, then the shortest path. Other rules: newest, oldest, shortest path. `Compare copies side by side` shows a table of attributes and marks the rows that differ.
4. **Near-identical files tab** — lists videos and songs that are **not** byte-for-byte copies but look like the same content in another quality: same file type (video or audio), almost the same length (video/audio length within 1 s, or 0.2% of the length, at most 5 s), and a different size, resolution or quality. For example a 720p and a 1080p copy of one video. These groups are suggestions only: equal length alone does not prove the same content, so use **Compare** before you remove anything. The suggested copy to keep is the largest file. Exact copies stay in **Duplicate groups**. Length is read from the file bytes, so unreadable files (shown as `—`) are not checked. For images, the tab suggests a group when two images have a similar name (for example `photo.jpg` and `photo (1).jpg`, or `photo-small.jpg`) and almost the same shape (width divided by height within 4%), but a different pixel size. These image groups are suggestions only; check them by eye before you remove anything.
   - **Similar photos...** at the top of the Near-identical tab finds photos that look almost the same but have different bytes, size or name, for example an original and a resized copy. It makes a small fingerprint (a reduced grayscale copy) of each new or changed image in your browser, saves the fingerprints in `.cache/photo-cache.json` next to the app, and the local server groups images with a close fingerprint. A repeat check uses the saved fingerprints for unchanged photos, so it skips those files and is quick. This works on demand, not during the scan, and checks up to 20,000 images. Tick the copies you do not need and click **Remove ticked...**; the usual confirmation window and safety checks apply. These groups are suggestions only: similar photos can be different pictures, so look at the thumbnails first.
5. **Remove** — `Remove other copies` moves them to a quarantine folder (default: `YOUR_FOLDER\_quarantine`). In the confirmation window you can also pick **Move to another folder** (a folder you choose; the files keep their modified date), **Send to the Recycle Bin** (Windows only: the files go to the Windows Recycle Bin, so you can restore them from there) or **Delete permanently**. Permanent delete asks for confirmation one more time and then deletes the files for good. On Windows the app clears the read-only flag and tries again if a file has it. **Remove extras in all groups...** at the top of the Duplicate groups tab does the same for every group at once: it first shows the full list of extra copies (grouped, with the copy to keep and the total size), then you pick quarantine, Move to folder, Recycle Bin or permanent delete and confirm once.
5. **All files tab** — a flat table of every scanned file with its details. Filter by name, type, quality (480p, 720p, 1080p, 1440p, 4K, 8K) or size (over or under 1 GB, 500 MB, 100 MB, 50 MB or 10 MB, over 1 MB, under 1 MB), tick files, then compare or remove them. The Quality and Resolution columns show the quality class of each video and image. When a scan finds very many files or duplicate groups, the Duplicates list, the live results and the All files table show only the first rows (50 groups while a scan runs, 500 rows after it, 1,000 groups in the Duplicates list). A note under the list says so. Search, filter or sort to see other rows. The counts and the saved result stay complete.
6. **Merge folders** — click **Merge folders...** in step 1 (no scan needed) or use the **Merge folders** tab after a scan, to move or copy all files from the folders in step 1 into one target folder. Exact copies are skipped, and files with the same name get a number like `clip (1).mp4`. A confirmation window first shows the plan: how many files go to each folder, the target paths and the duplicate count. Nothing changes until you click **Confirm**. Tick **Dry run** to see the plan only: no files move or copy, no folders are made and no logs are written.
7. **Sort files** — use the **Sort files** tab to move or copy files from the folders in step 1 into subfolders inside a target folder. In **Sort files by** pick the sort method: **File type** (`Video`, `Music`, `Documents`, `Images`, `Archives`, `Other`; tick the types you want), **File extension** (one folder per extension, for example `mp4`, `jpg`, `pdf`; files without an extension go to `No extension`), **Date modified** (one folder per year, for example `2025`), or **Size** (`Under 1 MB`, `1 MB to 10 MB`, `10 MB to 100 MB`, `100 MB to 1 GB`, `1 GB and more`). Exact copies are skipped, files with the same name get a number like `clip (1).mp4`, and the log is `TARGET\sort_log.csv`. The scanned counts per type are shown next to the type list. A confirmation window first shows how many files go to each folder and the target paths; nothing changes until you click **Confirm**. Tick **Dry run** to see the plan only and change nothing.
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
- Below the folder box the window shows up to 5 suggested quarantine folders: the folders in step 1, saved profiles and recent scans, each with `_quarantine` added. Click one to fill the box and show its files.
- **Auto-clean rule:** quarantined files take disk space. In the same window, set **Delete files older than N days** and **Keep folder under N MB** (0 means off) and click **Clean now...**. The app asks first, then deletes the files that are too old or over the size limit, oldest first. The rule also runs by itself after each move to quarantine, so the folder does not grow without a limit. Files that were cleaned cannot be restored.

## Recycle Bin window

Click **Recycle Bin...** next to **Quarantine...** to see the files this app sent to the Windows Recycle Bin. This window works on Windows only.

- The list shows each file, its size, when it was sent, and the old path. The app keeps this list in `.cache/recycle-bin.json` next to the app. It lists only files the app sent, not files sent from other programs.
- Tick files and click **Restore selected** to put them back in their old folders. The app asks you to confirm first. Restored files go back into the saved last scan if they were in it before.
- **Remove from list** takes the ticked files out of the app list only. It does not delete anything from the Windows Recycle Bin.
- Restoring from the Recycle Bin uses Windows PowerShell and the Windows shell. If Windows cannot find a file in the Recycle Bin (for example, you already emptied it), the list says so.

## Sign the app (stop the SmartScreen warning)

Windows shows **Windows protected your PC** because the .exe has no signature. A signature proves who made the file. You can sign it with a code signing certificate.

**1. Get a code signing certificate** (from a certificate authority, for example DigiCert, Sectigo, GlobalSign or SSL.com):
- An **OV** certificate is cheaper. The private key must be on a hardware token (USB key) or in a cloud service, as the rules require since June 2023. Many authorities install it in the Windows certificate store.
- An **EV** certificate costs more and also needs a hardware token. It gives SmartScreen trust right away.
- A brand-new OV certificate does not remove the SmartScreen warning at once. SmartScreen builds trust over time as people download the file. During that time, users click **More info**, then **Run anyway**.
- **Azure Trusted Signing** (Microsoft) is a cloud signing service with a low monthly price. You do not need a hardware token. This build script can sign with it: see step 3.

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

Azure Trusted Signing. First make the signing account and certificate profile in the Azure portal, install the Trusted Signing client library, and download its `metadata.json` file. The metadata file holds the endpoint, the account name and the profile name (no secret keys). Then set both paths:
```
set DEDUPER_SIGN_DLIB=C:\trusted-signing\Azure.CodeSigning.Dlib.dll
set DEDUPER_SIGN_METADATA=C:\trusted-signing\metadata.json
node build-windows.mjs
```
When both settings are set, the build uses Azure Trusted Signing instead of the certificate settings above. If only one is set, the build stops with an error. The default timestamp server for this path is `http://timestamp.acs.microsoft.com`.

Optional settings:
- `DEDUPER_SIGN_TS` — timestamp server. Default: `http://timestamp.digicert.com` for the certificate paths, and `http://timestamp.acs.microsoft.com` for Azure Trusted Signing. A timestamp keeps the signature valid after the certificate expires.
- `SIGNTOOL` — full path of `signtool.exe`, if it is not on PATH.
- If no signing setting is found, the build prints `Signing: skipped` and makes an unsigned .exe, as before.
- If signing is set but `signtool.exe` is missing or signing fails, the build stops with an error. Keep the `.pfx` password out of files and this repo. Use a secret or type it in the terminal only.

**4. Check the signature.** In PowerShell:
```
Get-AuthenticodeSignature .\file-deduper\dist\DuplicateFileFinder.exe
```
`Status` must be `Valid` and `SignerCertificate` must show your name. Or run `signtool verify /pa /v DuplicateFileFinder.exe`.

## Live duplicates during a scan

The scan opens a separate results window and lists the groups while the scan runs. The window stays open after the scan ends, so you can keep it next to the app window and use the app at the same time. If the browser blocks the separate window, the app shows the same list in a window inside the app.

- Each group appears as soon as the scan finds it. For every copy the table shows the file name, file type, file path, size, length and other details of that file type: quality, resolution, codec, bitrate (for video, audio, images and documents where they exist; other types show `—`). The copy the keep rule picks is marked **KEEP**.
- **Collapse or expand a group:** click the group header line (for example `2 copies · 1.2 MB each · 1.2 MB can be freed`). Click it again to show the copies. A collapsed group stays closed when the list is drawn again during the scan. All groups start open.
- **Adjust column widths:** drag the line between two column headers to make a column wider or narrower. The widths are saved and used in the All files table, the duplicate group tables and the live results window. Double-click a column edge, or right-click a column header and pick **Reset column widths**, to fit the columns to their content again.
- **Right-click a column header** in the app window to open a list of columns. Tick a column to add it, or untick it to hide it. Your choice is saved. The same right-click menu works on the tables in the results tabs.
- **Click a column header** in the All files table or in a duplicate group table to sort by that column, for example **File extension**, **Size**, **Date created** or **Date modified**. Click it again to reverse the order. The arrow in the header shows the active column and the order. Dates and sizes sort as numbers. Sorting changes only the view, not the files.
- **Sort the group lists:** in the **Duplicates** tab, in **Near-identical**, and in the results window (and the same window inside the app), pick **Sort groups: file extension**, **Sort groups: date modified** or **Sort groups: size**. Click the small arrow button next to it to switch between ascending and descending. File extension starts A to Z, date starts with the newest group and size starts with the largest group. **Scan order** puts the list back in the order the scan found the groups. The group date and size come from the copy the keep rule picks. Sorting changes only the list order, not the files.
- Tick a copy to select it for removal. The number of ticked files is shown at the bottom of the window.
- The results window stays open after the scan ends. Click **Done** to close it. The ticked files stay selected in the **All files** tab, so you can use **Move selected to quarantine** or **Delete selected** there. Nothing is removed without your confirmation.
- Click **Stop scan** in the results window to end the scan; it then shows that the scan stopped. Close the results window to hide it; the scan keeps going. The **Found duplicates (N)** button next to the Scan button opens the results window again, also after the scan has ended.

## Time stamps and Time log

The app records when each process starts and finishes, and how long it takes.

- While a scan runs, the progress area shows the scan start time and a timer that counts up (for example `Start 10:31:05 · elapsed 0:12 · end: when the scan finishes`). The results window shows the same line. After the scan it shows the start time, end time and time taken (for example `Start 10:31:05 · end 10:31:20 · took 0:15`). The line above the results also shows the start time, end time and time taken (for example `Last scan: start 10:31:05 · end 10:31:20 · took 15 s`). Hover the line to see the full dates. Recent scans show the time taken in their tooltip.
- The **Merge**, **Sort files**, **Undo** and **Export report** result windows show the start time, finish time and time taken.
- Click **Time log** next to the Scan button to see every process: Scan, Move to quarantine, Send to Recycle Bin, Permanent delete, Remove empty folders, Merge folders (and dry run), Sort files (and dry run), Undo last action and Export report. Each row shows the process, start time, finish time, time taken and the result. **Clear** empties the list. The last 50 processes are saved in your browser settings.
- The CSV logs hold the time of every change: `logs/action-log.csv` (Time column), `TARGET/merge_log.csv` and `TARGET/sort_log.csv`.
- Exported reports show the scan start time, scan finish time and scan time in the summary.

## Scheduled scans with a summary

In step 1, click **Schedules...** to run scans by themselves on a timer.

1. Type a **name**, pick **Repeat** (every 15 minutes, every 30 minutes, every hour, every 6 hours, every day or every week), and pick the folders: **Settings in step 1 now** or one of your **saved profiles**. Then click **Add schedule**.
2. The first run starts one repeat period after you add the schedule. Each schedule has a checkbox to turn it on or pause it, and **Run now** to scan at once.
3. A scheduled scan **looks for duplicates and corrupted files**. It does not move, rename or delete files by itself. It uses the hash cache, so a rescan reads only new or changed files.
4. When a run finishes, the app shows a short note with the counts. Click a schedule name in step 1 (or **Summary** in the Schedules window) to open the **summary**: files scanned, duplicate groups, extra copies, their total size, near-identical groups, the 10 largest extra-copy groups, and the change since the last run of that schedule (new groups, groups gone, change in size).
5. If the scan found corrupted files, the summary also shows a **Corrupted files** list with the count and a table: file, size, type and problem. Below the list, click **Quarantine corrupted files**. The app opens the confirmation window with **Move to quarantine** picked. Nothing changes until you click **Move to quarantine** there. Files moved to the quarantine folder leave the summary list.
6. Every summary is also saved as an `.html` file in `logs\summaries` next to the app, so you can open it later or send it. The saved file lists the corrupted files too. The file has no button; to quarantine them, use the **Quarantine corrupted files** button in the summary inside the app. The last 30 run summaries are kept in `.cache\scheduled-runs.json`.
7. Scheduled scans run **while the app window is open**. When you close the window, the timer stops, unless **background mode** is on. When you open the app again, a schedule that is overdue runs once. A scheduled scan never replaces the result shown in the results area (`keepLast`); run **Scan for duplicates** again to see the new result there.

### Background scheduled scans

In the **Schedules** window, tick **Keep scheduled scans running after I close the app window**. The app then keeps running with no window and runs your schedules. The setting is saved in `.cache/settings.json` next to the app.

- Start Duplicate File Finder again to open its window. The new window connects to the app that is already running, so you do not get two copies.
- Click **Stop background app** in the Schedules window to end it. Scheduled scans stop until you start the app again.
- The status line in the Schedules window says if background mode is on or off.
- To remove a running background app with no window (for example after a restart), end `DuplicateFileFinder.exe` in Task Manager.

## Saved scan profiles

A saved profile keeps a set of scan settings under a name. It holds the folders in step 1, **Include subfolders**, the file types, the exclusions, the main keep rule and the per-type keep rules.

- Click **Save profile...** in step 1, type a name and click **Save profile**. If the name already exists, that profile is updated. Up to 20 profiles are kept in your browser settings.
- Click a profile name to load its settings into step 1. The app then shows a toast; click **Scan for duplicates** to start the scan. The profile does not start a scan by itself.
- Hover a profile to see its folders and what it holds.
- Click the &times; next to a profile to delete it. The app asks first; no files change.
- Profiles are safe to use on another computer only if the saved folder paths exist there.

## Export a remove list to undo later

A saved undo list is a small `.json` file that holds the old path and the new path of every file in one action. You can use it later to move the files back to their old folders.

- Click **Undo last action** next to the Scan button, then click **Export undo list...**. Pick a folder and a file name and click **Save undo list**. The file is saved as `<name>.json`. The app shows the full path of the saved file.
- To undo later, click **Undo last action** and then **Load undo list...** (or click **Load undo list...** in the Quarantine window). Pick the `.json` file in the folder browser. The app shows the list first; nothing changes until you click **Restore files**.
- The list works for the same actions as Undo: quarantine, merge with Move, and Sort files with Move. It does not work for permanent delete, copy-mode merge/sort, or files sent to the Recycle Bin.
- The files must still be at the new paths. A file is skipped if it is missing or if a file now exists at the old path. Old folders that no longer exist are made again.
- The undo list holds paths only, not file content. Keep it on the same computer or use it where the same drive paths exist.
- After you restore from a saved list, the same file shows 0 files to restore, because the files are back at their old paths.

## Recent scans and Scan again

Every finished scan is saved in **Recent scans** in step 1. The app keeps the last 8 scans and saves them in your browser settings.

- Click a recent item to load its folders (and the subfolder setting) and start the scan at once.
- Hover an item to see the full folder paths and the time of the last scan.
- Click **Clear** to empty the list.
- In the results, click **Scan again** to scan the same folders again with the same settings (types, exclusions, keep rules). The last scan time is shown next to the button.

## Saved last scan and hash cache

The result of the last finished scan is saved to `.cache/last-scan.json` next to the app (or in this folder when you run with Node.js).

- Reload the page or start the app again, and the result is still there: the duplicate groups, the near-identical groups, the file table, the keepers and the summary tiles. The line above the results then ends with **saved result**.
- **What changed since the last scan:** under the last-scan line, a second line says what changed since the saved scan before this one: the number of new duplicate groups, the number of duplicate groups that are gone, and the change in the space you can free (for example `space you can free +2.4 MB`). If nothing changed, it says `no change`. The first scan has no earlier result, so it shows no change line. The line compares with the saved result, so files you removed, merged or sorted before do not show as gone. Hover the line to see the full dates and the earlier space. A scheduled scan summary shows the same three numbers for that schedule.
- If step 1 has no folders after a restart, the folders of the saved scan go back into step 1.
- When you remove files (quarantine, Recycle Bin or permanent delete), merge with Move, or Sort files with Move, the saved result drops those files at once, so removed files do not come back after a reload. This also works with the progress bar (Merge folders and Sort files).
- When **Undo last action** moves files back to their old folders, those files go into the saved result again, with their groups.
- A stopped scan does not replace the saved result.
- File hashes are cached in `.cache/hash-cache.json` by file path, size and modified time. File details (length, quality, lines and words, and so on) and the health check result are saved in the same file. When you scan again, only new or changed files are read; unchanged files reuse their hash and their details, so the app does not open them again. The Time log shows how many hashes came from the cache, for example `12 files, 2 duplicate groups, 8 hashes reused from cache`.
- Entries not used for 180 days are dropped from the cache. You can delete the `.cache` folder at any time; the app makes it again and scans a bit slower the next time.
- Faster search: files up to 768 KB (3 x 256 KB) are read once. For them the first check (start, middle and end of the file) covers every byte, so the app does not read them a second time for a full check. Larger files still get a full check when the three parts match. Up to 8 files are hashed at the same time (never more than the CPU count), and full checks read in 4 MB pieces.

## Keep rule per file type

The **Rule:** box in the **Duplicate groups** tab sets the main rule for every group: keep the newest file then the largest (default), keep the newest file, keep the oldest file, keep the shortest path, keep the copy in a chosen folder, or keep the copy on a chosen drive.

- **Keep copy in a chosen folder:** pick this rule, then type a folder path in the box below the rule, or click **Browse...**. A copy in that folder or in one of its subfolders is kept when the group has one. Matching ignores upper and lower case and `/` vs `\`.
- **Keep copy on a chosen drive:** pick this rule, then choose a drive from the list. The list shows the drives on this computer and the drives of the scanned folders. A copy on that drive is kept when the group has one.
- If no copy of a group is in the chosen folder or on the chosen drive, the rule falls back to keep the newest file, then the largest.

Click **Per-type rules...** to give a file type its own rule. You can set one rule for each type: Video, Music, Documents, Images, Archives and Other. A type set to **Same as main rule** follows the **Rule:** box. The chosen folder rule and chosen drive rule use the folder or drive set for the main rule. Click **Save rules** to apply them. The list is saved in your browser settings.

After you save, the copy to keep in each group is chosen again by the rules. A copy that you picked by hand in a group goes back to the rule. You can always pick another copy by hand after that.

The rules apply to exact duplicate groups (the **Duplicate groups** tab) and to the keeper shown in group buttons and previews. Near-identical files still suggest the largest file first.

## Exclusions

Click **Exclusions...** in step 1 to list folder names and file names to skip. One name or pattern per line. `*` matches any text and `?` matches one character. Matching ignores upper and lower case.

- **Folder names to skip** — for example `backups`, `OneDrive*`, `_quarantine`. A matched folder is skipped with all its subfolders.
- **File names to skip** — for example `Thumbs.db`, `*.tmp`, `~$*`. A matched file is not listed, compared, moved or copied.
- The list applies to **Scan**, **Merge folders**, **Sort files** and **Remove empty folders**. A folder name in the list is also never removed as empty.
- Built-in skips always stay on: `_quarantine`, `.git`, `node_modules`, `$RECYCLE.BIN`, `System Volume Information`. Top folders that you add in step 1 are always scanned.
- The list is saved in your browser settings. Click **Save exclusions**, then scan again to apply the changes.

## Preview in Compare

The Compare window shows preview thumbnails above the details table. Images show their picture. Videos show a frame at about 1 second and have a small player: press play or move the time bar to check more. Other files show the first part of a text file, or a hex look (bytes on the left, text on the right) for other files.

The preview is drawn by your browser from the local file, through `/api/media` (only image, video and audio extensions are served). The browser can show only formats it can play, for example MP4 with H.264 or WebM. If a format cannot be shown, the thumbnail says so; the attribute table still works.

## Safety checks

- **Keep at least one copy in each group** — ticked in step 1 by default. If a removal would remove every copy of a duplicate group, the app stops and shows the groups first. Click **Keep one copy** (nothing changes) or **Remove all copies anyway** (then confirm as usual).
- **A file changed after the scan** — before a removal the app compares the size and modified date of every file with what the scan saw. If a file changed, nothing is removed: the app lists the files and asks you to click **Scan again** or **Remove anyway**.
- **Your keep choices are remembered** — a copy you pick by hand with the radio button stays the KEEP copy for that group, also after a new scan or an app restart. The choice is saved with your settings.
- **Files and folders the scan could not read** — the scan does not stop. The summary shows how many were skipped, with the first paths.
- **Online only OneDrive and cloud files** — a file that is in OneDrive (or another cloud sync folder) but not downloaded to this computer is skipped. Reading it would make Windows download it first. The scan lists these files in the "could not read" list with the text **Online only (not downloaded)**. To include such a file in a scan, open it once in File Explorer or choose **Always keep on this device**.
- **Settings stay on this computer** — your folders, profiles, exclusions, keep rules and keep choices are saved in `.cache/settings.json` next to the app, and also in the browser. If the app starts on another port (for example because port 8765 is busy) or you clear browser data, the settings are still there.
- **Scan warning** — if a folder in step 1 is a whole drive (for example `C:\`), a network folder, or a Windows system folder, the app shows a warning first. Click **Scan anyway** to start the scan, or **Cancel**.

## Duplicate folders, empty files and theme

- **Duplicate folders...** (Duplicates tab) finds folders that hold files with the same names and the same content (identical bytes), for example two backups of a folder. Pick the folder to keep in each group, then click **Remove the other folders...**; the usual confirmation window shows the files and asks first. Found from the last scan.
- **Empty files...** (Duplicates tab) lists the 0 byte files the scan skipped. Tick files and click **Remove ticked...**; the usual confirmation window asks first.
- **Folder breakdown...** (Duplicates tab, after a scan) shows the folders with the most extra copies. The table lists each folder with the number of duplicate groups that have an extra copy in it, the number of extra copies, and the space you can free there. The folders are sorted by the space you can free, largest first. An extra copy is any copy except the copy to keep, per your keep rules. The list comes from the last scan and changes nothing on disk.
- **Light mode / Dark mode** — the button at the top right switches the theme. The app starts in dark mode. The results window uses the same theme.
- **Files read at once** — in step 1, choose how many files the scan compares at the same time: 1, 2, 4, 8 or Automatic (up to 8). A low number uses less disk and CPU.

## Compare two folders

Click **Compare two folders...** in the Duplicates tab after a scan. Pick folder A and folder B, then click **Compare**.

- Files are matched by their path inside each folder, for example `holiday\clip.mp4`. For each path the list shows **Same**, **Different content**, **Missing in B** or **Only in B**.
- The summary shows the file counts for both folders, so you can see at a glance if a backup folder B has every file of folder A.
- By default only the files that are not the same are shown. Tick **Show files that are the same** to list them too. The list shows up to 1000 rows.
- This window only reads the last scan. It moves, copies and deletes nothing.
- In the Duplicates tab, tick **Copies in 2+ folders only** to hide groups where every copy is in the same folder.

## Scheduled scan notification

- When a scheduled scan starts on a timer and finishes while a window is open, the app shows a small message with the counts: duplicate groups, extra copies and corrupted files. Click the message to open the summary.
- When the app runs in background mode with no window (for example after sign-in with the Startup shortcut) and a scheduled scan finishes, Windows shows a notification with the same counts. The summary is in the **Schedules** window and in `logs\summaries`.
- A scheduled scan still never moves, renames or deletes a file.

## Keyboard and screen reader

- Press **/** on the keyboard to jump to the search box of the open tab.
- Press **Enter** or **Space** on a duplicate group or near-identical group in the list to select it. Press the **Up** and **Down** arrow keys to move to another group.
- In the **All files** table, the duplicate group tables and the other tick tables (corrupted files, quarantine, Recycle Bin list), press the **Up** and **Down** arrow keys to move between rows, press **Space** to tick or untick the focused row, and press **Tab** to move on to the next field. The table is one stop in the Tab order, so Tab does not visit every row.
- Press **Esc** to close the column menu, and to close an open window (dialog).
- Buttons, inputs and lists have labels for screen readers, and the focused control has a visible outline.

## Windows test checklist

See [WINDOWS-CHECKLIST.md](WINDOWS-CHECKLIST.md) for a short list of checks to do by hand on Windows 11 after a new build.

## Export a report

After a scan, click **Export report** at the top right.

- **HTML report (.html)** — one file that opens in any browser: summary, duplicate groups, near-identical groups and the full file table. The kept copy of each group is marked.
- **CSV file (.csv)** — one table for Excel: `Section, Group, Keep, File name, Size (bytes), Size, Type, Length, Quality, Resolution, Codec, Bitrate, Date created, Date modified, Folder path, Full path, Note`. The Section column is `Summary`, `Duplicate group N`, `Near-identical group N` or `All files`.
- Tick what to include, pick the folder (Browse...) and the file name. The extension is added for you. If the name is in use, a number like ` (1)` is added. The app shows the full path of the saved file.

The report is a snapshot of the last scan. It does not change any file, and it is not updated when you remove files later.

## Progress bar and Stop

The progress bar shows the percentage complete on its right side (for example `42%`), next to the bar. The progress bar shows the steps too: above the bar, each step has a number. The step in work is blue, and finished steps get a tick. Scan steps: **1 Find files**, **2 Read details**, **3 Compare files**. Merge folders and Sort files steps: **1 Prepare**, **2 Copy files** (or **2 Move files**). When you confirm a Merge or Sort files, the tab shows a progress bar and a **Stop** button. The line under the bar starts with the percentage complete (for example "50% · Copying 8 of 16 files · about 2 min left"), then files done and data copied or moved. The scan progress line also starts with the percentage, then the time needed to complete. The **Found duplicates** window shows the scan percentage in its title, for example "Scanning 42%: 3 duplicate groups found so far". **Stop** ends the run before the next file, or right away during a copy: a part-copied file is removed, and the result window shows what was done and what was skipped. Files already moved or copied stay at their new path, and the log lists them. The same **Undo last action** button can move moved files back.

## Undo last action

Click **Undo last action** next to the Scan button. The app reads its log file (`logs/action-log.csv`), finds the last action that moved files, and shows a list first: old path, current path, size and a note for each file. Nothing changes until you click **Restore files**.

- Works for **quarantine** (Move other copies / Move selected to quarantine), **Merge folders** with Move, and **Sort files** with Move. Files go back to their old folders. Old folders that no longer exist are made again.
- A file is **skipped** if a file already exists at its old path, or if the moved file is gone. The list says why.
- **Copy** actions and **permanent delete** cannot be undone: a copy left the source in place, and a deleted file is gone. Files sent to the Recycle Bin are not restored by Undo; restore them from the Windows Recycle Bin instead.
- Click **Undo last action** again to go one action further back. Every undo is written to the log as `UNDO`.

### Action history

Click **History...** next to **Undo last action** to see every change the app made, newest first, from the app log (`logs/action-log.csv`).

- Each row shows the time, what happened, the number of files, the size, and a tag: **Can undo**, **Undone** or **Not undoable**.
- Only rows with **Can undo** have an **Undo this...** button: quarantine, merge with Move, and Sort files with Move. You can undo any of these rows, not only the last one.
- Click **Undo this...** to see the list first: old path, current path, size and a note for each file. Nothing changes until you click **Restore files**. A file is skipped if the old path already has a file, or if the moved file is gone.
- Copy actions, files sent to the Recycle Bin and permanent deletes are **Not undoable**. Use the **Recycle Bin...** window for files sent to the Recycle Bin.

## Logs

- `logs/action-log.csv` — every quarantine and delete action (in this folder, or next to the .exe in the app build).
- `logs/error.log` — an unexpected app error, if one happens. The app stays open and writes the details here.
- `TARGET/merge_log.csv` — every merge action (in the target folder).
- `.cache/last-scan.json` — the result of the last finished scan.
- `.cache/hash-cache.json` — file hashes and file details by path, size and modified time.
- `.cache/photo-cache.json` — image fingerprints (16 hex characters) for the Similar photos check, by path, size and modified time.
- `.cache/settings.json` — saved app settings: background scheduled scans, files read at once, and your page settings (folders, profiles, rules, keep choices, column widths).
- `.cache\updates\DuplicateFileFinderSetup.exe` — the last update downloaded with **Download and install update** (when it matched the SHA-256 in the update file).
- `.cache/recycle-bin.json` — the list of files the app sent to the Windows Recycle Bin.

## Notes

- The server listens on `127.0.0.1` only. Set `DEDUPER_PORT` to change the port (8765 is the default).
- The .exe opens the app window by default. Run it with `--no-open` to stop that.
- Metadata (length, resolution, codec, bitrate, pages, words) is read from the file bytes. Formats: MP4/MOV/M4A/M4V, MKV/WebM, AVI, MP3, WAV, FLAC, OGG/Opus, PNG, JPEG, GIF, BMP, WebP, PDF, DOCX/XLSX/PPTX, ODT/ODS/ODP, and text files. Unknown formats show `—`.
- Moving files between drives copies the data, so it takes time for large videos.
