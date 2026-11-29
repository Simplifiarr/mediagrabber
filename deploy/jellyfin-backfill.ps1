# =====================================================
# MediaGrabber - bring existing downloads into the Jellyfin layout
#
#   pwsh -File deploy\jellyfin-backfill.ps1            # dry run: shows what would change
#   pwsh -File deploy\jellyfin-backfill.ps1 -Apply     # do it
#
# Videos: <Channel>\<Year>\x.mp4  ->  <Channel>\Season <Year>\x.mp4 + x.nfo + x-thumb.*
#         plus tvshow.nfo / poster.jpg / fanart.jpg per channel.
# Music:  YouTube audio (files with a .info.json) -> <Artist>\<Album>\x.mp3, with
#         artist / album artist / album tags and cover art written into the file.
#         Tracks with a known number are named "NN - Title" (Simplifiarr's Artist\Album\NN - Title).
#         Files without a .info.json (e.g. Spotify downloads) keep their name; with -MusicTarget
#         they move along, keeping their Artist\Album folders.
#   -MusicTarget <dir>   move music into another library folder (e.g. your Music library)
# Folders are read from MediaGrabber's settings unless given. Nothing is overwritten.
# =====================================================
param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA "MediaGrabber"),
    [string]$YouTubeDir = "",
    [string]$MusicDir = "",
    # Move music into this folder instead of reorganizing it in place.
    [string]$MusicTarget = "",
    [switch]$Apply,
    [switch]$SkipVideos,
    [switch]$SkipMusic
)

$ErrorActionPreference = "Stop"
. (Join-Path (Split-Path -Parent $PSScriptRoot) "grab-jellyfin.ps1")

$settingsPath = Join-Path $DataDir ".mediagrabber\settings.json"
$settings = if (Test-Path -LiteralPath $settingsPath) { Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json } else { $null }
if (-not $YouTubeDir -and $settings) { $YouTubeDir = $settings.yt_base_path }
if (-not $MusicDir -and $settings) { $MusicDir = $settings.music_base_path }
if (-not $MusicTarget) { $MusicTarget = $MusicDir }
$YtDlp = (Get-Command yt-dlp -ErrorAction SilentlyContinue).Source
$Ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
$mode = if ($Apply) { "APPLY" } else { "DRY RUN" }
Write-Host "==> Jellyfin backfill ($mode)" -ForegroundColor Cyan

function Move-Sidecar([string]$From, [string]$To) {
    if ((Test-Path -LiteralPath $From) -and -not (Test-Path -LiteralPath $To)) {
        Move-Item -LiteralPath $From -Destination $To
        Reset-InheritedAcl $To
    }
}

function Remove-EmptyFolders([string]$Root) {
    Get-ChildItem -LiteralPath $Root -Directory -Recurse | Sort-Object { $_.FullName.Length } -Descending | ForEach-Object {
        if (-not (Get-ChildItem -LiteralPath $_.FullName -Force | Select-Object -First 1)) { Remove-Item -LiteralPath $_.FullName }
    }
}

