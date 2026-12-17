# Bridge between Windows media controls (SMTC) and the Now Playing plugin.
# Prints one JSON line per second describing every media session.
# Reads commands from stdin: "toggle|next|prev <sessionId>". Exits when stdin closes.

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]

$asTaskOp = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
})[0]

$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asStreamForRead = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IInputStream'
})[0]
# Generic app icons that browsers offer when a web app (e.g. Libby) sets no cover art.
$genericArt = @('13fd0b9dd91dfadb672ae56ac69a398d6d637e50030965ce278a76c9c0a2d5cd')
$artSent = @{}      # session id -> key of the track whose art was sent
$artTries = @{}     # session id|key -> attempts

function Get-Art($s, $props, $key) {
    if ($artSent[$s.SourceAppUserModelId] -eq $key) { return }
    $tryKey = $s.SourceAppUserModelId + '|' + $key
    if ($artTries[$tryKey] -ge 5) { return }
    $artTries[$tryKey] = 1 + [int]$artTries[$tryKey]
    if (-not $props.Thumbnail) { return }
    $stream = Wait-Op ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if (-not $stream -or $stream.Size -eq 0 -or $stream.Size -gt 3000000) { return }
    $ms = New-Object System.IO.MemoryStream
    $net = $asStreamForRead.Invoke($null, @($stream))
    $net.CopyTo($ms)
    $artSent[$s.SourceAppUserModelId] = $key
    $hash = ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($ms.ToArray())) -replace '-', '').ToLower()
    if ($genericArt -contains $hash) { $net.Dispose(); return }
    $msg = [pscustomobject]@{ art = [pscustomobject]@{ id = $s.SourceAppUserModelId; key = $key; mime = $(if ($stream.ContentType) { $stream.ContentType } else { 'image/png' }); data = [Convert]::ToBase64String($ms.ToArray()) } }
    [Console]::Out.WriteLine(($msg | ConvertTo-Json -Compress -Depth 4))
    $net.Dispose()
}

function Wait-Op($op, $type) {
    $task = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))
    $null = $task.Wait(5000)
    $task.Result
}

$manager = Wait-Op ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

# Read stdin on a background runspace so the poll loop never blocks.
$queue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
$rs = [runspacefactory]::CreateRunspace()
$rs.Open()
$rs.SessionStateProxy.SetVariable('queue', $queue)
$reader = [powershell]::Create()
$reader.Runspace = $rs
$null = $reader.AddScript({
    while ($null -ne ($line = [Console]::In.ReadLine())) { $queue.Enqueue($line) }
    $queue.Enqueue('quit')
})
$null = $reader.BeginInvoke()

function Find-Session($id) {
    foreach ($s in $manager.GetSessions()) { if ($s.SourceAppUserModelId -eq $id) { return $s } }
}

# Prefer the app's own rewind / fast-forward (usually 15 or 30s); otherwise seek by seconds.
function Move-Position($session, $secs) {
    $c = $session.GetPlaybackInfo().Controls
    if ($secs -lt 0 -and $c.IsRewindEnabled) { return $session.TryRewindAsync() }
    if ($secs -gt 0 -and $c.IsFastForwardEnabled) { return $session.TryFastForwardAsync() }
    if ($c.IsPlaybackPositionEnabled) {
        $tl = $session.GetTimelineProperties()
        $t = [math]::Max($tl.StartTime.TotalSeconds, [math]::Min($tl.EndTime.TotalSeconds, $tl.Position.TotalSeconds + $secs))
        return $session.TryChangePlaybackPositionAsync([long]($t * 10000000))
    }
}

$interval = 1000

function Send-Command($line) {
    $parts = $line -split ' ', 2
    if ($parts.Count -lt 2) { return }
    if ($parts[0] -eq 'interval') { $script:interval = [math]::Max(250, [int]$parts[1]); return }
    $session = Find-Session $parts[1]
    if (-not $session) { return }
    $op = switch ($parts[0]) {
        'toggle' { $session.TryTogglePlayPauseAsync() }
        'next'   { $session.TrySkipNextAsync() }
        'prev'   { $session.TrySkipPreviousAsync() }
        'back'   { Move-Position $session -15 }
        'fwd'    { Move-Position $session 15 }
    }
    if ($op) { $null = Wait-Op $op ([bool]) }
}

while ($true) {
    $cmd = $null
    $acted = $false
    while ($queue.TryDequeue([ref]$cmd)) {
        if ($cmd -eq 'quit') { exit 0 }
        try { Send-Command $cmd } catch { }
        if (-not $cmd.StartsWith('interval')) { $acted = $true }
    }
    if ($acted) { Start-Sleep -Milliseconds 300 }  # let the app update before reading back

    $current = $manager.GetCurrentSession()
    $currentId = if ($current) { $current.SourceAppUserModelId } else { $null }
    $list = @()
    try {
        foreach ($s in $manager.GetSessions()) {
            $props = Wait-Op ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
            $info = $s.GetPlaybackInfo()
            $tl = $s.GetTimelineProperties()
            $artKey = "$($props.Title)|$($props.Artist)"
            try { Get-Art $s $props $artKey } catch { }
            $list += [pscustomobject]@{
                artKey  = $artKey
                id      = $s.SourceAppUserModelId
                title   = $props.Title
                artist  = $props.Artist
                album   = $props.AlbumTitle
                status  = [int]$info.PlaybackStatus
                canPrev = [bool]$info.Controls.IsPreviousEnabled
                canNext = [bool]$info.Controls.IsNextEnabled
                canBack = [bool]($info.Controls.IsRewindEnabled -or $info.Controls.IsPlaybackPositionEnabled)
                canFwd  = [bool]($info.Controls.IsFastForwardEnabled -or $info.Controls.IsPlaybackPositionEnabled)
                pos     = [math]::Round($tl.Position.TotalSeconds)
                dur     = [math]::Round($tl.EndTime.TotalSeconds - $tl.StartTime.TotalSeconds)
            }
        }
    } catch { }

    $json = [pscustomobject]@{ current = $currentId; sessions = $list } | ConvertTo-Json -Compress -Depth 4
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
    # Sleep in short slices so commands and interval changes are handled promptly.
    $waited = 0
    while ($waited -lt $interval -and $queue.IsEmpty) { Start-Sleep -Milliseconds 100; $waited += 100 }
}
