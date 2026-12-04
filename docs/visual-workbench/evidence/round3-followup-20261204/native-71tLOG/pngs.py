import pathlib, struct, sys, zlib
def chunk(k,s):
    v=k+s
    return struct.pack("!I",len(s))+v+struct.pack("!I",zlib.crc32(v))
out=pathlib.Path(sys.argv[1])
for name,w,h,accent in [('landscape',960,480,60),('portrait',480,800,150),('square',512,512,170),('not-yet-imported',128,192,190)]:
    data=bytearray()
    for y in range(h):
        data.append(0)
        for x in range(w):
            mark = (w//8<x<w*7//8 and h//8<y<h//4) or (w//8<x<w//2 and h//3<y<h*4//5)
            data.extend((accent if mark else (25 + x*85//w), 140 if mark else (45+y*80//h), 180 if mark else 105))
    dst=b"\x89PNG\r\n\x1a\n"+chunk(b'IHDR',struct.pack('!IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(data))+chunk(b'IEND',b'')
    (out/(name+'.png')).write_bytes(dst)
(out/'broken.png').write_bytes(b'\x89PNG\r\n\x1a\ncorrupt')