# ---------- Videos ----------
if (-not $SkipVideos -and $YouTubeDir -and (Test-Path -LiteralPath $YouTubeDir)) {
    Write-Host "==> Videos in $YouTubeDir" -ForegroundColor Cyan
    $done = 0; $skipped = 0; $noInfo = 0; $shows = @{}
    foreach ($f in Get-ChildItem -LiteralPath $YouTubeDir -Recurse -File | Where-Object { @(".mp4", ".mkv", ".webm") -contains $_.Extension.ToLower() }) {
        $bn = [IO.Path]::GetFileNameWithoutExtension($f.Name)
        $info = Read-InfoJson (Join-Path $f.DirectoryName "$bn.info.json")
        if (-not $info) { $noInfo++; continue }
        $dest = Get-VideoFolder $info $YouTubeDir
        $target = Join-Path $dest $f.Name
        $nfo = Join-Path $dest "$bn.nfo"
        if ((Test-Path -LiteralPath $nfo) -and ($f.DirectoryName -eq $dest)) { $skipped++; continue }
        if (($f.FullName -ne $target) -and (Test-Path -LiteralPath $target)) { Write-Host "    exists, skipped: $target" -ForegroundColor Yellow; $skipped++; continue }
        $done++
        $shows[(Split-Path -Parent $dest)] = $info
        if (-not $Apply) { continue }
        New-Item -ItemType Directory -Force -Path $dest | Out-Null
        if ($f.FullName -ne $target) { Move-Item -LiteralPath $f.FullName -Destination $target }
        Reset-InheritedAcl $target
        Move-Sidecar (Join-Path $f.DirectoryName "$bn.info.json") (Join-Path $dest "$bn.info.json")
        foreach ($ext in ".jpg", ".webp", ".png", ".jpeg") {
            Move-Sidecar (Join-Path $f.DirectoryName "$bn$ext") (Join-Path $dest "$bn-thumb$ext")
        }
        Write-EpisodeNfo $info $nfo
    }
    if ($Apply) {
        foreach ($showDir in $shows.Keys) { Write-ShowMetadata $shows[$showDir] $showDir $YtDlp | Out-Host }
        Remove-EmptyFolders $YouTubeDir
    }
    Write-Host "    videos to update: $done, already done/skipped: $skipped, no .info.json: $noInfo, channels: $($shows.Count)"
}

