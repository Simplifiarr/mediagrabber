# =====================================================
# MediaGrabber - Jellyfin layout and metadata helpers
# Dot-sourced by grab.ps1 and deploy\jellyfin-backfill.ps1.
#
# Videos (Jellyfin library type "Shows"):
#   <YouTube dir>\<Channel>\Season <Year>\<Title>.mp4
#                                        \<Title>.nfo        episode details
#                                        \<Title>-thumb.jpg  episode thumbnail
#   <YouTube dir>\<Channel>\tvshow.nfo, poster.jpg, fanart.jpg
#
# Other library tags (Movies, Music Videos, Audiobooks, Podcasts): see Get-TagLayout below.
#
# Music (Jellyfin library type "Music"):
#   <Music dir>\<Artist>\<Album>\<Title>.mp3   tags and cover art embedded
#   <Music dir>\<Artist>\<Album>\cover.jpg
# =====================================================

function Reset-InheritedAcl {
    # A same-volume move keeps the source's permissions (e.g. %TEMP% inside the user
    # profile), which can lock out services like Jellyfin. Make the file inherit only
    # from its new folder. Falls back to re-copying the file, since a fresh copy takes
    # the folder's inherited permissions.
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return }
    & icacls.exe $Path /reset /Q *> $null
    if ($LASTEXITCODE -eq 0) { return }
    $tmp = "$Path.mgacl"
    try {
        Copy-Item -LiteralPath $Path -Destination $tmp -Force -ErrorAction Stop
        Move-Item -LiteralPath $tmp -Destination $Path -Force -ErrorAction Stop
    } catch {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        Write-Output "[mediagrabber] WARNING: could not reset permissions on ${Path}: $($_.Exception.Message)"
    }
}

function ConvertTo-SafeName {
    param([string]$Name, [string]$Fallback = "Unknown")
    $clean = ("$Name" -replace '[<>:"/\\|?*\x00-\x1f]', '_').Trim(' ', '.')
    if ($clean.Length -gt 120) { $clean = $clean.Substring(0, 120).Trim(' ', '.') }
    if (-not $clean) { return $Fallback }
    return $clean
}

function ConvertTo-XmlText {
    param([string]$Text)
    if (-not $Text) { return "" }
    # Drop control characters XML 1.0 does not allow, then escape.
    $Text = $Text -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', ''
    return [System.Security.SecurityElement]::Escape($Text)
}

function Read-InfoJson {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $null }
    try { return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null }
}

function Get-FirstValue {
    param($Info, [string[]]$Fields)
    if (-not $Info) { return "" }
    foreach ($f in $Fields) {
        $v = $Info.$f
        if ($v -is [array]) { $v = $v | Select-Object -First 1 }
        if ($v) { return [string]$v }
    }
    return ""
}

function Get-ChannelName {
    param($Info)
    $name = Get-FirstValue $Info @("channel", "uploader", "creator", "playlist_uploader")
    if (-not $name) { $name = "Unknown Channel" }
    return $name
}

function Get-UploadDate {
    # Returns [datetime] from upload_date (YYYYMMDD), or today.
    param($Info)
    $raw = Get-FirstValue $Info @("upload_date", "release_date")
    if ($raw -match '^\d{8}$') {
        return [datetime]::ParseExact($raw, "yyyyMMdd", [Globalization.CultureInfo]::InvariantCulture)
    }
    return (Get-Date).Date
}

function Get-VideoFolder {
    param($Info, [string]$BaseDir)
    $show = ConvertTo-SafeName (Get-ChannelName $Info) "Unknown Channel"
    $year = (Get-UploadDate $Info).ToString("yyyy")
    return Join-Path (Join-Path $BaseDir $show) "Season $year"
}

