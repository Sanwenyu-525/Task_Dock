param([string]$Exe)

$bytes = [System.IO.File]::ReadAllBytes($Exe)
$br = [System.IO.BinaryReader]::new([System.IO.MemoryStream]::new($bytes))

function RvaToOff($rva, $sections) {
    foreach ($s in $sections) {
        $vs = [Math]::Max($s.VirtualSize, $s.RawSize)
        if ($rva -ge $s.VirtualAddress -and $rva -lt ($s.VirtualAddress + $vs)) {
            return $rva - $s.VirtualAddress + $s.RawPtr
        }
    }
    return -1
}

$pe = [BitConverter]::ToInt32($bytes, 0x3C)
$machine = [BitConverter]::ToUInt16($bytes, $pe + 4)
$numSec = [BitConverter]::ToUInt16($bytes, $pe + 6)
$optSize = [BitConverter]::ToUInt16($bytes, $pe + 20)
$opt = $pe + 24
$magic = [BitConverter]::ToUInt16($bytes, $opt)
$is64 = $magic -eq 0x20B
$ddOff = if ($is64) { $opt + 112 } else { $opt + 96 }
$importRva = [BitConverter]::ToUInt32($bytes, $ddOff + 1 * 8)

$secOff = $opt + $optSize
$sections = @()
for ($i = 0; $i -lt $numSec; $i++) {
    $so = $secOff + $i * 40
    $sections += [pscustomobject]@{
        VirtualSize = [BitConverter]::ToUInt32($bytes, $so + 8)
        VirtualAddress = [BitConverter]::ToUInt32($bytes, $so + 12)
        RawSize = [BitConverter]::ToUInt32($bytes, $so + 16)
        RawPtr = [BitConverter]::ToUInt32($bytes, $so + 20)
    }
}

function ReadAscii($off) {
    $end = $off
    while ($end -lt $bytes.Length -and $bytes[$end] -ne 0) { $end++ }
    return [System.Text.Encoding]::ASCII.GetString($bytes, $off, $end - $off)
}

$exeDir = Split-Path $Exe -Parent
$searchDirs = @($exeDir, "$env:SystemRoot\System32", "$env:SystemRoot")
foreach ($p in ($env:PATH -split ';')) { if ($p) { $searchDirs += $p } }

function Resolve-Dll($name) {
    foreach ($d in $searchDirs) {
        $cand = Join-Path $d $name
        if (Test-Path $cand) { return $cand }
    }
    return $null
}

function Get-ExportNames($dll) {
    $b = [System.IO.File]::ReadAllBytes($dll)
    $p2 = [BitConverter]::ToInt32($b, 0x3C)
    $opt2 = $p2 + 24
    $magic2 = [BitConverter]::ToUInt16($b, $opt2)
    $dd2 = if ($magic2 -eq 0x20B) { $opt2 + 112 } else { $opt2 + 96 }
    $expRva = [BitConverter]::ToUInt32($b, $dd2 + 0)
    if ($expRva -eq 0) { return @() }
    $nSec2 = [BitConverter]::ToUInt16($b, $p2 + 6)
    $optSize2 = [BitConverter]::ToUInt16($b, $p2 + 20)
    $secOff2 = $opt2 + $optSize2
    $secs2 = @()
    for ($i = 0; $i -lt $nSec2; $i++) {
        $so = $secOff2 + $i * 40
        $secs2 += [pscustomobject]@{
            VirtualSize = [BitConverter]::ToUInt32($b, $so + 8)
            VirtualAddress = [BitConverter]::ToUInt32($b, $so + 12)
            RawSize = [BitConverter]::ToUInt32($b, $so + 16)
            RawPtr = [BitConverter]::ToUInt32($b, $so + 20)
        }
    }
    function Rva2($rva) {
        foreach ($s in $secs2) {
            $vs = [Math]::Max($s.VirtualSize, $s.RawSize)
            if ($rva -ge $s.VirtualAddress -and $rva -lt ($s.VirtualAddress + $vs)) {
                return $rva - $s.VirtualAddress + $s.RawPtr
            }
        }
        return -1
    }
    $expOff = Rva2 $expRva
    $numNames = [BitConverter]::ToUInt32($b, $expOff + 24)
    $addrNames = [BitConverter]::ToUInt32($b, $expOff + 32)
    $names = @()
    for ($i = 0; $i -lt $numNames; $i++) {
        $nrva = [BitConverter]::ToUInt32($b, (Rva2 $addrNames) + $i * 4)
        $noff = Rva2 $nrva
        $end = $noff
        while ($end -lt $b.Length -and $b[$end] -ne 0) { $end++ }
        $names += [System.Text.Encoding]::ASCII.GetString($b, $noff, $end - $noff)
    }
    return $names
}

$impOff = RvaToOff $importRva $sections
$idx = 0
while ($true) {
    $d = $impOff + $idx * 20
    $orig = [BitConverter]::ToUInt32($bytes, $d)
    $nameRva = [BitConverter]::ToUInt32($bytes, $d + 4)
    $first = [BitConverter]::ToUInt32($bytes, $d + 16)
    if ($orig -eq 0 -and $nameRva -eq 0 -and $first -eq 0) { break }
    $dllName = ReadAscii (RvaToOff $nameRva $sections)
    $dllPath = Resolve-Dll $dllName
    if (-not $dllPath) {
        Write-Host "MISSING DLL: $dllName"
        $idx++; continue
    }
    $exports = Get-ExportNames $dllPath
    $thunkRva = if ($orig -ne 0) { $orig } else { $first }
    $thunkOff = RvaToOff $thunkRva $sections
    $miss = @()
    $j = 0
    while ($true) {
        $entry = if ($is64) { [BitConverter]::ToUInt64($bytes, $thunkOff + $j * 8) } else { [BitConverter]::ToUInt32($bytes, $thunkOff + $j * 4) }
        if ($entry -eq 0) { break }
        if (($entry -band 0x8000000000000000) -eq 0) {
            $nRva = [uint32]($entry -band 0x7FFFFFFF)
            $nOff = RvaToOff $nRva $sections
            $end = $nOff
            while ($end -lt $bytes.Length -and $bytes[$end] -ne 0) { $end++ }
            $fn = [System.Text.Encoding]::ASCII.GetString($bytes, $nOff + 2, $end - $nOff - 2)
            if ($exports -notcontains $fn) { $miss += $fn }
        }
        $j++
    }
    if ($miss.Count -gt 0) {
        Write-Host "DLL $dllName ($dllPath) MISSING ENTRIES:"
        $miss | ForEach-Object { Write-Host "   $_" }
    } else {
        Write-Host "OK  $dllName"
    }
    $idx++
}
