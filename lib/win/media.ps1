# Query or control whatever is currently playing on Windows (music, video) through the system media session.
# Usage: media.ps1 status | pause | play | next | prev
# Prints one word: none (nothing is registered as playing), the playback status for "status",
# or paused / playing / next / prev / idle (nothing needed doing) / error.
# "pause" and "play" are explicit, not a toggle, so pausing when nothing plays never starts playback.
param([string]$Action = "status")
$ErrorActionPreference = "Stop"
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($op, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(4000) | Out-Null
    $task.Result
  }
  $mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $mgr = Await ($mgrType::RequestAsync()) $mgrType
  $session = $mgr.GetCurrentSession()
  if (-not $session) { "none"; exit 0 }
  $status = "$($session.GetPlaybackInfo().PlaybackStatus)"
  switch ($Action) {
    "status" { $status }
    "info"   {
      # What is playing: title and artist, for showing "now playing" on the page. JSON on one line.
      $p = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      @{ status = $status; title = "$($p.Title)"; artist = "$($p.Artist)" } | ConvertTo-Json -Compress
    }
    "pause"  { if ($status -eq "Playing") { Await ($session.TryPauseAsync()) ([bool]) | Out-Null; "paused" } else { "idle" } }
    "play"   { if ($status -ne "Playing") { Await ($session.TryPlayAsync()) ([bool]) | Out-Null; "playing" } else { "idle" } }
    "next"   { Await ($session.TrySkipNextAsync()) ([bool]) | Out-Null; "next" }
    "prev"   { Await ($session.TrySkipPreviousAsync()) ([bool]) | Out-Null; "prev" }
    default  { "error" }
  }
} catch { "error" }
