param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("list", "close", "capture", "explorer-selection", "focus")]
    [string]$Action,
    [string]$Hwnd = "0",
    [string]$Path = "",
    [string]$OutFile = ""
)

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class WinProbe {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);

    [DllImport("user32.dll")]
    public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
}
'@

function Get-WindowList {
    $items = [System.Collections.Generic.List[object]]::new()
    $processNames = @{}
    $callback = [WinProbe+EnumWindowsProc]{
        param([IntPtr]$window, [IntPtr]$state)
        try {
            if (-not [WinProbe]::IsWindowVisible($window)) { return $true }
            $length = [WinProbe]::GetWindowTextLength($window)
            $title = [System.Text.StringBuilder]::new(([Math]::Max($length, 0) + 1) * 2)
            [void][WinProbe]::GetWindowText($window, $title, $title.Capacity)
            $text = $title.ToString().Trim()
            $class = [System.Text.StringBuilder]::new(256)
            [void][WinProbe]::GetClassName($window, $class, $class.Capacity)
            $className = $class.ToString()
            # 「打开方式」真实对话框使用 Open With 类且没有标题；不能因空标题丢掉。
            if (-not $text -and $className -ne "Open With") { return $true }
            $processId = [uint32]0
            [void][WinProbe]::GetWindowThreadProcessId($window, [ref]$processId)
            if (-not $processNames.ContainsKey([int]$processId)) {
                $processNames[[int]$processId] = (Get-Process -Id $processId -ErrorAction SilentlyContinue).ProcessName
            }
            $rect = [WinProbe+RECT]::new()
            [void][WinProbe]::GetWindowRect($window, [ref]$rect)
            $items.Add([pscustomobject]@{
                hwnd = $window.ToInt64()
                pid = [int]$processId
                process = $processNames[[int]$processId]
                title = $text
                class = $class.ToString()
                x = $rect.Left
                y = $rect.Top
                width = $rect.Right - $rect.Left
                height = $rect.Bottom - $rect.Top
            })
        } catch {
            # 单个窗口读取失败不终止枚举（权限/进程已退出）。
        }
        return $true
    }
    [void][WinProbe]::EnumWindows($callback, [IntPtr]::Zero)
    # 真实「Open With」窗口有时不在 EnumWindows 的当前桌面枚举结果里，
    # 但它是前台窗口；显式补一条，避免把真实对话框误判为“没有新窗口”。
    $foreground = [WinProbe]::GetForegroundWindow()
    if ($foreground -ne [IntPtr]::Zero) {
        $fgClass = [System.Text.StringBuilder]::new(256)
        [void][WinProbe]::GetClassName($foreground, $fgClass, $fgClass.Capacity)
        if ($fgClass.ToString() -eq "Open With" -and -not ($items | Where-Object { $_.hwnd -eq $foreground.ToInt64() })) {
            $fgPid = [uint32]0
            [void][WinProbe]::GetWindowThreadProcessId($foreground, [ref]$fgPid)
            $fgLength = [WinProbe]::GetWindowTextLength($foreground)
            $fgTitle = [System.Text.StringBuilder]::new(([Math]::Max($fgLength, 0) + 1) * 2)
            [void][WinProbe]::GetWindowText($foreground, $fgTitle, $fgTitle.Capacity)
            $fgRect = [WinProbe+RECT]::new()
            [void][WinProbe]::GetWindowRect($foreground, [ref]$fgRect)
            $items.Add([pscustomobject]@{
                hwnd = $foreground.ToInt64()
                pid = [int]$fgPid
                process = (Get-Process -Id $fgPid -ErrorAction SilentlyContinue).ProcessName
                title = $fgTitle.ToString().Trim()
                class = $fgClass.ToString()
                x = $fgRect.Left
                y = $fgRect.Top
                width = $fgRect.Right - $fgRect.Left
                height = $fgRect.Bottom - $fgRect.Top
            })
        }
    }
    return $items
}

