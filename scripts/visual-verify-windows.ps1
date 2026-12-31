# Visual & interactive verification for Tote on Windows (GitHub Actions windows-latest or local PC).
# Usage:
#   pwsh -File scripts/visual-verify-windows.ps1 -Artifact dist/Tote_0.3.1_x64.msi -OutputDir tmp/visual-verify/windows

param(
  [Parameter(Mandatory = $true)]
  [string]$Artifact,
  [string]$OutputDir = "tmp/visual-verify/windows"
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WinUi {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);

  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP   = 0x0004;

  public static List<string> ListVisibleTitles() {
    var titles = new List<string>();
    EnumWindows((h, _) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256);
      if (GetWindowText(h, sb, sb.Capacity) > 0) {
        var t = sb.ToString().Trim();
        if (!string.IsNullOrEmpty(t)) titles.Add(t);
      }
      return true;
    }, IntPtr.Zero);
    return titles;
  }

  public static IntPtr FindWindowByTitle(string needle) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, _) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256);
      if (GetWindowText(h, sb, sb.Capacity) > 0 && sb.ToString().Contains(needle, StringComparison.OrdinalIgnoreCase)) {
        found = h;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static void Drag(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1);
    System.Threading.Thread.Sleep(80);
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    for (int i = 1; i <= 8; i++) {
      int x = x1 + ((x2 - x1) * i) / 8;
      int y = y1 + ((y2 - y1) * i) / 8;
      SetCursorPos(x, y);
      System.Threading.Thread.Sleep(25);
    }
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(120);
  }

  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(80);
    mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(40);
    mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(120);
  }
}
"@

function Save-Screenshot([string]$Path, [System.Drawing.Rectangle]$Rect) {
  $bmp = New-Object System.Drawing.Bitmap($Rect.Width, $Rect.Height)
  try {
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $gfx.CopyFromScreen($Rect.Left, $Rect.Top, 0, 0, $bmp.Size)
    } finally {
      $gfx.Dispose()
    }
    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
    Write-Host "Saved screenshot: $Path ($($Rect.Width)x$($Rect.Height))"
  } finally {
    $bmp.Dispose()
  }
}

function New-SampleShotPng([string]$Path) {
  $bmp = New-Object System.Drawing.Bitmap(640, 400)
  try {
    $gfx = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $gfx.Clear([System.Drawing.Color]::FromArgb(18, 18, 24))
      $mauve = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(203, 166, 247))
      $card  = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(30, 30, 42))
      $bar   = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(45, 45, 58))
      $textB = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 235, 245))
      $font  = New-Object System.Drawing.Font("Segoe UI", 18, [System.Drawing.FontStyle]::Bold)
      $gfx.FillRectangle($mauve, 0, 0, 640, 44)
      $gfx.FillRectangle($card, 40, 72, 560, 284)
      $gfx.FillRectangle($bar, 40, 72, 560, 44)
      $gfx.DrawString("Tote Visual Check Sample", $font, $textB, 64, 140)
      $mauve.Dispose(); $card.Dispose(); $bar.Dispose(); $textB.Dispose(); $font.Dispose()
    } finally {
      $gfx.Dispose()
    }
    $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $bmp.Dispose()
  }
}

$artifactPath = (Resolve-Path -LiteralPath $Artifact).Path
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$outAbs = (Resolve-Path -LiteralPath $OutputDir).Path

$workDir    = "C:\tote-visual-verify"
$fixtureDir = Join-Path $workDir "My Folder, Shots"
$fixtureFile = Join-Path $fixtureDir "sample, shot.txt"
$samplePng  = Join-Path $workDir "sample-shot.png"
if (Test-Path $workDir) { Remove-Item -Recurse -Force $workDir }
New-Item -ItemType Directory -Force -Path $fixtureDir | Out-Null
Set-Content -Path $fixtureFile -Value "Tote Windows visual verification fixture" -Encoding utf8
New-SampleShotPng $samplePng

