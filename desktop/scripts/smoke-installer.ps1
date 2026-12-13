param([Parameter(Mandatory=$true)][string]$Executable, [Parameter(Mandatory=$true)][string]$Root, [Parameter(Mandatory=$true)][string]$Output, [switch]$PreviewOnly)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class RodasInstallerWindow {
  public delegate bool EnumProc(IntPtr handle, IntPtr data);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint process);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr handle);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr handle, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr handle, out Rect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr handle, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool RedrawWindow(IntPtr handle, IntPtr rect, IntPtr region, uint flags);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll", EntryPoint="SendMessageW")] public static extern IntPtr Send(IntPtr handle, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll", EntryPoint="SendMessageW", CharSet=CharSet.Unicode)] public static extern IntPtr SetText(IntPtr handle, uint message, IntPtr w, string text);
  [DllImport("user32.dll", EntryPoint="SendMessageW", CharSet=CharSet.Unicode)] private static extern IntPtr ReadText(IntPtr handle, uint message, IntPtr w, StringBuilder text);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr handle, uint message, IntPtr w, IntPtr l);
  public static string Text(IntPtr handle) { var text = new StringBuilder(4096); ReadText(handle, 13, (IntPtr)text.Capacity, text); return text.ToString(); }
  public static IntPtr Find(uint process) {
    IntPtr result = IntPtr.Zero;
    EnumWindows((handle, data) => { uint owner; GetWindowThreadProcessId(handle, out owner); if (owner == process && Text(handle).StartsWith("Rodas Desktop Setup")) { result = handle; return false; } return true; }, IntPtr.Zero);
    return result;
  }
  public static IntPtr[] Children(IntPtr parent) { var result = new List<IntPtr>(); EnumChildWindows(parent, (handle, data) => { result.Add(handle); return true; }, IntPtr.Zero); return result.ToArray(); }
  public static string Class(IntPtr handle) { var text = new StringBuilder(256); GetClassName(handle, text, text.Capacity); return text.ToString(); }
}
'@