# ---------- Music ----------
if (-not $SkipMusic -and $MusicDir -and (Test-Path -LiteralPath $MusicDir)) {
    Write-Host "==> Music in $MusicDir" -ForegroundColor Cyan
    if ($MusicTarget -ne $MusicDir) { Write-Host "    moving into $MusicTarget" -ForegroundColor Cyan }
    $sourceDirs = @{}
    if (-not $Ffmpeg) { throw "ffmpeg not found; it is needed to write music tags." }
    $done = 0; $skipped = 0; $folders = @{}
    foreach ($f in Get-ChildItem -LiteralPath $MusicDir -Recurse -File | Where-Object { @(".mp3", ".m4a", ".opus", ".flac") -contains $_.Extension.ToLower() }) {
        $bn = [IO.Path]::GetFileNameWithoutExtension($f.Name)
        $infoPath = Join-Path $f.DirectoryName "$bn.info.json"
        $info = Read-InfoJson $infoPath
        if (-not $info) {
            # Not a MediaGrabber YouTube download (e.g. Spotify): keep its name and folders,
            # and only move it when a different target folder was given.
            if ($MusicTarget -eq $MusicDir) { continue }
            $rel = $f.FullName.Substring((Resolve-Path -LiteralPath $MusicDir).Path.TrimEnd("\\").Length).TrimStart("\\")
            # Older Spotify downloads were named "Title.{ext}.mp3"; drop the stray ".{ext}".
            $rel = $rel -replace "\.\{ext\}(?=\.[^.\\]+$)", ""
            $target = Join-Path $MusicTarget $rel
            if (Test-Path -LiteralPath $target) { Write-Host "    exists, skipped: $target" -ForegroundColor Yellow; $skipped++; continue }
            $done++
            $folders[(Split-Path -Parent $target)] = 1
            if ($Apply) {
                New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
                Move-Item -LiteralPath $f.FullName -Destination $target
                Reset-InheritedAcl $target
                $sourceDirs[$f.DirectoryName] = 1
            }
            continue
        }
        $dest = Get-MusicFolder $info $MusicTarget
        $newBase = $bn
        if ($info.track_number) { $newBase = ConvertTo-SafeName ("{0:D2} - {1}" -f [int]$info.track_number, (Get-CleanTitle $info)) $bn }
        $target = Join-Path $dest ($newBase + $f.Extension)
        if ($f.FullName -eq $target) { $skipped++; continue }
        if (Test-Path -LiteralPath $target) { Write-Host "    exists, skipped: $target" -ForegroundColor Yellow; $skipped++; continue }
        $done++
        $folders[$dest] = 1
        if (-not $Apply) { continue }

        $artist = (Get-FirstValue $info @("artist", "creator", "channel", "uploader")) -replace '\s+-\s+Topic$', ''
        $albumArtist = Get-MusicArtist $info
        $album = Get-FirstValue $info @("album", "track", "title")
        $title = Get-FirstValue $info @("track", "title")
        $cover = $null
        $sharedCover = $false
        foreach ($ext in ".jpg", ".webp", ".png", ".jpeg") { $c = Join-Path $f.DirectoryName "$bn$ext"; if (Test-Path -LiteralPath $c) { $cover = $c; break } }
        if (-not $cover) {
            # Already-organized albums keep one cover.* per folder, shared by its tracks.
            foreach ($ext in ".jpg", ".webp", ".png", ".jpeg") { $c = Join-Path $f.DirectoryName "cover$ext"; if (Test-Path -LiteralPath $c) { $cover = $c; $sharedCover = $true; break } }
        }
        $sourceDirs[$f.DirectoryName] = 1

        New-Item -ItemType Directory -Force -Path $dest | Out-Null
        $tmpOut = Join-Path $dest "$bn.tagging$($f.Extension)"
        $ff = @("-hide_banner", "-loglevel", "error", "-y", "-i", $f.FullName)
        if ($cover -and $f.Extension -eq ".mp3") {
            $ff += @("-i", $cover, "-map", "0:a", "-map", "1:v", "-c:a", "copy", "-c:v", "mjpeg", "-disposition:v", "attached_pic", "-id3v2_version", "3")
        } else {
            $ff += @("-map", "0", "-c", "copy")
        }
        $ff += @("-metadata", "artist=$artist", "-metadata", "album_artist=$albumArtist", "-metadata", "album=$album", "-metadata", "title=$title")
        if ($info.track_number) { $ff += @("-metadata", "track=$([int]$info.track_number)") }
        $ff += $tmpOut
        & $Ffmpeg @ff
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tmpOut)) {
            Write-Host "    ffmpeg failed, left as is: $($f.FullName)" -ForegroundColor Red
            if (Test-Path -LiteralPath $tmpOut) { Remove-Item -LiteralPath $tmpOut }
            continue
        }
        Move-Item -LiteralPath $tmpOut -Destination $target
        Reset-InheritedAcl $target
        Remove-Item -LiteralPath $f.FullName
        Move-Sidecar $infoPath (Join-Path $dest "$newBase.info.json")
        if ($cover) {
            $coverDest = Join-Path $dest ("cover" + [IO.Path]::GetExtension($cover))
            if ($sharedCover) {
                if (-not (Test-Path -LiteralPath $coverDest)) { Copy-Item -LiteralPath $cover -Destination $coverDest; Reset-InheritedAcl $coverDest }
            } elseif (Test-Path -LiteralPath $coverDest) { Remove-Item -LiteralPath $cover } else { Move-Item -LiteralPath $cover -Destination $coverDest; Reset-InheritedAcl $coverDest }
        }
    }
    if ($Apply) {
        # A source folder whose tracks all moved keeps only its shared cover; remove it.
        foreach ($dir in $sourceDirs.Keys) {
            if (-not (Test-Path -LiteralPath $dir)) { continue }
            $media = Get-ChildItem -LiteralPath $dir -File | Where-Object { @(".mp3", ".m4a", ".opus", ".flac") -contains $_.Extension.ToLower() }
            if (-not $media) {
                Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.BaseName -eq "cover" } | Remove-Item -Force
            }
        }
        Remove-EmptyFolders $MusicDir
    }
    Write-Host "    tracks to update: $done, already done/skipped: $skipped, album folders: $($folders.Count)"
}

if (-not $Apply) { Write-Host "==> Dry run only. Add -Apply to make these changes." -ForegroundColor Yellow }
