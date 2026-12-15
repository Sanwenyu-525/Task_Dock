$exe = "D:\Develop\task_dock\src-tauri\target\novel-delete\debug\deps\task_dock_lib-120a0acab64f5200.exe"
$dump = "D:\Develop\task_dock\src-tauri\tmp\imp-broken.txt"

$cur = $null
$pairs = New-Object System.Collections.Generic.List[object]
foreach ($line in Get-Content $dump) {
    if ($line -match '^\s{4}(\S+\.dll)\s*$') { $cur = $Matches[1] }
    elseif ($line -match '^\s+\d+\s+(\S+)\s*$' -and $cur) {
        $sym = $Matches[1]
        if ($sym -notmatch '^\.') { $pairs += [pscustomobject]@{ Dll = $cur; Sym = $sym } }
    }
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class L {
    [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)]
    public static extern IntPtr LoadLibraryEx(string p, IntPtr f, uint flags);
    [DllImport("kernel32")]
    public static extern IntPtr GetProcAddress(IntPtr h, string n);
    [DllImport("kernel32")]
    public static extern bool FreeLibrary(IntPtr h);
}
"@

$exeDir = Split-Path $exe -Parent
$sysDir = [Environment]::SystemDirectory
$cache = @{}

function Resolve($name) {
    $cand = Join-Path $exeDir $name
    if (Test-Path $cand) { return $cand }
    $cand = Join-Path $sysDir $name
    if (Test-Path $cand) { return $cand }
    return $null
}

$loaded = @{}
foreach ($p in $pairs) {
    $dll = $p.Dll
    if (-not $loaded.ContainsKey($dll)) {
        $path = Resolve $dll
        if (-not $path) { Write-Host "MISSING-DLL $dll"; $loaded[$dll] = [IntPtr]::Zero; continue }
        $h = [L]::LoadLibraryEx($path, [IntPtr]::Zero, 0)
        if ($h -eq [IntPtr]::Zero) { Write-Host "LOAD-FAIL $dll ($path) err=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
        $loaded[$dll] = $h
    }
    $h = $loaded[$dll]
    if ($h -eq [IntPtr]::Zero) { continue }
    $addr = [L]::GetProcAddress($h, $p.Sym)
    if ($addr -eq [IntPtr]::Zero) {
        Write-Host "MISSING-ENTRY $dll!$($p.Sym) err=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    }
}
Write-Host "DONE checked $($pairs.Count) pairs"
