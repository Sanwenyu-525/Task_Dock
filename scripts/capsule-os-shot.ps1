Add-Type -AssemblyName System.Drawing
Add-Type -Namespace Shot -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
[DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr hWnd, out int pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
public struct RECT { public int L, T, R, B; }
'@
# 抓「桌面真实合成结果」：胶囊窗口按 DWM 合成后的样子（含亚克力底/透明）。
$found = New-Object System.Collections.ArrayList
$cb = [Shot.W+EnumWindowsProc]{
  param($h, $l)
  $p = 0
  [Shot.W]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
  $nm = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName
  if ($nm -eq 'task-dock' -and [Shot.W]::IsWindowVisible($h)) {
    $r = New-Object Shot.W+RECT
    [Shot.W]::GetWindowRect($h, [ref]$r) | Out-Null
    $w = $r.R - $r.L; $hh = $r.B - $r.T
    if ($w -eq 544 -and $hh -eq 536) { $found.Add($r) | Out-Null }
  }
  return $true
}
[Shot.W]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
if ($found.Count -eq 0) { "no 544x536 window"; exit 0 }
$target = $found[0]
"rect: $($target.L),$($target.T) - $($target.R),$($target.B)"
$bmp = New-Object System.Drawing.Bitmap 544, 536
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($target.L, $target.T, 0, 0, $bmp.Size)
$out = "D:\Develop\task_dock\tmp\capsule-os-shot.png"
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"saved $out"