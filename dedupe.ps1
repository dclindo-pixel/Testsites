<#
.SYNOPSIS
    Finds duplicate files by content hash and MOVES the extras into a separate folder.
    Nothing is ever deleted.

.DESCRIPTION
    - Duplicates = identical content (SHA256). Names and dates are ignored for matching.
    - In each duplicate group, the NEWEST file (by LastWriteTime) stays where it is.
      Ties are broken by shortest path, then alphabetically.
    - Every other copy is moved into the duplicates folder, keeping its original
      folder structure so you can see where it came from.
    - A CSV log records every move, so you can undo everything with -RestoreFromLog.
    - Files are only hashed if another file has the exact same size (big speedup).

.EXAMPLE
    # Preview only - moves nothing
    .\Move-Duplicates.ps1 -SourcePath "D:\" -DryRun

.EXAMPLE
    # Do it for real
    .\Move-Duplicates.ps1 -SourcePath "D:\"

.EXAMPLE
    # Undo a previous run
    .\Move-Duplicates.ps1 -RestoreFromLog "D:\_Duplicates_20261204_101500\move_log.csv"
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Dedupe')]
    [string]$SourcePath,

    # Where duplicates go. Default: a timestamped folder inside SourcePath
    # (same drive = instant moves, no copying).
    [Parameter(ParameterSetName = 'Dedupe')]
    [string]$DuplicateFolder,

    # Ignore files smaller than this (default 1 byte skips empty files, which are all "identical")
    [Parameter(ParameterSetName = 'Dedupe')]
    [long]$MinSizeBytes = 1,

    # Show what WOULD happen without moving anything
    [Parameter(ParameterSetName = 'Dedupe')]
    [switch]$DryRun,

    [Parameter(Mandatory = $true, ParameterSetName = 'Restore')]
    [string]$RestoreFromLog
)

$ErrorActionPreference = 'Continue'

# ---------------------------------------------------------------- RESTORE MODE
if ($PSCmdlet.ParameterSetName -eq 'Restore') {
    if (-not (Test-Path -LiteralPath $RestoreFromLog)) { throw "Log not found: $RestoreFromLog" }
    $rows = Import-Csv -LiteralPath $RestoreFromLog | Where-Object { $_.Status -eq 'Moved' }
    $i = 0
    foreach ($row in $rows) {
        $i++
        Write-Progress -Activity 'Restoring files' -Status "$i of $($rows.Count)" -PercentComplete (($i / $rows.Count) * 100)
        if (-not (Test-Path -LiteralPath $row.MovedTo)) { Write-Warning "Missing, skipped: $($row.MovedTo)"; continue }
        if (Test-Path -LiteralPath $row.OriginalPath)   { Write-Warning "Original location occupied, skipped: $($row.OriginalPath)"; continue }
        $dir = Split-Path -Parent $row.OriginalPath
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        try { Move-Item -LiteralPath $row.MovedTo -Destination $row.OriginalPath -ErrorAction Stop }
        catch { Write-Warning "Failed to restore $($row.MovedTo): $($_.Exception.Message)" }
    }
    Write-Progress -Activity 'Restoring files' -Completed
    Write-Host "Restore finished." -ForegroundColor Green
    return
}

