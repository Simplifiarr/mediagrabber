# =====================================================
# MediaGrabber v2.1 - Windows 10 / 11 Grab Wrapper (PowerShell)
# =====================================================
param(
    [Parameter(Position = 0)]
    [string]$Url = ""
)

$ErrorActionPreference = "Continue"

# Talk UTF-8 with MediaGrabber and with the Python tools. Without this, output goes out in
# the console code page and names like "Sigur Rós" or "Bláþráður" reach the server garbled
# ("R?s", "Bl?_r?dur"), so the saved file path is wrong.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

if (-not $Url) {
    Write-Output "[$(Get-Date -Format 'HH:mm:ss')] No URL provided."
    exit 1
}

$CleanUrl = ($Url -replace '[\r\n\t\s]', '')
$ConfigDir = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE ".mediagrabber" } else { Join-Path $env:LOCALAPPDATA "MediaGrabber\.mediagrabber" }
$ArchiveFile = Join-Path $ConfigDir "archive.txt"

$YtDir = if ($env:GRAB_YT_DIR) { $env:GRAB_YT_DIR } else { Join-Path ([Environment]::GetFolderPath("MyVideos")) "MediaGrabber" }
$MusicDir = if ($env:GRAB_MUSIC_DIR) { $env:GRAB_MUSIC_DIR } else { Join-Path ([Environment]::GetFolderPath("MyMusic")) "MediaGrabber" }
$GalleryDir = if ($env:GRAB_GALLERY_DIR) { $env:GRAB_GALLERY_DIR } else { Join-Path ([Environment]::GetFolderPath("MyPictures")) "MediaGrabber" }
$CookiesYoutube = if ($env:GRAB_COOKIES_YOUTUBE) { $env:GRAB_COOKIES_YOUTUBE } else { "" }
$CookiesGallery = if ($env:GRAB_COOKIES_GALLERY) { $env:GRAB_COOKIES_GALLERY } else { "" }
$TempDir = if ($env:GRAB_OUTPUT_DIR) { $env:GRAB_OUTPUT_DIR } else { Join-Path ([System.IO.Path]::GetTempPath()) "mediagrabber\$PID" }

New-Item -ItemType Directory -Force -Path $ConfigDir, $YtDir, $MusicDir, $GalleryDir, $TempDir | Out-Null
if (-not (Test-Path $ArchiveFile)) {
    New-Item -ItemType File -Force -Path $ArchiveFile | Out-Null
}

function Write-GrabLog {
    param([string]$Message)
    Write-Output "[$(Get-Date -Format 'HH:mm:ss')] $Message"
}

. (Join-Path $PSScriptRoot "grab-jellyfin.ps1")

function Resolve-GrabTool {
    param([string]$Name)
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = New-Object System.Collections.Generic.List[string]
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\$Name.exe"))
        Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA "Programs\Python\Python*\Scripts\$Name.exe") -ErrorAction SilentlyContinue | ForEach-Object { $candidates.Add($_.FullName) }
        Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages\Gyan.FFmpeg*\*\bin\$Name.exe") -ErrorAction SilentlyContinue | ForEach-Object { $candidates.Add($_.FullName) }
    }
    if ($env:APPDATA) {
        $candidates.Add((Join-Path $env:APPDATA "Python\Scripts\$Name.exe"))
        Get-ChildItem -Path (Join-Path $env:APPDATA "Python\Python*\Scripts\$Name.exe") -ErrorAction SilentlyContinue | ForEach-Object { $candidates.Add($_.FullName) }
    }
    if ($env:ProgramData) { $candidates.Add((Join-Path $env:ProgramData "chocolatey\bin\$Name.exe")) }
    if ($env:USERPROFILE) { $candidates.Add((Join-Path $env:USERPROFILE "scoop\shims\$Name.exe")) }
    $candidates.Add("C:\ffmpeg\bin\$Name.exe")
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    return $null
}

$FfmpegBin = Resolve-GrabTool "ffmpeg"
if ($FfmpegBin) {
    $FfmpegDir = Split-Path -Parent $FfmpegBin
    if ($FfmpegDir -and ($env:PATH -notlike "*$FfmpegDir*")) {
        $env:PATH = "$FfmpegDir;$env:PATH"
    }
}

$YtDlp = Resolve-GrabTool "yt-dlp"
$SpotDl = Resolve-GrabTool "spotdl"
$GalleryDl = Resolve-GrabTool "gallery-dl"
$DenoBin = Resolve-GrabTool "deno"

