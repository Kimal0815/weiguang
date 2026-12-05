# Read the text in one region of the screen with the OCR that ships with Windows. Everything stays on this computer.
# Usage:
#   ocr.ps1 -X 0 -Y 0.5 -W 0.5 -H 0.5      region as fractions of the primary screen (left, top, width, height)
#   ocr.ps1 -Image C:\path\test.png         read an image file instead of the screen (for tests)
#   ocr.ps1 -Probe                          only report the capture size, do not read anything
# Output: one JSON object { ok, width, height, languages, text } on stdout. The screenshot is never written to disk
# except as a temporary file that is deleted before the script exits.
param([double]$X = 0, [double]$Y = 0, [double]$W = 1, [double]$H = 1, [string]$Image = "", [switch]$Probe)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Out-Json($o) { $o | ConvertTo-Json -Compress -Depth 4 }
$tmp = $null
try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  # Without this, a scaled display (125%, 150%) gives wrong coordinates
  Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();' -Name Dpi -Namespace HoloWin | Out-Null
  [HoloWin.Dpi]::SetProcessDPIAware() | Out-Null

  if ($Image) {
    $bmp = New-Object System.Drawing.Bitmap $Image
  } else {
    $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $clamp = { param($v) [Math]::Max([double]0, [Math]::Min([double]1, [double]$v)) }  # doubles on purpose: with integer literals PowerShell rounds 0.5 to 0
    $rx = [int]($b.X + $b.Width * (& $clamp $X)); $ry = [int]($b.Y + $b.Height * (& $clamp $Y))
    $rw = [int][Math]::Max(16, $b.Width * (& $clamp $W)); $rh = [int][Math]::Max(16, $b.Height * (& $clamp $H))
    $rw = [Math]::Min($rw, $b.X + $b.Width - $rx); $rh = [Math]::Min($rh, $b.Y + $b.Height - $ry)
    if ($Probe) { Out-Json @{ ok = $true; width = $rw; height = $rh; text = "" }; exit 0 }
    $bmp = New-Object System.Drawing.Bitmap $rw, $rh
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($rx, $ry, 0, 0, $bmp.Size)
    $g.Dispose()
  }
  # Small text reads much better when enlarged first
  $scale = if ($bmp.Height -lt 700) { 2 } else { 1 }
  if ($scale -gt 1) {
    $big = New-Object System.Drawing.Bitmap ($bmp.Width * $scale), ($bmp.Height * $scale)
    $g2 = [System.Drawing.Graphics]::FromImage($big)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bmp, 0, 0, $big.Width, $big.Height)
    $g2.Dispose(); $bmp.Dispose(); $bmp = $big
  }
  $tmp = Join-Path $env:TEMP ("holo-ocr-" + [Guid]::NewGuid().ToString("N") + ".png")
  $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)
  $width = $bmp.Width; $height = $bmp.Height
  $bmp.Dispose()

  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(15000) | Out-Null; $t.Result }
  [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tmp)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $soft = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  # Each installed OCR language reads the image once. A chat box can mix languages, so keep every reading
  # and let the language model sort out which one makes sense.
  $langs = @(); $parts = @()
  foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    if (-not $engine) { continue }
    $res = Await ($engine.RecognizeAsync($soft)) ([Windows.Media.Ocr.OcrResult])
    $lines = @($res.Lines | ForEach-Object { $_.Text })
    $langs += $lang.LanguageTag
    if ($lines.Count -gt 0) { $parts += @{ language = $lang.LanguageTag; text = ($lines -join "`n") } }
  }
  $stream.Dispose()
  Out-Json @{ ok = $true; width = $width; height = $height; languages = $langs; readings = $parts }
} catch {
  Out-Json @{ ok = $false; error = "$($_.Exception.Message)" }
} finally {
  if ($tmp -and (Test-Path $tmp)) { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
}
