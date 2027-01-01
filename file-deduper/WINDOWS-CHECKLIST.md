# Windows test checklist

Do these checks by hand on Windows 11 after a new build (about 15 minutes).
Tick each line when it works.

## Start
- [ ] Run `dist\DuplicateFileFinderSetup.exe` and install. Settings > Apps > Installed apps shows version **1.6.14**. Start the app from the Desktop shortcut.
- [ ] The installer made the Desktop shortcut, the **Send to** shortcut, the **Find duplicates with Duplicate File Finder** folder menu entry and the **Duplicate File Finder Background** shortcut in the Startup folder.
- [ ] The app window opens and shows the dark theme. Click **Light mode**: colors turn light; click **Dark mode**: colors turn dark again.
- [ ] Close and start the app again. The theme you picked is still used.
- [ ] Start the app (also try background mode with no window), then run `dist\DuplicateFileFinderSetup.exe` again. The installer closes the running app and copies the new files. Start the app: it opens and your settings are still there.
- [ ] Make a `_quarantine` folder with a test file inside `%LOCALAPPDATA%\Programs\DuplicateFileFinder`. Uninstall the app and tick **Also remove logs, settings and quarantine files in the app folder**. The warning shows. Click **Cancel**: the app is removed and the `_quarantine` folder, `logs` and `.cache` still exist.
- [ ] Install again, then uninstall with the box unticked: the app is removed and `logs` and `.cache` are still in the app folder.

## Settings on the server
- [ ] Add a folder and a profile. Close the app. Start `DuplicateFileFinder.exe` again: the folder and profile are still there.
- [ ] Block port 8765 with another program (or set `DEDUPER_PORT=8765` conflict), start the app on another port, and open it. Your folder list, profiles, keep rules and theme are still there. Check `.cache\settings.json` holds them.
- [ ] Clear the browser data for `localhost` and start the app again. Your settings still load.

## Scan
- [ ] Add a folder with duplicate files (make one copy of a file first). Click **Scan for duplicates**. The groups show. A first scan shows no change line.
- [ ] In that folder, delete the copy of one file and make two copies of a new file. Click **Scan again**. Under the last-scan line, the change line shows 1 new duplicate group, 1 duplicate group gone and the change in the space you can free. Click **Scan again** with no file changes: the line says **no change**.
- [ ] Step 1: set **Files read at once** to 1, scan again, then set 8, scan again. Both scans finish. Start the app again: the value is still there.
- [ ] Make a 0 byte file in a scanned folder and scan again. The summary shows the empty file count.
- [ ] Make a folder you cannot open (for example with a deny permission on a test folder) and scan. The scan finishes and the summary lists the folder.
- [ ] Add `C:\` in step 1 and click **Scan for duplicates**. The scan warning shows. Click **Cancel**: no scan starts. Add a normal folder again.
- [ ] On a computer with OneDrive files set to **Free up space** (online only): scan the OneDrive folder. The scan finishes without downloading the files, and the summary lists them as **Online only (not downloaded)**.
- [ ] Scan a folder with very many duplicate groups (for example 1,000 copies of one file). While the scan runs, the results window and the app window stay clickable, and the progress and group count keep moving. When a list is cut, the note says how many rows show. The scan counts and the saved result are complete.

## Safety
- [ ] On a folder with many duplicates, start a scan. While the scan is still running, tick a file in the live results (or in the All files tab) and remove it. When the scan finishes, the removed file is not in any group, and it is still gone after you start the app again.
- [ ] With **Always keep at least one copy in each group** ticked, tick every copy of one group and click **Remove ticked**. The "every copy" window shows. Click **Keep one copy**: nothing is removed.
- [ ] Do it again and click **Remove all copies anyway**: the confirm window shows, and after you confirm the files go to quarantine.
- [ ] Start a scan, then change a duplicate file (edit and save it). Tick the old entry and remove it. The "files changed" window shows and nothing is removed. Click **Scan again**: the scan runs. Do it again and click **Remove anyway**: the file is removed.
- [ ] In a group, pick a different copy with the radio button. Scan again: the same copy is still KEEP.

## Remove, folders, empty files
- [ ] In the confirm window pick **Move to another folder**, choose a folder, click **Move files**. The files are in that folder and keep their modified date.
- [ ] Duplicates tab, **Duplicate folders...**: copy one folder, scan the parent, click **Duplicate folders...**. The two folders show. Keep one, click **Remove the other folders...**, confirm. The other folder's files are removed.
- [ ] Duplicates tab, **Empty files...**: tick the 0 byte file, click **Remove ticked...**, confirm. The file is removed.
- [ ] Duplicates tab, **Folder breakdown...**: after a scan with copies in two folders, the table lists the folders, their duplicate groups, extra copies and space you can free, largest space first. Close the window; nothing changes.
- [ ] Open Compare on two text files. Each shows the first text lines. Compare two other files (for example two zip files): each shows a hex look.

## Compare two folders, filters, similar photos
- [ ] Scan two folders A and B where A has one file that B does not have, and one file with different content. Duplicates tab, **Compare two folders...**, pick A and B, click **Compare**. The summary and list show **Missing in B** and **Different content**. Tick **Show files that are the same**: matching files show as **Same**.
- [ ] In the Duplicates tab tick **Copies in 2+ folders only**: groups with every copy in one folder are hidden. Untick it: they come back.
- [ ] In the Near-identical tab click **Similar photos...** on a folder with a photo and a smaller resized copy of it. The pair shows with thumbnails. Tick one and click **Remove ticked...**: the confirm window shows.
- [ ] Click **Similar photos...** again at once: the check is quick, the info line says that saved fingerprints were used, and `.cache\photo-cache.json` exists next to the app.

## Quarantine auto-clean
- [ ] In **Quarantine...**, set **Delete files older than** to 1 day and click **Clean now...**. The confirm question shows. Click OK: old quarantined files are deleted and the list updates.

## Scheduled scans and notifications
- [ ] Add a schedule and click **Run now**. When it finishes, the message shows the counts; click it to see the summary.
- [ ] Tick **Keep scheduled scans running after I close the app window**, close the app window and wait for the schedule (or add a schedule for every 15 minutes). A Windows notification shows when the scan finishes. Start the app again: the summary is in **Schedules**.
- [ ] With the app window open, wait for a background run to finish: a message in the app shows the counts and opens the summary when clicked.

## Update install
- [ ] Click **Check for updates**. If the newest `version.json` has a matching `sha256`, **Download and install update** shows. Click it with internet on: the app downloads the setup, closes, and the installer opens.
- [ ] Change the `sha256` in a test update file, set `DEDUPER_UPDATE_URL` to it, and click **Download and install update**: the app shows a hash error and installs nothing.

## Keyboard and screen reader
- [ ] Tab through the top bar and buttons: the focused control has a visible outline.
- [ ] Click a duplicate group, then press **/**. The cursor is in the search box.
- [ ] Press **Esc** to close an open window.

## Finish
- [ ] Results window (**Found duplicates** during a scan) uses the same theme as the app window.
- [ ] **Self-check** shows OK on every line.
- [ ] **Repair shortcuts** still works after moving the app folder (Windows, installed or .exe build).