switch ($Action) {
    "list" {
        $items = @(Get-WindowList)
        if ($items.Count -eq 0) {
            "[]"
        } else {
            ConvertTo-Json -InputObject $items -Compress -Depth 4
        }
    }
    "close" {
        $handle = [IntPtr][int64]$Hwnd
        $ok = [WinProbe]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        [pscustomobject]@{ ok = $ok; hwnd = $Hwnd } | ConvertTo-Json -Compress
    }
    "capture" {
        Add-Type -AssemblyName System.Drawing
        $handle = [IntPtr][int64]$Hwnd
        $rect = [WinProbe+RECT]::new()
        if (-not [WinProbe]::GetWindowRect($handle, [ref]$rect)) {
            throw "无法读取窗口矩形: $Hwnd"
        }
        $width = $rect.Right - $rect.Left
        $height = $rect.Bottom - $rect.Top
        if ($width -le 0 -or $height -le 0) {
            throw "窗口尺寸无效: ${width}x${height}"
        }
        $bitmap = [System.Drawing.Bitmap]::new($width, $height)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $hdc = $graphics.GetHdc()
        try {
            $ok = [WinProbe]::PrintWindow($handle, $hdc, 2)
        } finally {
            $graphics.ReleaseHdc($hdc)
            $graphics.Dispose()
        }
        try {
            $bitmap.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $bitmap.Dispose()
        }
        [pscustomobject]@{ ok = $ok; hwnd = $Hwnd; file = $OutFile; width = $width; height = $height } | ConvertTo-Json -Compress
    }
    "focus" {
        $handle = [IntPtr][int64]$Hwnd
        if ($handle -eq [IntPtr]::Zero) { throw "focus 需要 -Hwnd" }
        [void][WinProbe]::ShowWindow($handle, 9)
        [void][WinProbe]::BringWindowToTop($handle)
        $foreground = [WinProbe]::GetForegroundWindow()
        $foregroundPid = [uint32]0
        $foregroundThread = [WinProbe]::GetWindowThreadProcessId($foreground, [ref]$foregroundPid)
        $currentThread = [WinProbe]::GetCurrentThreadId()
        $attached = $false
        if ($foregroundThread -ne 0 -and $foregroundThread -ne $currentThread) {
            $attached = [WinProbe]::AttachThreadInput($currentThread, $foregroundThread, $true)
        }
        try {
            [void][WinProbe]::SetForegroundWindow($handle)
            [WinProbe]::SwitchToThisWindow($handle, $true)
        } finally {
            if ($attached) {
                [void][WinProbe]::AttachThreadInput($currentThread, $foregroundThread, $false)
            }
        }
        Start-Sleep -Milliseconds 350
        $now = [WinProbe]::GetForegroundWindow()
        [pscustomobject]@{
            ok = $now -eq $handle
            hwnd = $Hwnd
            foreground = $now.ToInt64()
        } | ConvertTo-Json -Compress
    }
    "explorer-selection" {
        $expected = [System.IO.Path]::GetFullPath($Path)
        $folderExpected = [System.IO.Path]::GetDirectoryName($expected)
        $matches = [System.Collections.Generic.List[object]]::new()
        $shell = New-Object -ComObject Shell.Application
        foreach ($window in @($shell.Windows())) {
            try {
                $folder = $window.Document.Folder.Self.Path
                if ([string]::Equals($folder, $folderExpected, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $selected = @($window.Document.SelectedItems() | ForEach-Object { $_.Path })
                    if ($selected -contains $expected) {
                        $matches.Add([pscustomobject]@{
                            title = $window.LocationName
                            folder = $folder
                            selected = @($selected)
                        })
                    }
                }
            } catch {
                # 非文件资源管理器窗口或已关闭，跳过。
            }
        }
        [pscustomobject]@{ ok = $matches.Count -gt 0; count = $matches.Count; matches = @($matches) } |
            ConvertTo-Json -Compress -Depth 5
    }
}
