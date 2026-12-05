# Clipboard snapshot/read/restore for the R2 native acceptance.
#
# Safety: the acceptance must not destroy the user's clipboard. `snapshot` only
# saves plain text when every format is text-like; if the clipboard contains
# files/images/HTML/unknown formats it reports complex=true and the caller must
# skip native clipboard tests instead of overwriting it.
#
# Usage (Windows PowerShell, STA):
#   powershell -STA -NoProfile -File scripts/native-clipboard.ps1 -Action formats
#   powershell -STA -NoProfile -File scripts/native-clipboard.ps1 -Action snapshot -Path out.txt
#   powershell -STA -NoProfile -File scripts/native-clipboard.ps1 -Action restore -Path out.txt
#   powershell -STA -NoProfile -File scripts/native-clipboard.ps1 -Action readText
#   powershell -STA -NoProfile -File scripts/native-clipboard.ps1 -Action readFiles
# Keep this file ASCII-only.

param(
  [Parameter(Mandatory = $true)][ValidateSet("formats", "snapshot", "restore", "readText", "readFiles", "writeText")][string]$Action,
  [string]$Path = "",
  [string]$Text = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms

$TEXT_FORMATS = @("Text", "UnicodeText", "System.String", "Locale", "OEMText")

function Get-Formats {
  $data = [System.Windows.Forms.Clipboard]::GetDataObject()
  if ($null -eq $data) { return @() }
  return @($data.GetFormats($false))
}

switch ($Action) {
  "formats" {
    $formats = Get-Formats
    $complex = @($formats | Where-Object { $TEXT_FORMATS -notcontains $_ }).Count -gt 0
    [pscustomobject]@{ formats = $formats; complex = $complex } | ConvertTo-Json -Compress
  }
  "snapshot" {
    $formats = Get-Formats
    $complex = @($formats | Where-Object { $TEXT_FORMATS -notcontains $_ }).Count -gt 0
    if (-not $complex) {
      $text = [System.Windows.Forms.Clipboard]::GetText()
      if ($Path) { [System.IO.File]::WriteAllText($Path, $text, (New-Object System.Text.UTF8Encoding($false))) }
      [pscustomobject]@{ complex = $false; text = $text; formats = $formats } | ConvertTo-Json -Compress
    } else {
      [pscustomobject]@{ complex = $true; formats = $formats } | ConvertTo-Json -Compress
    }
  }
  "restore" {
    $text = if ($Path) { [System.IO.File]::ReadAllText($Path) } else { "" }
    [System.Windows.Forms.Clipboard]::SetText($text)
    [pscustomobject]@{ restored = $true; length = $text.Length } | ConvertTo-Json -Compress
  }
  "readText" {
    [pscustomobject]@{ text = [System.Windows.Forms.Clipboard]::GetText() } | ConvertTo-Json -Compress
  }
  "writeText" {
    [System.Windows.Forms.Clipboard]::SetText($Text)
    [pscustomobject]@{ written = $true } | ConvertTo-Json -Compress
  }
  "readFiles" {
    $data = [System.Windows.Forms.Clipboard]::GetDataObject()
    $paths = @()
    if ($null -ne $data -and $data.GetDataPresent("FileDrop")) {
      $paths = @($data.GetData("FileDrop"))
    }
    [pscustomobject]@{
      formats = (Get-Formats)
      hasFileDrop = ($null -ne $data -and $data.GetDataPresent("FileDrop"))
      paths = $paths
    } | ConvertTo-Json -Compress
  }
}
