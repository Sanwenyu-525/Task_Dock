import ctypes, re, sys

path = sys.argv[1]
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
        imports[cur].append((m.group(2), m.group(1)))

for dll, syms in imports.items():
    try:
        handle = ctypes.WinDLL(dll)
    except OSError as e:
        print('LOAD FAIL', dll, e)
        continue
    for name, ordinal in syms:
        if not name:
            print('ORDINAL-ONLY', dll, ordinal)
            continue
        try:
            getattr(handle, name)
        except AttributeError:
            print('MISSING', dll, name)
print('checked', sum(len(v) for v in imports.values()), 'imports across', len(imports), 'dlls')
