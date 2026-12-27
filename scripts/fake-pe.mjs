// Made-up Windows programs for the tests: just enough of one for Himo to read a game's version,
// or what a script extender's .dll plugin says about itself. They don't run.

/** A 64-bit PE file with one section, filled by `fill(bytes, rva)`, which returns its data directories. */
function pe(size, fill) {
  const RVA = 0x1000
  const RAW = 0x400
  const b = Buffer.alloc(RAW + size)
  b.write('MZ', 0, 'latin1')
  b.writeUInt32LE(0x80, 60)
  b.write('PE\0\0', 0x80, 'latin1')
  b.writeUInt16LE(0x8664, 0x84)
  b.writeUInt16LE(1, 0x86)
  b.writeUInt32LE(1750000000, 0x88)
  b.writeUInt16LE(240, 0x94)
  const optional = 0x98
  b.writeUInt16LE(0x20b, optional)
  const section = optional + 240
  b.write('.data', section, 'latin1')
  b.writeUInt32LE(size, section + 8)
  b.writeUInt32LE(RVA, section + 12)
  b.writeUInt32LE(size, section + 16)
  b.writeUInt32LE(RAW, section + 20)
  const dirs = fill(b.subarray(RAW), RVA)
  for (const [i, [rva, length]] of Object.entries(dirs)) {
    b.writeUInt32LE(rva, optional + 112 + i * 8)
    b.writeUInt32LE(length, optional + 116 + i * 8)
  }
  return b
}

/** A program with this file version ("1.11.240.0"). */
export function fakeExe(version) {
  const [a, b, c, d] = version.split('.').map(Number)
  return pe(0x200, (s, rva) => {
    s.writeUInt32LE(0xfeef04bd, 0x40)
    s.writeUInt32LE(0x10000, 0x44)
    s.writeUInt32LE((a << 16) | b, 0x48)
    s.writeUInt32LE((c << 16) | d, 0x4c)
    return { 2: [rva, 0x200] }
  })
}

/** A .dll exporting these names; the one ending in _Version points at `data`; `text` is somewhere in it. */
export function fakeDll(names, data = Buffer.alloc(0), text = '') {
  return pe(0x1000, (s, rva) => {
    const [functions, nameAt, ordinals, strings, dataAt] = [0x40, 0x80, 0xc0, 0x100, 0x400]
    s.writeUInt32LE(names.length, 20)
    s.writeUInt32LE(names.length, 24)
    s.writeUInt32LE(rva + functions, 28)
    s.writeUInt32LE(rva + nameAt, 32)
    s.writeUInt32LE(rva + ordinals, 36)
    let at = strings
    for (const [i, name] of names.entries()) {
      s.writeUInt32LE(name.endsWith('_Version') ? rva + dataAt : rva + 0xf00, functions + i * 4)
      s.writeUInt32LE(rva + at, nameAt + i * 4)
      s.writeUInt16LE(i, ordinals + i * 2)
      at += s.write(`${name}\0`, at, 'latin1')
    }
    data.copy(s, dataAt)
    s.write(text, 0xe00, 'latin1')
    return { 0: [rva, 40] }
  })
}

const packed = (version) => { const [a, b, c, d = 0] = version.split('.').map(Number); return ((a << 24) | (b << 16) | (c << 4) | d) >>> 0 }

/** F4SEPluginVersionData: the versions it works with, or flags saying it isn't tied to one. */
export function f4seData({ address = 0, structure = 0, versions = [] } = {}) {
  const d = Buffer.alloc(900)
  d.writeUInt32LE(1, 0)
  d.writeUInt32LE(address, 520)
  d.writeUInt32LE(structure, 524)
  versions.forEach((v, i) => d.writeUInt32LE(packed(v), 528 + i * 4))
  return d
}

/** A Bethesda plugin (.esp): its header record, with these masters and flags. */
export function fakePlugin(masters = [], flags = 0) {
  const sub = (type, data) => { const h = Buffer.alloc(6); h.write(type, 0, 'latin1'); h.writeUInt16LE(data.length, 4); return Buffer.concat([h, data]) }
  const subs = Buffer.concat([sub('HEDR', Buffer.alloc(12)), ...masters.flatMap((m) => [sub('MAST', Buffer.from(`${m}\0`, 'latin1')), sub('DATA', Buffer.alloc(8))])])
  const head = Buffer.alloc(24)
  head.write('TES4', 0, 'latin1')
  head.writeUInt32LE(subs.length, 4)
  head.writeUInt32LE(flags, 8)
  return Buffer.concat([head, subs])
}