function Wait-For([scriptblock]$Check, [string]$Description = 'Installer condition') {
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  do {
    $result = & $Check
    if ($result -is [IntPtr]) {
      if ($result -ne [IntPtr]::Zero) { return $result }
    } elseif ($result) { return $result }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  throw "$Description timed out."
}

function Find-Control([IntPtr]$Window, [string]$Text = '', [string]$Class = '', [int]$Id = -1) {
  foreach ($control in [RodasInstallerWindow]::Children($Window)) {
    if (-not [RodasInstallerWindow]::IsWindowVisible($control)) { continue }
    if ($Text -and [RodasInstallerWindow]::Text($control) -notlike $Text) { continue }
    if ($Class -and [RodasInstallerWindow]::Class($control) -ne $Class) { continue }
    if ($Id -ne -1 -and [RodasInstallerWindow]::GetDlgCtrlID($control) -ne $Id) { continue }
    return $control
  }
  return [IntPtr]::Zero
}

function Click-Control([IntPtr]$Control) {
  if ($Control -eq [IntPtr]::Zero) { throw 'Missing installer control.' }
  [void][RodasInstallerWindow]::PostMessage($Control, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
}

function Assert-PageFont([IntPtr]$Window, [string]$Text) {
  $label = Find-Control $Window -Text $Text
  if ($label -eq [IntPtr]::Zero) { throw 'Missing installer page title.' }
  $font = [RodasInstallerWindow]::Send($label, 0x31, [IntPtr]::Zero, [IntPtr]::Zero)
  if ($font -eq [IntPtr]::Zero) { throw ('Missing installer title font: ' + $Text) }
}

function Save-Window([IntPtr]$Window, [string]$Name) {
  foreach ($control in [RodasInstallerWindow]::Children($Window)) {
    if (-not [RodasInstallerWindow]::IsWindowVisible($control)) { continue }
    $font = [RodasInstallerWindow]::Send($control, 0x31, [IntPtr]::Zero, [IntPtr]::Zero)
    if ($font -ne [IntPtr]::Zero) { [void][RodasInstallerWindow]::Send($control, 0x30, $font, [IntPtr]1) }
    [void][RodasInstallerWindow]::RedrawWindow($control, [IntPtr]::Zero, [IntPtr]::Zero, 0x185)
  }
  [void][RodasInstallerWindow]::RedrawWindow($Window, [IntPtr]::Zero, [IntPtr]::Zero, 0x185)
  Start-Sleep -Milliseconds 300
  $rect = New-Object RodasInstallerWindow+Rect
  [void][RodasInstallerWindow]::GetWindowRect($Window, [ref]$rect)
  if ($rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { throw 'Installer window could not be captured.' }
  $bitmap = New-Object System.Drawing.Bitmap(($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $dc = $graphics.GetHdc()
  try { [void][RodasInstallerWindow]::PrintWindow($Window, $dc, 0) }
  finally { $graphics.ReleaseHdc($dc) }
  $graphics.Dispose()
  try {
    $bitmap.Save((Join-Path $Output $Name), [System.Drawing.Imaging.ImageFormat]::Png)
    if ($Name -ne 'installer-failure.png') {
      $title = 'Make room for your next idea.'
      if ($Name -eq 'installer-progress.png') { $title = 'Preparing your workspace.' }
      if ($Name -eq 'installer-finish.png') { $title = 'Ready to build.' }
      $label = Find-Control $Window -Text $title
      $labelRect = New-Object RodasInstallerWindow+Rect
      [void][RodasInstallerWindow]::GetWindowRect($label, [ref]$labelRect)
      $ink = 0
      for ($y = [Math]::Max(0, $labelRect.Top - $rect.Top); $y -lt [Math]::Min($bitmap.Height, $labelRect.Bottom - $rect.Top); $y += 2) {
        for ($x = [Math]::Max(0, $labelRect.Left - $rect.Left); $x -lt [Math]::Min($bitmap.Width, $labelRect.Right - $rect.Left); $x += 2) {
          $pixel = $bitmap.GetPixel($x, $y)
          if ($pixel.R -gt 130 -and $pixel.G -gt 130 -and $pixel.B -gt 130) { $ink++ }
        }
      }
      if ($ink -lt 20) { throw ('Installer title did not render: ' + $title) }
    }
  }
  finally { $bitmap.Dispose() }
}

function Open-Installer([string]$Destination) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $Executable
  $info.Arguments = '/D=' + $Destination
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.WindowStyle = 'Hidden'
  $taskProcess = [System.Diagnostics.Process]::Start($info)
  $script:InstallerProcesses.Add($taskProcess)
  $window = Wait-For { [RodasInstallerWindow]::Find($taskProcess.Id) } 'Installer window'
  [void][RodasInstallerWindow]::SetWindowPos($window, [IntPtr]::Zero, -2400, -2400, 0, 0, 0x15)
  [void](Wait-For { Find-Control $window -Class 'Edit' } 'Installation folder field')
  return @{ Process = $taskProcess; Window = $window }
}

$script:InstallerProcesses = New-Object 'System.Collections.Generic.List[System.Diagnostics.Process]'
try {
  $cancelled = Open-Installer (Join-Path $Root 'cancelled')
  Assert-PageFont $cancelled.Window 'Make room for your next idea.'
  if ($PreviewOnly) { Save-Window $cancelled.Window 'installer-setup-packaged.png' }
  else { Save-Window $cancelled.Window 'installer-setup.png' }
  Click-Control (Find-Control $cancelled.Window -Id 2)
  if (-not $cancelled.Process.WaitForExit(10000)) { throw 'Cancelling setup did not close the installer.' }
  if (Test-Path -LiteralPath (Join-Path $Root 'cancelled/installed')) { throw 'Cancellation installed files.' }
  if ($PreviewOnly) { Write-Output 'Packaged installer preview passed: custom setup, folder field and cancellation.'; return }

  foreach ($launch in @($false, $true)) {
    $destination = Join-Path $Root ('destination-' + $launch)
    $fixture = Open-Installer $destination
    $window = $fixture.Window
    $path = Find-Control $window -Class 'Edit'
    [void][RodasInstallerWindow]::SetText($path, 12, [IntPtr]::Zero, 'relative-folder')
    Click-Control (Find-Control $window -Id 1)
    [void](Wait-For { Find-Control $window -Text 'Choose a full folder path*' } 'Invalid path feedback')
    [void][RodasInstallerWindow]::SetText($path, 12, [IntPtr]::Zero, $destination)
    if (-not $launch) { Click-Control (Find-Control $window -Text 'Create a &desktop shortcut') }
    Click-Control (Find-Control $window -Id 1)
    [void](Wait-For { Find-Control $window -Class 'msctls_progress32' } 'Installation progress')
    Assert-PageFont $window 'Preparing your workspace.'
    if (-not $launch) { Save-Window $window 'installer-progress.png' }
    [void](Wait-For { Find-Control $window -Text 'Ready to build.' } 'Completion page')
    Assert-PageFont $window 'Ready to build.'
    if (-not $launch) {
      Save-Window $window 'installer-finish.png'
      Click-Control (Find-Control $window -Text '&Open Rodas Desktop')
      [void](Wait-For { Find-Control $window -Text '&Done' } 'Launch toggle')
    }
    Click-Control (Find-Control $window -Id 1)
    if (-not $fixture.Process.WaitForExit(10000)) { throw 'Finishing setup did not close the installer.' }
    $installed = Join-Path $destination 'Rodas Installer Smoke'
    $shortcut = [System.IO.File]::ReadAllText((Join-Path $installed 'installed'))
    if ($shortcut -ne [string][int]$launch) { throw 'Shortcut selection was not retained.' }
    if ((Test-Path -LiteralPath (Join-Path $installed 'launch-requested')) -ne $launch) { throw 'Launch selection was not respected.' }
  }
  Write-Output 'Installer UI smoke passed: custom setup, cancellation, folder validation, progress, shortcut choice, finish and optional launch.'
} catch {
  if ($window -and $window -ne [IntPtr]::Zero) {
    foreach ($control in [RodasInstallerWindow]::Children($window)) {
      Write-Output (([RodasInstallerWindow]::Class($control)) + ' / ' + ([RodasInstallerWindow]::GetDlgCtrlID($control)) + ' / visible=' + ([RodasInstallerWindow]::IsWindowVisible($control)) + ' / ' + ([RodasInstallerWindow]::Text($control)))
    }
  }
  if ($window -and $window -ne [IntPtr]::Zero) { try { Save-Window $window 'installer-failure.png' } catch {} }
  throw
} finally {
  foreach ($taskProcess in $script:InstallerProcesses) {
    if (-not $taskProcess.HasExited) { $taskProcess.Kill(); $taskProcess.WaitForExit() }
    $taskProcess.Dispose()
  }
}