$Engine = "YOUTUBE"
if ($CleanUrl -imatch "spotify\.com") {
    $Engine = "SPOTIFY"
} elseif ($CleanUrl -imatch "music\.youtube\.com") {
    $Engine = "YT MUSIC"
} elseif ($CleanUrl -imatch "instagram\.com|tiktok\.com|twitter\.com|x\.com|reddit\.com|pinterest\.com") {
    $Engine = "GALLERY"
}

Write-GrabLog "Engine → $Engine"
Write-GrabLog "URL → $CleanUrl"

$VideoRes = if ($env:GRAB_VIDEO_RES) { $env:GRAB_VIDEO_RES } else { "1080" }
$AudioFormat = if ($env:GRAB_AUDIO_FORMAT) { $env:GRAB_AUDIO_FORMAT } else { "mp3" }
$AudioBitrate = if ($env:GRAB_AUDIO_BITRATE) { $env:GRAB_AUDIO_BITRATE } else { "320k" }
$Container = if ($env:GRAB_CONTAINER) { $env:GRAB_CONTAINER } else { "mp4" }
$GenerateLrc = ($env:GRAB_GENERATE_LRC -eq "true")
$AudioOnly = ($env:GRAB_AUDIO_ONLY -eq "true") -or ($Engine -eq "YT MUSIC")
# Library tag chosen in MediaGrabber (movies, tv, youtube, music_videos, music, audiobooks, podcasts).
$Tag = if ($env:GRAB_TAG) { $env:GRAB_TAG.ToLowerInvariant() } else { "" }
$EmbedSubs = ($env:GRAB_EMBED_SUBS -eq "true")
$SponsorBlock = ($env:GRAB_SPONSORBLOCK -eq "true")
$AllowPlaylist = ($env:GRAB_PLAYLIST -eq "true")
$FolderStructure = if ($env:GRAB_FOLDER_STRUCTURE) { $env:GRAB_FOLDER_STRUCTURE } else { "default" }
$RateLimit = if ($env:GRAB_RATE_LIMIT -and ($env:GRAB_RATE_LIMIT.Trim() -match '^\d+(?:\.\d+)?[kKmMgG]?$')) { $env:GRAB_RATE_LIMIT.Trim() } else { "" }