function Write-EpisodeNfo {
    param($Info, [string]$NfoPath)
    if (-not $Info) { return }
    $date = Get-UploadDate $Info
    $title = Get-FirstValue $Info @("title", "fulltitle")
    $channel = Get-ChannelName $Info
    $runtime = if ($Info.duration) { [int][Math]::Ceiling([double]$Info.duration / 60) } else { 0 }
    $lines = @(
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<episodedetails>',
        "  <title>$(ConvertTo-XmlText $title)</title>",
        "  <showtitle>$(ConvertTo-XmlText $channel)</showtitle>",
        "  <plot>$(ConvertTo-XmlText ([string]$Info.description))</plot>",
        "  <season>$($date.ToString('yyyy'))</season>",
        "  <episode>$([int]$date.ToString('MMdd'))</episode>",
        "  <aired>$($date.ToString('yyyy-MM-dd'))</aired>",
        "  <premiered>$($date.ToString('yyyy-MM-dd'))</premiered>",
        "  <year>$($date.ToString('yyyy'))</year>",
        "  <studio>$(ConvertTo-XmlText $channel)</studio>"
    )
    if ($runtime -gt 0) { $lines += "  <runtime>$runtime</runtime>" }
    if ($Info.id) { $lines += "  <uniqueid type=`"youtube`" default=`"true`">$(ConvertTo-XmlText ([string]$Info.id))</uniqueid>" }
    if ($Info.webpage_url) { $lines += "  <trailer>$(ConvertTo-XmlText ([string]$Info.webpage_url))</trailer>" }
    $lines += '</episodedetails>'
    [System.IO.File]::WriteAllLines($NfoPath, $lines, (New-Object System.Text.UTF8Encoding($false)))
}

function Write-ShowMetadata {
    # Writes tvshow.nfo, poster.jpg and fanart.jpg for a channel folder, once.
    param($Info, [string]$ShowDir, [string]$YtDlp)
    $nfo = Join-Path $ShowDir "tvshow.nfo"
    if (Test-Path -LiteralPath $nfo) { return }
    $channel = Get-ChannelName $Info
    $plot = ""
    $channelUrl = Get-FirstValue $Info @("channel_url", "uploader_url")
    if (-not $channelUrl -and $Info.channel_id) { $channelUrl = "https://www.youtube.com/channel/$($Info.channel_id)" }

    if ($YtDlp -and $channelUrl) {
        try {
            $json = & $YtDlp -J --flat-playlist --playlist-items 0 --no-warnings $channelUrl 2>$null | Out-String
            $ch = $json | ConvertFrom-Json
            if ($ch.description) { $plot = [string]$ch.description }
            $pick = {
                param([string[]]$Ids)
                foreach ($id in $Ids) { $t = $ch.thumbnails | Where-Object { $_.id -eq $id } | Select-Object -First 1; if ($t) { return $t.url } }
                return $null
            }
            $avatar = & $pick @("avatar_uncropped")
            $banner = & $pick @("banner_uncropped")
            if ($avatar -and -not (Test-Path -LiteralPath (Join-Path $ShowDir "poster.jpg"))) {
                Invoke-WebRequest -Uri $avatar -OutFile (Join-Path $ShowDir "poster.jpg") -UseBasicParsing -TimeoutSec 30
            }
            if ($banner -and -not (Test-Path -LiteralPath (Join-Path $ShowDir "fanart.jpg"))) {
                Invoke-WebRequest -Uri $banner -OutFile (Join-Path $ShowDir "fanart.jpg") -UseBasicParsing -TimeoutSec 30
            }
        } catch {
            Write-Output "[jellyfin] Could not fetch channel artwork: $($_.Exception.Message)"
        }
    }

    $lines = @(
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<tvshow>',
        "  <title>$(ConvertTo-XmlText $channel)</title>",
        "  <plot>$(ConvertTo-XmlText $plot)</plot>",
        "  <studio>YouTube</studio>"
    )
    if ($Info.channel_id) { $lines += "  <uniqueid type=`"youtube`" default=`"true`">$(ConvertTo-XmlText ([string]$Info.channel_id))</uniqueid>" }
    $lines += '</tvshow>'
    [System.IO.File]::WriteAllLines($nfo, $lines, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-MusicArtist {
    param($Info)
    $a = Get-FirstValue $Info @("album_artist", "artists", "artist", "creator", "channel", "uploader")
    $a = $a -replace '\s+-\s+Topic$', ''
    # "A, B" -> folder by the first (main) artist.
    if ($a -match '^(.+?),\s') { $a = $Matches[1] }
    if (-not $a) { $a = "Unknown Artist" }
    return $a
}

function Get-MusicFolder {
    param($Info, [string]$BaseDir)
    $artist = ConvertTo-SafeName (Get-MusicArtist $Info) "Unknown Artist"
    $album = Get-FirstValue $Info @("album")
    if (-not $album) { $album = Get-FirstValue $Info @("track", "title") }
    $album = ConvertTo-SafeName $album "Singles"
    return Join-Path (Join-Path $BaseDir $artist) $album
}

# yt-dlp arguments that fill the tags Jellyfin's music library reads
# (artist, album artist, album; " - Topic" removed from auto-generated channels).
function Get-MusicTagArgs {
    return @(
        "--replace-in-metadata", "channel,uploader", "\s+-\s+Topic$", "",
        "--parse-metadata", "%(artist,creator,channel,uploader)s:%(artist)s",
        "--parse-metadata", "%(album_artist,artists.0,artist)s:%(album_artist)s",
        "--parse-metadata", "%(album,track,title)s:%(album)s",
        "--parse-metadata", "%(track,title)s:%(track)s"
    )
}

# ---------- Layouts per library tag ----------
# Tag (chosen in MediaGrabber)  -> Layout     -> Jellyfin library type
#   youtube, tv                 -> episode    -> Shows:   <Show>\Season <Year>\<Title>.mp4 + .nfo
#   movies                      -> movie      -> Movies:  <Title (Year)>\<file> + .nfo, poster
#   music_videos                -> musicvideo -> Music Videos: <Artist>\<Title>.mp4 + .nfo
#   music                       -> album      -> Music:   <Artist>\<Album>\<Title>.mp3
#   audiobooks                  -> audiobook  -> Books:   <Author>\<Title>\<Title>.mp3
#   podcasts                    -> podcast    -> Music/Books: <Show>\<Title>.mp3
function Get-TagLayout {
    param([string]$Tag, [bool]$AudioOnly)
    switch ($Tag) {
        "movies"       { return "movie" }
        "music_videos" { return "musicvideo" }
        "music"        { return "album" }
        "audiobooks"   { return "audiobook" }
        "podcasts"     { return "podcast" }
        "youtube"      { return "episode" }
        "tv"           { return "episode" }
    }
    # No tag (older callers): audio goes to music, video to shows.
    if ($AudioOnly) { return "album" }
    return "episode"
}

function Get-CleanTitle {
    param($Info)
    $title = Get-FirstValue $Info @("track", "title", "fulltitle")
    if (-not $title) { $title = "Untitled" }
    return $title
}

function Get-MovieFolder {
    param($Info, [string]$BaseDir)
    $year = (Get-UploadDate $Info).ToString("yyyy")
    $name = ConvertTo-SafeName "$(Get-CleanTitle $Info) ($year)" "Untitled ($year)"
    return Join-Path $BaseDir $name
}

function Write-MovieNfo {
    param($Info, [string]$NfoPath)
    $date = Get-UploadDate $Info
    $runtime = if ($Info.duration) { [int][Math]::Ceiling([double]$Info.duration / 60) } else { 0 }
    $lines = @(
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<movie>',
        "  <title>$(ConvertTo-XmlText (Get-CleanTitle $Info))</title>",
        "  <plot>$(ConvertTo-XmlText ([string]$Info.description))</plot>",
        "  <year>$($date.ToString('yyyy'))</year>",
        "  <premiered>$($date.ToString('yyyy-MM-dd'))</premiered>",
        "  <studio>$(ConvertTo-XmlText (Get-ChannelName $Info))</studio>"
    )
    if ($runtime -gt 0) { $lines += "  <runtime>$runtime</runtime>" }
    if ($Info.id) { $lines += "  <uniqueid type=`"youtube`" default=`"true`">$(ConvertTo-XmlText ([string]$Info.id))</uniqueid>" }
    $lines += '</movie>'
    [System.IO.File]::WriteAllLines($NfoPath, $lines, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-MusicVideoFolder {
    param($Info, [string]$BaseDir)
    $artist = ConvertTo-SafeName (Get-MusicArtist $Info) "Unknown Artist"
    return Join-Path $BaseDir $artist
}

function Write-MusicVideoNfo {
    param($Info, [string]$NfoPath)
    $date = Get-UploadDate $Info
    $lines = @(
        '<?xml version="1.0" encoding="utf-8" standalone="yes"?>',
        '<musicvideo>',
        "  <title>$(ConvertTo-XmlText (Get-CleanTitle $Info))</title>",
        "  <artist>$(ConvertTo-XmlText (Get-MusicArtist $Info))</artist>"
    )
    $album = Get-FirstValue $Info @("album")
    if ($album) { $lines += "  <album>$(ConvertTo-XmlText $album)</album>" }
    $lines += @(
        "  <year>$($date.ToString('yyyy'))</year>",
        "  <premiered>$($date.ToString('yyyy-MM-dd'))</premiered>",
        "  <plot>$(ConvertTo-XmlText ([string]$Info.description))</plot>"
    )
    if ($Info.id) { $lines += "  <uniqueid type=`"youtube`" default=`"true`">$(ConvertTo-XmlText ([string]$Info.id))</uniqueid>" }
    $lines += '</musicvideo>'
    [System.IO.File]::WriteAllLines($NfoPath, $lines, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-AudiobookFolder {
    param($Info, [string]$BaseDir)
    $author = ConvertTo-SafeName ((Get-ChannelName $Info) -replace '\s+-\s+Topic$', '') "Unknown Author"
    $title = ConvertTo-SafeName (Get-CleanTitle $Info) "Untitled"
    return Join-Path (Join-Path $BaseDir $author) $title
}

function Get-PodcastFolder {
    param($Info, [string]$BaseDir)
    $show = ConvertTo-SafeName ((Get-ChannelName $Info) -replace '\s+-\s+Topic$', '') "Unknown Show"
    return Join-Path $BaseDir $show
}

# yt-dlp metadata arguments per audio tag, so the embedded tags match the folder layout.
function Get-AudioTagArgs {
    param([string]$Tag)
    switch ($Tag) {
        "audiobooks" {
            return @(
                "--replace-in-metadata", "channel,uploader", "\s+-\s+Topic$", "",
                "--parse-metadata", "%(channel,uploader)s:%(artist)s",
                "--parse-metadata", "%(channel,uploader)s:%(album_artist)s",
                "--parse-metadata", "%(title)s:%(album)s",
                "--parse-metadata", "%(title&Audiobook)s:%(genre)s"
            )
        }
        "podcasts" {
            return @(
                "--replace-in-metadata", "channel,uploader", "\s+-\s+Topic$", "",
                "--parse-metadata", "%(channel,uploader)s:%(artist)s",
                "--parse-metadata", "%(channel,uploader)s:%(album_artist)s",
                "--parse-metadata", "%(channel,uploader)s:%(album)s",
                "--parse-metadata", "%(title&Podcast)s:%(genre)s"
            )
        }
        default { return Get-MusicTagArgs }
    }
}
