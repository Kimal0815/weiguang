# Report which program is in the foreground: process name and window title, as one JSON line.
# Used so the companion knows whether you are coding, watching a video or in a game. Read-only.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  Add-Type -Namespace HoloWin -Name Fg -MemberDefinition @"
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
"@
  $h = [HoloWin.Fg]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 512
  [HoloWin.Fg]::GetWindowText($h, $sb, 512) | Out-Null
  $procId = 0
  [HoloWin.Fg]::GetWindowThreadProcessId($h, [ref]$procId) | Out-Null
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  @{ ok = $true; process = "$($p.ProcessName)"; title = $sb.ToString() } | ConvertTo-Json -Compress
} catch { @{ ok = $false } | ConvertTo-Json -Compress }