# Install MSI or extract portable ZIP.
$installDir = Join-Path $workDir "portable"
$installedMsi = $false
if ($artifactPath.ToLowerInvariant().EndsWith(".msi")) {
  $installLog = Join-Path $outAbs "msi-install.log"
  $proc = Start-Process -FilePath "msiexec.exe" `
    -ArgumentList @("/i", "`"$artifactPath`"", "/qn", "/norestart", "/l*v", "`"$installLog`"") `
    -Wait -PassThru
  if ($proc.ExitCode -ne 0) {
    if (Test-Path $installLog) { Get-Content $installLog -Tail 60 }
    throw "MSI install failed with exit code $($proc.ExitCode)"
  }
  $installedMsi = $true
  $candidates = @((Join-Path $env:ProgramFiles "Tote"), (Join-Path $env:LOCALAPPDATA "Programs\Tote"))
  $installDir = $candidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ "tote.exe") } | Select-Object -First 1
  if (-not $installDir) { throw "Installed tote.exe not found in: $($candidates -join ', ')" }
} elseif ($artifactPath.ToLowerInvariant().EndsWith(".zip")) {
  Expand-Archive -Path $artifactPath -DestinationPath $installDir -Force
} else {
  throw "Unsupported Windows artifact: $artifactPath"
}

$toteExe = Join-Path $installDir "tote.exe"
$mcpExe  = Join-Path $installDir "tote-mcp.exe"
if (-not (Test-Path -LiteralPath $toteExe)) { throw "Missing tote.exe at $toteExe" }
if (-not (Test-Path -LiteralPath $mcpExe))  { throw "Missing tote-mcp.exe at $mcpExe" }

# Verify tote-mcp JSON-RPC handshake.
$mcpReq = @(
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"visual-verify","version":"1.0"}}}'
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
) -join "`n"
$mcpOut = $mcpReq | & $mcpExe
if ($LASTEXITCODE -ne 0) { throw "tote-mcp.exe exited with ${LASTEXITCODE}: $mcpOut" }
$toolsResp = $mcpOut | Where-Object { $_.Trim().StartsWith("{") } | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.id -eq 2 } | Select-Object -First 1
if (-not $toolsResp -or -not ($toolsResp.result.tools.name -contains "tote_read_latest")) {
  throw "tote-mcp.exe tools/list handshake failed: $mcpOut"
}
Write-Host "tote-mcp.exe handshake passed."

# Ensure Windows shell (taskbar + File Explorer) is running on headless runners.
if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue)) {
  Start-Process -FilePath "explorer.exe"
  Start-Sleep -Seconds 3
}

$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$trayW = [Math]::Min(360, $screen.Width)
$trayH = [Math]::Min(220, $screen.Height)
$trayRect = New-Object System.Drawing.Rectangle(($screen.Width - $trayW), ($screen.Height - $trayH), $trayW, $trayH)

function Set-ClipboardTextRetry([string]$Text) {
  for ($i = 1; $i -le 10; $i++) {
    try {
      Set-Clipboard -Value $Text
      return
    } catch {
      if ($i -eq 10) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
}

function Set-ClipboardImageRetry([string]$PngPath) {
  $img = [System.Drawing.Image]::FromFile($PngPath)
  try {
    for ($i = 1; $i -le 10; $i++) {
      try {
        [System.Windows.Forms.Clipboard]::SetDataObject($img, $true, 5, 100)
        return
      } catch {
        if ($i -eq 10) { throw }
        Start-Sleep -Milliseconds 250
      }
    }
  } finally {
    $img.Dispose()
  }
}

function Show-ToteAndFocus([string]$ExePath) {
  for ($attempt = 1; $attempt -le 5; $attempt++) {
    $p = Start-Process -FilePath $ExePath -ArgumentList "--show" -PassThru
    if (-not $p.WaitForExit(15000)) {
      Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
      throw "tote.exe --show timed out"
    }
    Start-Sleep -Seconds 2
    $h = [WinUi]::FindWindowByTitle("Tote")
    if ($h -ne [IntPtr]::Zero) {
      [void][WinUi]::ShowWindow($h, 5)
      [void][WinUi]::SetForegroundWindow($h)
      $r = New-Object WinUi+RECT
      [void][WinUi]::GetWindowRect($h, [ref]$r)
      if (($r.Right - $r.Left) -gt 100 -and ($r.Bottom - $r.Top) -gt 100) {
        [WinUi]::Click(($r.Left + 80), ($r.Top + 16))
        Start-Sleep -Milliseconds 300
        return $h
      }
    }
    Start-Sleep -Seconds 2
  }
  return [IntPtr]::Zero
}

function Open-TrayOverflowPopup {
  try {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $taskbarCond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ClassNameProperty,
      "Shell_TrayWnd"
    )
    $taskbar = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $taskbarCond)
    if ($taskbar) {
      foreach ($name in @("Show Hidden Icons", "Notification Chevron")) {
        $cond = New-Object System.Windows.Automation.PropertyCondition(
          [System.Windows.Automation.AutomationElement]::NameProperty,
          $name
        )
        $btn = $taskbar.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
        if ($btn) {
          $r = $btn.Current.BoundingRectangle
          if (-not $r.IsEmpty -and $r.Width -gt 0 -and $r.Height -gt 0) {
            [WinUi]::Click([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2))
            Write-Host "Clicked taskbar tray chevron '$name' at $([int]$r.Left),$([int]$r.Top)"
            return $true
          }
          $invoke = $null
          if ($btn.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
            $invoke.Invoke()
            Write-Host "Invoked taskbar tray chevron '$name'"
            return $true
          }
        }
      }
    }
  } catch {
    Write-Warning "UI Automation tray chevron lookup failed: $_"
  }
  return $false
}

