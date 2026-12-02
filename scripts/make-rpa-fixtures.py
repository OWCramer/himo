# Makes the small Ren'Py archives in tests/fixtures (python3 scripts/make-rpa-fixtures.py).
# Written the way Ren'Py writes them: a header, the files, then a zlib'd pickle of the index.
import pickle, zlib

FILES = {
    "images/bg room.png": bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005fe02fe0dc72d230000000049454e44ae426082"),
    "script.rpy": "label start:\n    \"Hello.\"\n".encode(),
    "../escape.txt": b"should not leave the folder",
}

def write(name, version, protocol, key, prefix_as):
    body = b""
    index = {}
    start = 51  # header length, padded
    for path, data in FILES.items():
        offset = start + len(body)
        prefix = data[:4]
        rest = data[4:]
        body += rest
        p = prefix if prefix_as == "bytes" else prefix.decode("latin1")
        if version == "RPA-2.0":
            index[path] = [(offset, len(data), p)]
        else:
            index[path] = [(offset ^ key, len(data) ^ key, p)]
    index_off = start + len(body)
    if version == "RPA-2.0":
        header = f"RPA-2.0 {index_off:016x}\n"
    elif version == "RPA-3.2":
        header = f"RPA-3.2 {index_off:016x} 00000000 {key:08x}\n"
    else:
        header = f"RPA-3.0 {index_off:016x} {key:08x}\n"
    header = header.encode().ljust(start - 1, b" ")[: start - 1] + b"\n" if len(header) < start else header.encode()
    assert len(header) == start, (name, len(header))
    with open(f"tests/fixtures/{name}", "wb") as f:
        f.write(header + body + zlib.compress(pickle.dumps(index, protocol)))

write("renpy8.rpa", "RPA-3.0", 5, 0x42424242, "bytes")
write("renpy7.rpa", "RPA-3.0", 2, 0xDEADBEEF, "str")
write("renpy32.rpa", "RPA-3.2", 4, 0x0BADF00D, "bytes")
write("renpy6.rpa", "RPA-2.0", 2, 0, "str")