# ---------------------------------------------------------------- DEDUPE MODE
if (-not (Test-Path -LiteralPath $SourcePath -PathType Container)) { throw "Folder not found: $SourcePath" }
$root = (Resolve-Path -LiteralPath $SourcePath).ProviderPath.TrimEnd('\')

if (-not $DuplicateFolder) {
    $DuplicateFolder = Join-Path $root ("_Duplicates_{0:yyyyMMdd_HHmmss}" -f (Get-Date))
}
$dupRoot = $DuplicateFolder.TrimEnd('\')
$logPath = Join-Path $dupRoot 'move_log.csv'

Write-Host "Scanning: $root" -ForegroundColor Cyan
if ($DryRun) { Write-Host "DRY RUN - nothing will be moved." -ForegroundColor Yellow }

# Folders we never touch (system stuff, and any previous duplicate folders)
$skipPattern = '\\(\$RECYCLE\.BIN|System Volume Information|_Duplicates_[^\\]*)(\\|$)'

# 1) Collect files
$files = Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue |
    Where-Object {
        $_.Length -ge $MinSizeBytes -and
        -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
        $_.FullName -notmatch $skipPattern -and
        -not $_.FullName.StartsWith($dupRoot + '\', [StringComparison]::OrdinalIgnoreCase)
    }
Write-Host ("Found {0:N0} files." -f @($files).Count)

# 2) Only files sharing a size can possibly be duplicates
$sizeGroups = $files | Group-Object Length | Where-Object { $_.Count -gt 1 }
$candidates = @($sizeGroups | ForEach-Object { $_.Group })
Write-Host ("{0:N0} files share a size with another file; hashing those..." -f $candidates.Count)

# 3) Hash candidates
$hashed = New-Object System.Collections.Generic.List[object]
$n = 0
foreach ($f in $candidates) {
    $n++
    if ($n % 25 -eq 0 -or $n -eq $candidates.Count) {
        Write-Progress -Activity 'Hashing files' -Status "$n of $($candidates.Count)" -PercentComplete (($n / $candidates.Count) * 100)
    }
    try {
        $h = Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256 -ErrorAction Stop
        $hashed.Add([pscustomobject]@{ Hash = $h.Hash; File = $f })
    }
    catch { Write-Warning "Could not read (skipped): $($f.FullName)" }
}
Write-Progress -Activity 'Hashing files' -Completed

# 4) Group by hash; keep newest, move the rest
$dupGroups = $hashed | Group-Object Hash | Where-Object { $_.Count -gt 1 }
Write-Host ("{0:N0} sets of duplicates found." -f @($dupGroups).Count) -ForegroundColor Cyan

$log = New-Object System.Collections.Generic.List[object]
$bytesFreed = 0L
$moveCount = 0

foreach ($g in $dupGroups) {
    $ordered = $g.Group | Sort-Object `
        @{ Expression = { $_.File.LastWriteTime }; Descending = $true }, `
        @{ Expression = { $_.File.FullName.Length }; Descending = $false }, `
        @{ Expression = { $_.File.FullName }; Descending = $false }

    $keeper = $ordered[0].File
    foreach ($item in $ordered | Select-Object -Skip 1) {
        $f = $item.File
        $relative = $f.FullName.Substring($root.Length).TrimStart('\')
        $dest = Join-Path $dupRoot $relative

        # Avoid overwriting anything already in the duplicates folder
        if (Test-Path -LiteralPath $dest) {
            $base = [IO.Path]::GetFileNameWithoutExtension($dest)
            $ext  = [IO.Path]::GetExtension($dest)
            $dir  = Split-Path -Parent $dest
            $k = 1
            do { $dest = Join-Path $dir ("{0} ({1}){2}" -f $base, $k, $ext); $k++ } while (Test-Path -LiteralPath $dest)
        }

        $status = 'DryRun'
        if (-not $DryRun) {
            try {
                $destDir = Split-Path -Parent $dest
                if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
                Move-Item -LiteralPath $f.FullName -Destination $dest -ErrorAction Stop
                $status = 'Moved'
            }
            catch {
                $status = 'Failed: ' + $_.Exception.Message
                Write-Warning "Could not move $($f.FullName): $($_.Exception.Message)"
            }
        }

        if ($status -eq 'Moved' -or $status -eq 'DryRun') { $bytesFreed += $f.Length; $moveCount++ }

        $log.Add([pscustomobject]@{
            Status       = $status
            Hash         = $item.Hash
            SizeBytes    = $f.Length
            Modified     = $f.LastWriteTime
            OriginalPath = $f.FullName
            MovedTo      = $dest
            KeptFile     = $keeper.FullName
        })
    }
}

# 5) Write log
if ($log.Count -gt 0) {
    if ($DryRun) { $logPath = Join-Path $root ("dedupe_dryrun_{0:yyyyMMdd_HHmmss}.csv" -f (Get-Date)) }
    elseif (-not (Test-Path -LiteralPath $dupRoot)) { New-Item -ItemType Directory -Path $dupRoot -Force | Out-Null }
    $log | Export-Csv -LiteralPath $logPath -NoTypeInformation -Encoding UTF8
}

# 6) Summary
Write-Host ""
Write-Host "================ SUMMARY ================" -ForegroundColor Green
Write-Host ("Duplicate sets:        {0:N0}" -f @($dupGroups).Count)
Write-Host ("Files {1}:        {0:N0}" -f $moveCount, $(if ($DryRun) { 'to move' } else { 'moved ' }))
Write-Host ("Space {0}: {1:N2} GB" -f $(if ($DryRun) { 'to reclaim' } else { 'reclaimable' }), ($bytesFreed / 1GB))
if ($log.Count -gt 0) { Write-Host "Log: $logPath" }
if (-not $DryRun -and $moveCount -gt 0) {
    Write-Host "Duplicates folder: $dupRoot"
    Write-Host "Undo with: .\Move-Duplicates.ps1 -RestoreFromLog `"$logPath`""
}