$failures = New-Object System.Collections.Generic.List[string]
$formatJsonPassed = $false
$editorCopyPngPassed = $false
$revealWindowMatched = $false

try {
  # 1. Launch Tote hidden, wait for cold WebView2 init, and capture desktop + tray overflow popup.
  Start-Process -FilePath $toteExe -ArgumentList "--hidden"
  Start-Sleep -Seconds 8
  if (-not (Get-Process -Name tote -ErrorAction SilentlyContinue)) {
    throw "Tote background process exited before --show"
  }
  Save-Screenshot (Join-Path $outAbs "01-windows-desktop.png") $screen
  [void](Open-TrayOverflowPopup)
  Start-Sleep -Milliseconds 800
  Save-Screenshot (Join-Path $outAbs "01b-windows-tray-closeup.png") $trayRect
  [System.Windows.Forms.SendKeys]::SendWait("{ESC}")
  Start-Sleep -Milliseconds 300

  # 2. Copy minified JSON -> show Tote -> Format JSON via Ctrl+K.
  Set-ClipboardTextRetry '{"tote":"ok","n":1}'
  Start-Sleep -Milliseconds 1500
  $hwnd = Show-ToteAndFocus $toteExe
  Start-Sleep -Seconds 1
  Save-Screenshot (Join-Path $outAbs "02-windows-tote-window.png") $screen

  if ($hwnd -ne [IntPtr]::Zero) {
    [void][WinUi]::SetForegroundWindow($hwnd)
    Start-Sleep -Milliseconds 400
    [System.Windows.Forms.SendKeys]::SendWait("^k")
    Start-Sleep -Seconds 1
    [System.Windows.Forms.SendKeys]::SendWait("Format JSON")
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
    Start-Sleep -Milliseconds 1500
    $clipAfter = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if ($clipAfter -and $clipAfter.Contains('"tote": "ok"') -and ($clipAfter -split "`n").Count -ge 3) {
      $formatJsonPassed = $true
      Write-Host "Format JSON transform verified on clipboard."
    } else {
      Write-Warning "Format JSON clipboard mismatch: $clipAfter"
      $failures.Add("format-json-transform")
    }
  } else {
    Write-Warning "Could not locate visible Tote window."
    $failures.Add("tote-window-missing")
  }

  # 3. Copy sample PNG -> open editor with Ctrl+E -> arrow, blur, text, backdrop -> copy & save.
  Set-ClipboardImageRetry $samplePng
  Start-Sleep -Seconds 2
  $hwnd = Show-ToteAndFocus $toteExe
  if ($hwnd -ne [IntPtr]::Zero) {
    [void][WinUi]::SetForegroundWindow($hwnd)
    Start-Sleep -Milliseconds 400
    [System.Windows.Forms.SendKeys]::SendWait("^e")
    Start-Sleep -Seconds 2

    $rect = New-Object WinUi+RECT
    [void][WinUi]::GetWindowRect($hwnd, [ref]$rect)
    $cx = [int](($rect.Left + $rect.Right) / 2)
    $cy = [int](($rect.Top + $rect.Bottom) / 2)

    # Arrow (A)
    [System.Windows.Forms.SendKeys]::SendWait("a")
    Start-Sleep -Milliseconds 300
    [WinUi]::Drag(($cx - 130), ($cy - 50), ($cx + 20), ($cy + 10))

    # Blur / Redact (X)
    [System.Windows.Forms.SendKeys]::SendWait("x")
    Start-Sleep -Milliseconds 300
    [WinUi]::Drag(($cx - 110), ($cy + 30), ($cx + 60), ($cy + 85))

    # Text (T)
    [System.Windows.Forms.SendKeys]::SendWait("t")
    Start-Sleep -Milliseconds 300
    [WinUi]::Click(($cx + 30), ($cy - 70))
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait("Tote OK")
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait("^{ENTER}")
    Start-Sleep -Milliseconds 400

    # Backdrop popover (B) -> select preset -> close
    [System.Windows.Forms.SendKeys]::SendWait("b")
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait("{TAB}{TAB}{TAB}{TAB}{ENTER}")
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait("{ESC}")
    Start-Sleep -Milliseconds 500

    Save-Screenshot (Join-Path $outAbs "03-windows-editor.png") $screen

    # Copy flattened PNG (Ctrl+C) and verify clipboard contains an image.
    Set-ClipboardTextRetry "reset"
    Start-Sleep -Milliseconds 200
    [System.Windows.Forms.SendKeys]::SendWait("^c")
    Start-Sleep -Milliseconds 1500
    if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
      $copied = [System.Windows.Forms.Clipboard]::GetImage()
      if ($copied) {
        $copied.Save((Join-Path $outAbs "copied-from-editor.png"), [System.Drawing.Imaging.ImageFormat]::Png)
        $copied.Dispose()
        $editorCopyPngPassed = $true
        Write-Host "Editor Ctrl+C copied flattened PNG to clipboard."
      }
    }
    if (-not $editorCopyPngPassed) {
      Write-Warning "Editor Ctrl+C did not place an image on clipboard."
      $failures.Add("editor-copy-png")
    }

    # Save to clip (Ctrl+S)
    [System.Windows.Forms.SendKeys]::SendWait("^s")
    Start-Sleep -Seconds 2
    Save-Screenshot (Join-Path $outAbs "04-windows-after-save.png") $screen
  }

  # 4. Verify tote --reveal on path with spaces and commas.
  $revProc = Start-Process -FilePath $toteExe -ArgumentList "--reveal", "`"$fixtureFile`"" -PassThru
  if (-not $revProc.WaitForExit(15000)) {
    Stop-Process -Id $revProc.Id -Force -ErrorAction SilentlyContinue
    throw "tote.exe --reveal timed out"
  }
  if ($revProc.ExitCode -ne 0) { throw "tote.exe --reveal exited with $($revProc.ExitCode)" }
  Start-Sleep -Seconds 3
  Save-Screenshot (Join-Path $outAbs "05-windows-file-reveal.png") $screen

  $titles = [WinUi]::ListVisibleTitles()
  $revealWindowMatched = ($titles | Where-Object { $_ -like "*My Folder, Shots*" }).Count -gt 0
  if (-not $revealWindowMatched) {
    Write-Warning "Expected Explorer window for 'My Folder, Shots', saw: $($titles -join '; ')"
    $failures.Add("windows-explorer-reveal")
  }

  $summary = [ordered]@{
    os                  = "windows"
    formatJsonPassed    = $formatJsonPassed
    editorCopyPngPassed = $editorCopyPngPassed
    revealWindowMatched = $revealWindowMatched
    windows             = @($titles)
    failures            = @($failures)
  }
  $summaryJson = $summary | ConvertTo-Json -Depth 4
  Set-Content -Path (Join-Path $outAbs "summary.json") -Value $summaryJson -Encoding utf8
  Write-Host $summaryJson
} finally {
  $logsDir = Join-Path $env:APPDATA "dev.tote.desktop\logs"
  if (Test-Path -LiteralPath $logsDir) {
    Copy-Item -Path (Join-Path $logsDir "*") -Destination $outAbs -ErrorAction SilentlyContinue
  }
  Get-Process -Name tote -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  if ($installedMsi) {
    $uninstallLog = Join-Path $outAbs "msi-uninstall.log"
    Start-Process -FilePath "msiexec.exe" `
      -ArgumentList @("/x", "`"$artifactPath`"", "/qn", "/norestart", "/l*v", "`"$uninstallLog`"") `
      -Wait | Out-Null
  }
}

if ($failures.Count -gt 0) {
  throw "Windows visual verification reported failures: $($failures -join ', ')"
}
