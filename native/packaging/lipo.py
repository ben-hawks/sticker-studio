"""Merge thin Mach-O executables into a universal (fat) binary, like `lipo -create`.
usage: lipo.py out in1 in2 ..."""
import struct, sys
out, ins = sys.argv[1], sys.argv[2:]
ALIGN = 14  # 16 KiB, required for arm64
blobs = [open(p, 'rb').read() for p in ins]
header = struct.pack('>II', 0xCAFEBABE, len(blobs))
offset = 4096
entries, body = b'', b''
for b in blobs:
    magic, cputype, cpusub = struct.unpack('<IiI', b[:12])
    assert magic == 0xFEEDFACF, 'not a 64-bit Mach-O'
    offset = (offset + (1 << ALIGN) - 1) & ~((1 << ALIGN) - 1)
    entries += struct.pack('>iIIII', cputype, cpusub & 0x00ffffff, offset, len(b), ALIGN)
    body += b'\0' * (offset - 4096 - len(body)) + b
    offset += len(b)
head = header + entries
open(out, 'wb').write(head + b'\0' * (4096 - len(head)) + body)