function Get-SafeRelTemplate {
    param([string]$Raw, [string]$Fallback)
    if (-not $Raw) { return $Fallback }
    $clean = ($Raw -replace '[\r\n\x00`$;|&><"'']', '') -replace '\.\.', ''
    $clean = $clean.TrimStart('/', '\')
    if (-not $clean) { return $Fallback }
    return $clean
}

$YtTemplate = Get-SafeRelTemplate $env:GRAB_YT_TEMPLATE "%(title).150s.%(ext)s"
$MusicTemplate = Get-SafeRelTemplate $env:GRAB_MUSIC_TEMPLATE "{album-artist}/{album}/{track-number} - {title}.{ext}"
$GalleryTemplate = Get-SafeRelTemplate $env:GRAB_GALLERY_TEMPLATE "%(title).100s-%(id)s.%(ext)s"

Write-GrabLog "Video max: ${VideoRes}p, Audio: $AudioFormat ($AudioBitrate), Container: $Container, Audio-Only: $AudioOnly, Subtitles: $EmbedSubs, SponsorBlock: $SponsorBlock, Playlist: $AllowPlaylist$(if ($RateLimit) { ", Limit: $RateLimit" })"

# ---------- SPOTIFY PIPELINE ----------
if ($Engine -eq "SPOTIFY") {
    if (-not $SpotDl) {
        Write-GrabLog "ERROR: spotdl not found in PATH."
        exit 1
    }
    # spotdl calls the extension {output-ext}; a plain {ext} would end up in the file name.
    # Download into this job's own temp folder, then move into the library (below), so the
    # job reports exactly the files it downloaded even when several jobs run at once.
    $OutTemplate = Join-Path $TempDir (($MusicTemplate -replace '\{ext\}', '{output-ext}') -replace '/', '\')
    $ArgsList = @($CleanUrl, "--output", $OutTemplate, "--format", $AudioFormat, "--simple-tui", "--max-retries", "5")
    if ($AudioFormat -eq "mp3") { $ArgsList += @("--bitrate", $AudioBitrate) }
    if ($GenerateLrc) { $ArgsList += "--generate-lrc" }
    if ($env:GRAB_EXTRA_SPOTIFY) { $ArgsList += ($env:GRAB_EXTRA_SPOTIFY -split '\s+' | Where-Object { $_ }) }

    Write-GrabLog "Running spotdl..."
    & $SpotDl @ArgsList 2>&1 | ForEach-Object {
        $line = "$_"
        Write-Output $line
        if ($line -match 'Downloading\s+track\s+(\d+)\s+of\s+(\d+)') {
            $d = [int]$Matches[1]; $t = [int]$Matches[2]
            if ($t -gt 0) {
                $pct = [int][Math]::Round(($d * 100) / $t)
                Write-GrabLog "PROGRESS: $d/$t ($pct%)"
            }
        }
    }
    $ExitCode = $LASTEXITCODE

    # Move what this job downloaded from its temp folder into the library, keeping the
    # Artist\Album\... folders from the template. A track already in the library is kept
    # as it is (never overwritten) and reported as the job's file.
    $TempFull = (Resolve-Path -LiteralPath $TempDir).Path.TrimEnd('\')
    $SpMoved = 0
    $SpFailed = 0
    $SpFiles = @(Get-ChildItem -LiteralPath $TempDir -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { @(".mp3", ".flac", ".m4a", ".opus", ".ogg", ".wav", ".lrc") -contains $_.Extension.ToLowerInvariant() } |
        Sort-Object LastWriteTime)
    foreach ($SpFile in $SpFiles) {
        try {
            $Rel = $SpFile.FullName.Substring($TempFull.Length).TrimStart('\')
            $Dest = Join-Path $MusicDir $Rel
            $IsAudio = $SpFile.Extension.ToLowerInvariant() -ne ".lrc"
            New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Dest) | Out-Null
            if (Test-Path -LiteralPath $Dest) {
                Remove-Item -LiteralPath $SpFile.FullName -Force
                if ($IsAudio) { Write-GrabLog "Already in your library, kept: $Dest" }
            } else {
                Move-Item -LiteralPath $SpFile.FullName -Destination $Dest -ErrorAction Stop
                Reset-InheritedAcl $Dest
            }
            if ($IsAudio) {
                $SpMoved++
                Write-GrabLog "FINAL_FILE: $Dest"
            }
        } catch {
            $SpFailed++
            Write-GrabLog "ERROR: could not move $($SpFile.Name) to the library: $($_.Exception.Message)"
        }
    }
    if ($SpFailed -gt 0) {
        Write-GrabLog "MOVE_FAILED: $SpFailed file(s) were left in $TempDir"
        exit 1
    }
    if ($SpMoved -gt 0) { exit 0 }
    exit $ExitCode
}

# ---------- GALLERY PIPELINE ----------
if ($Engine -eq "GALLERY") {
    if (-not $GalleryDl) {
        Write-GrabLog "ERROR: gallery-dl not found in PATH."
        exit 1
    }
    Push-Location $TempDir
    $GalleryFileTmpl = Split-Path -Leaf ($GalleryTemplate -replace '/', '\')
    if (-not $GalleryFileTmpl) { $GalleryFileTmpl = "%(title).100s-%(id)s.%(ext)s" }
    $ArgsList = @($CleanUrl, "--directory", ".", "--filename", $GalleryFileTmpl)
    if ($RateLimit) { $ArgsList += @("--limit-rate", $RateLimit) }
    if ($CookiesGallery -and (Test-Path $CookiesGallery)) { $ArgsList += @("--cookies", $CookiesGallery) }
    if ($env:GRAB_EXTRA_GALLERY) { $ArgsList += ($env:GRAB_EXTRA_GALLERY -split '\s+' | Where-Object { $_ }) }

    Write-GrabLog "Running gallery-dl..."
    & $GalleryDl @ArgsList 2>&1 | ForEach-Object { Write-Output "$_" }
    $ExitCode = $LASTEXITCODE

    if ($ExitCode -eq 0) {
        $Latest = Get-ChildItem -Path $TempDir -Recurse -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($Latest) {
            $FinalDir = if ($FolderStructure -eq "flat") { $GalleryDir } else { Join-Path $GalleryDir "Unsorted" }
            New-Item -ItemType Directory -Force -Path $FinalDir | Out-Null
            $Dest = Join-Path $FinalDir $Latest.Name
            Move-Item -Force -LiteralPath $Latest.FullName -Destination $Dest
            Reset-InheritedAcl $Dest
            Write-GrabLog "FINAL_FILE: $Dest"
        }
    }
    Pop-Location
    exit $ExitCode
}

# ---------- YOUTUBE PIPELINE ----------
if (-not $YtDlp) {
    Write-GrabLog "ERROR: yt-dlp not found in PATH."
    exit 1
}

Push-Location $TempDir
$YtRelOut = ".\\" + ($YtTemplate -replace '/', '\')
$ArgsList = @(
    "--no-mtime", "--no-part", "--ignore-errors", "--continue", "--no-overwrites", "--newline",
    "--download-archive", $ArchiveFile,
    "--write-info-json", "--write-thumbnail", "--convert-thumbnails", "jpg",
    "--embed-metadata", "--embed-thumbnail",
    "--concurrent-fragments", "4", "--geo-bypass",
    "--retries", "10", "--fragment-retries", "10"
)
if ($RateLimit) { $ArgsList += @("--limit-rate", $RateLimit) }
if ($CookiesYoutube -and (Test-Path $CookiesYoutube)) { $ArgsList += @("--cookies", $CookiesYoutube) }
if ($DenoBin) { $ArgsList += @("--js-runtimes", "deno:$DenoBin", "--remote-components", "ejs:github") }
# Pace requests so YouTube does not rate-limit or bot-check the session.
$ArgsList += @("--sleep-requests", "1")
if ($AllowPlaylist) {
    $ArgsList += @("--yes-playlist", "--sleep-interval", "5", "--max-sleep-interval", "15")
} else {
    $ArgsList += "--no-playlist"
}
if ($EmbedSubs -and (-not $AudioOnly)) { $ArgsList += @("--write-subs", "--write-auto-subs", "--embed-subs", "--sub-langs", "en.*,en") }
if ($SponsorBlock) { $ArgsList += @("--sponsorblock-remove", "sponsor") }

if ($AudioOnly) {
    $AudioTagForArgs = switch ($env:GRAB_LAYOUT) { "audiobook" { "audiobooks" } "podcast" { "podcasts" } default { $Tag } }
    $ArgsList += Get-AudioTagArgs $AudioTagForArgs
    $ArgsList += @("--extract-audio", "--audio-format", $AudioFormat, "--audio-quality", "0", "-o", $YtRelOut)
} else {
    $ArgsList += @("-f", "bv*[height<=$VideoRes]+ba/b[height<=$VideoRes]/b", "--merge-output-format", $Container, "-o", $YtRelOut)
}
if ($env:GRAB_EXTRA_YT) { $ArgsList += ($env:GRAB_EXTRA_YT -split '\s+' | Where-Object { $_ }) }
$ArgsList += $CleanUrl

Write-GrabLog "Running yt-dlp..."
& $YtDlp @ArgsList 2>&1 | ForEach-Object { Write-Output "$_" }
$ExitCode = $LASTEXITCODE

# Move every finished file, even when some playlist items failed
# (yt-dlp exits non-zero with --ignore-errors if any single item fails).
$MediaExts = if ($AudioOnly) { @(".mp3", ".flac", ".m4a", ".opus") } else { @(".mp4", ".mkv", ".webm") }
$MediaFiles = @(Get-ChildItem -Path $TempDir -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $MediaExts -contains $_.Extension.ToLowerInvariant() } |
    Sort-Object LastWriteTime)
$Moved = 0
$MoveFailed = 0

foreach ($MediaFile in $MediaFiles) {
    try {
        $BaseName = [System.IO.Path]::GetFileNameWithoutExtension($MediaFile.Name)
        $MediaParent = $MediaFile.Directory.FullName
        $InfoPath = Join-Path $MediaParent "$BaseName.info.json"
        $InfoObj = Read-InfoJson $InfoPath

        $BaseDestRoot = if ($AudioOnly) { $MusicDir } else { $YtDir }
        $TempFull = (Resolve-Path $TempDir).Path.TrimEnd('\')
        $ParentFull = $MediaParent.TrimEnd('\')
        $Layout = ""
        if ($ParentFull.Length -gt $TempFull.Length) {
            # A custom naming template with sub-folders decides the layout.
            $RelSub = $ParentFull.Substring($TempFull.Length).TrimStart('\')
            $FinalDir = Join-Path $BaseDestRoot $RelSub
        } elseif ($FolderStructure -eq "flat") {
            $FinalDir = $BaseDestRoot
        } else {
            # The server sends the layout (needed for custom tags); fall back to the tag name.
            $Layout = if ($env:GRAB_LAYOUT) { $env:GRAB_LAYOUT } else { Get-TagLayout $Tag $AudioOnly }
            $FinalDir = switch ($Layout) {
                "movie"      { Get-MovieFolder $InfoObj $BaseDestRoot }
                "musicvideo" { Get-MusicVideoFolder $InfoObj $BaseDestRoot }
                "album"      { Get-MusicFolder $InfoObj $BaseDestRoot }
                "audiobook"  { Get-AudiobookFolder $InfoObj $BaseDestRoot }
                "podcast"    { Get-PodcastFolder $InfoObj $BaseDestRoot }
                default      { Get-VideoFolder $InfoObj $BaseDestRoot }
            }
        }
        New-Item -ItemType Directory -Force -Path $FinalDir | Out-Null

        # Music: Simplifiarr names tracks "NN - Title" inside ArtistAlbum when the number is known.
        $DestBase = $BaseName
        if ($Layout -eq "album" -and $InfoObj -and $InfoObj.track_number) {
            $DestBase = ConvertTo-SafeName ("{0:D2} - {1}" -f [int]$InfoObj.track_number, (Get-CleanTitle $InfoObj)) $BaseName
        }
        $DestMedia = Join-Path $FinalDir ($DestBase + $MediaFile.Extension)
        Move-Item -Force -LiteralPath $MediaFile.FullName -Destination $DestMedia -ErrorAction Stop
        Reset-InheritedAcl $DestMedia
        $Moved++

        foreach ($ext in @(".jpg", ".webp", ".jpeg", ".png")) {
            $ThumbPath = Join-Path $MediaParent "$BaseName$ext"
            if (-not (Test-Path -LiteralPath $ThumbPath)) { continue }
            if ($Layout -in @("album", "audiobook", "podcast")) {
                # Cover art is embedded in the file; keep one cover image per folder.
                $DestThumb = Join-Path $FinalDir "cover$ext"
                if (Test-Path -LiteralPath $DestThumb) { Remove-Item -LiteralPath $ThumbPath -Force; continue }
            } elseif ($Layout -eq "movie") {
                $DestThumb = Join-Path $FinalDir "poster$ext"
                if (Test-Path -LiteralPath $DestThumb) { $DestThumb = Join-Path $FinalDir "$BaseName-thumb$ext" }
            } elseif ($Layout) {
                $DestThumb = Join-Path $FinalDir "$BaseName-thumb$ext"
            } else {
                $DestThumb = Join-Path $FinalDir "$BaseName$ext"
            }
            Move-Item -Force -LiteralPath $ThumbPath -Destination $DestThumb
            Reset-InheritedAcl $DestThumb
            Write-GrabLog "FINAL_THUMB: $DestThumb"
        }
        if (Test-Path -LiteralPath $InfoPath) {
            $DestInfo = Join-Path $FinalDir "$DestBase.info.json"
            Move-Item -Force -LiteralPath $InfoPath -Destination $DestInfo
            Reset-InheritedAcl $DestInfo
        }
        if ($InfoObj) {
            $NfoPath = Join-Path $FinalDir "$BaseName.nfo"
            switch ($Layout) {
                "episode" {
                    Write-EpisodeNfo $InfoObj $NfoPath
                    Write-ShowMetadata $InfoObj (Split-Path -Parent $FinalDir) $YtDlp | ForEach-Object { Write-GrabLog "$_" }
                }
                "movie"      { Write-MovieNfo $InfoObj $NfoPath }
                "musicvideo" { Write-MusicVideoNfo $InfoObj $NfoPath }
            }
        }
        # FINAL_FILE last so the server's thumbnail/info lookups find the moved files.
        Write-GrabLog "FINAL_FILE: $DestMedia"
    } catch {
        $MoveFailed++
        Write-GrabLog "ERROR: could not move $($MediaFile.Name) to the library: $($_.Exception.Message)"
    }
}

Pop-Location

if ($MoveFailed -gt 0) {
    Write-GrabLog "MOVE_FAILED: $MoveFailed file(s) were left in $TempDir"
    exit 1
}
if ($Moved -gt 0) {
    if ($ExitCode -ne 0) {
        Write-GrabLog "PARTIAL: saved $Moved file(s); some items failed or were unavailable (see errors above)."
    } else {
        Write-GrabLog "SAVED: $Moved file(s)."
    }
    exit 0
}
exit $ExitCode
