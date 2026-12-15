import ctypes, re, sys
from ctypes import wintypes

path = sys.argv[1]
k32 = ctypes.WinDLL('kernel32', use_last_error=True)
k32.LoadLibraryW.argtypes = [wintypes.LPCWSTR]
k32.LoadLibraryW.restype = wintypes.HMODULE
k32.GetProcAddress.argtypes = [wintypes.HMODULE, ctypes.c_char_p]
k32.GetProcAddress.restype = ctypes.c_void_p
k32.GetModuleFileNameW.argtypes = [wintypes.HMODULE, wintypes.LPWSTR, wintypes.DWORD]

lines = open(path, encoding='utf-8', errors='ignore').read().splitlines()
cur = None
imports = {}
for line in lines:
    m = re.match(r'\s*DLL Name:\s*(\S+)', line)
    if m:
        cur = m.group(1)
        imports.setdefault(cur, [])
        continue
    if cur is None:
        continue
    m = re.match(r'\s+[0-9a-f]+\s+(\d+)\s+(\S*)\s*$', line)
    if m:
        imports[cur].append((m.group(1), m.group(2)))

bad = 0
for dll, syms in imports.items():
    mod = k32.LoadLibraryW(dll)
    if not mod:
        print('LOAD FAIL', dll, ctypes.get_last_error())
        bad += 1
        continue
    buf = ctypes.create_unicode_buffer(1024)
    k32.GetModuleFileNameW(mod, buf, 1024)
    print('DLL', dll, '->', buf.value, len(syms))
    for ordinal, name in syms:
        if not name:
            print('  ORDINAL-ONLY', ordinal)
            continue
        if not k32.GetProcAddress(mod, name.encode()):
            print('  MISSING', name)
            bad += 1
print('bad', bad, 'of', sum(len(v) for v in imports.values()))
