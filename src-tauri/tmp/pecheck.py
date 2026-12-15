import pefile, ctypes
p=pefile.PE(r'D:\Develop\task_dock\src-tauri\target\debug\deps\task_dock_lib-3ba143d4234e1361.exe')
for e in p.DIRECTORY_ENTRY_IMPORT:
    dll=e.dll.decode(errors='ignore')
    try:
        h=ctypes.WinDLL(dll)
    except OSError as ex:
        print('LOAD FAIL',dll,ex); continue
    for imp in e.imports:
        if imp.name:
            try:
                getattr(h, imp.name.decode(errors='ignore'))
            except AttributeError:
                print('MISSING',dll,imp.name.decode(errors='ignore'))
