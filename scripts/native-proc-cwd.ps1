# Read the real current directory of Windows processes (PEB -> RTL_USER_PROCESS_PARAMETERS).
#
# Why: terminal windows launched by Windows Terminal / conhost do not expose the
# shell's working directory through the window title, and the acceptance run must
# not type into an existing terminal tab. Reading the process PEB gives the actual
# CWD the shell was started in, without touching the user's windows or clipboard.
#
# Usage:
#   powershell -NoProfile -File scripts/native-proc-cwd.ps1 -ProcessIds 123,456
#
# Output: JSON array [{ "pid": 123, "cwd": "D:\\dir\\", "error": null }, ...]
# Supports both x64 and WOW64 (32-bit) target processes.
# Keep this file ASCII-only: Windows PowerShell 5.1 reads .ps1 as ANSI without BOM.

param(
  [Parameter(Mandatory = $true)][string]$ProcessIds
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ids = $ProcessIds -split ',' | ForEach-Object { [int]$_ }

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class ProcCwd {
  [StructLayout(LayoutKind.Sequential)]
  public struct PBI {
    public IntPtr ExitStatus;
    public IntPtr Peb;
    public IntPtr Affinity;
    public IntPtr Priority;
    public IntPtr Pid;
    public IntPtr Parent;
  }

  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, ref PBI pbi, int len, out int ret);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr h, IntPtr addr, byte[] buf, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr h, out bool wow64);

  static byte[] ReadBytes(IntPtr h, IntPtr addr, int size) {
    byte[] b = new byte[size];
    IntPtr got;
    if (!ReadProcessMemory(h, addr, b, (IntPtr)size, out got) || got.ToInt32() < size) {
      throw new Exception("read memory failed");
    }
    return b;
  }

  static IntPtr ReadPtr64(IntPtr h, IntPtr addr) {
    return (IntPtr)BitConverter.ToInt64(ReadBytes(h, addr, 8), 0);
  }

  static IntPtr ReadPtr32(IntPtr h, IntPtr addr) {
    return (IntPtr)BitConverter.ToUInt32(ReadBytes(h, addr, 4), 0);
  }

  public static string Get(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid);
    if (h == IntPtr.Zero) throw new Exception("OpenProcess failed");
    try {
      bool wow64;
      IsWow64Process(h, out wow64);
      PBI pbi = new PBI();
      int ret;
      int st = NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(pbi), out ret);
      if (st != 0) throw new Exception("NtQueryInformationProcess failed: " + st);
      IntPtr peb = pbi.Peb;
      if (peb == IntPtr.Zero) throw new Exception("PEB is null");

      IntPtr parms;
      IntPtr curdir;
      int lenOffset;
      int bufOffset;
      bool ptr32;
      if (wow64) {
        parms = ReadPtr32(h, (IntPtr)(peb.ToInt64() + 0x10));
        curdir = (IntPtr)(parms.ToInt64() + 0x24);
        lenOffset = 0;
        bufOffset = 8;
        ptr32 = true;
      } else {
        parms = ReadPtr64(h, (IntPtr)(peb.ToInt64() + 0x20));
        curdir = (IntPtr)(parms.ToInt64() + 0x38);
        lenOffset = 0;
        bufOffset = 8;
        ptr32 = false;
      }

      byte[] uni = ReadBytes(h, curdir, 16);
      ushort len = BitConverter.ToUInt16(uni, lenOffset);
      IntPtr buf = ptr32
        ? (IntPtr)BitConverter.ToUInt32(uni, bufOffset)
        : (IntPtr)BitConverter.ToInt64(uni, bufOffset);
      if (len == 0) return "";
      byte[] path = ReadBytes(h, buf, len);
      return Encoding.Unicode.GetString(path);
    } finally {
      CloseHandle(h);
    }
  }
}
"@

$result = foreach ($id in $ids) {
  $cwd = $null
  $errorText = $null
  try {
    $cwd = [ProcCwd]::Get($id)
  } catch {
    $errorText = $_.Exception.Message
  }
  [pscustomobject]@{ pid = $id; cwd = $cwd; error = $errorText }
}

ConvertTo-Json -InputObject @($result) -Compress
