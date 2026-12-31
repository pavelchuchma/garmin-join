"""Merge two consecutive single-session FIT activities: merge_fit.py first.fit second.fit out.fit"""
import os, struct, sys

RECORD, LAP, SESSION, ACTIVITY, EVENT = 20, 19, 18, 34, 21
FMT = {0x84: 'H', 0x86: 'I', 0x85: 'i', 0x83: 'h', 0x8B: 'H', 0x8C: 'I', 0x02: 'B', 0x00: 'B', 0x01: 'b', 0x0A: 'B'}

def crc16(data):
    t = [0x0, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
         0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400]
    c = 0
    for b in data:
        c = (c >> 4) ^ t[c & 15] ^ t[b & 15]
        c = (c >> 4) ^ t[c & 15] ^ t[b >> 4]
    return c

class Msg:
    def __init__(self, num, defn, raw, fields):
        self.num, self.defn, self.raw, self.fields = num, defn, bytearray(raw), fields
    def get(self, n):
        if n not in self.fields: return None
        off, size, bt, e = self.fields[n]
        f = FMT[bt]
        if size != struct.calcsize(f): return None
        v = struct.unpack_from(e + f, self.raw, off)[0]
        invalid = {'H': 0xFFFF, 'I': 0xFFFFFFFF, 'i': 0x7FFFFFFF, 'h': 0x7FFF, 'B': 0xFF, 'b': 0x7F}[f]
        return None if v == invalid else v
    def set(self, n, v):
        off, size, bt, e = self.fields[n]
        struct.pack_into(e + FMT[bt], self.raw, off, v)

def parse(path):
    d = open(path, 'rb').read()
    h, size = d[0], struct.unpack_from('<I', d, 4)[0]
    assert len(d) == h + size + 2 and crc16(d) == 0, 'bad size or CRC'
    pos, end, defs, out = h, h + size, {}, []
    while pos < end:
        hd = d[pos]
        assert not hd & 0x80, 'compressed timestamps not supported'
        if hd & 0x40:
            assert not hd & 0x20, 'developer fields not supported'
            e = '>' if d[pos + 2] else '<'
            num, n = struct.unpack_from(e + 'HB', d, pos + 3)
            fields, off = {}, 1
            for i in range(n):
                fn, sz, bt = d[pos + 6 + 3 * i: pos + 9 + 3 * i]
                fields[fn] = (off, sz, bt, e); off += sz
            defs[hd & 15] = (num, d[pos:pos + 6 + 3 * n], fields, off)
            pos += 6 + 3 * n
        else:
            num, raw, fields, ln = defs[hd & 15]
            out.append(Msg(num, raw, d[pos:pos + ln], fields)); pos += ln
    return d[:h], out

def main(pa, pb, po):
    head, a = parse(pa); _, b = parse(pb)
    one = lambda ms, n: next(m for m in ms if m.num == n)
    sa, sb = one(a, SESSION), one(b, SESSION)
    assert sa.defn == sb.defn and sa.get(253) <= sb.get(2)
    dist, laps, start = sa.get(9), sa.get(26), sa.get(2)
    for m in b:
        if m.num == RECORD and m.get(5) is not None: m.set(5, m.get(5) + dist)
        if m.num == LAP: m.set(254, m.get(254) + laps)
    # Session: start values stay from A, end time comes from B.
    elapsed = (sb.get(2) - start) * 1000 + sb.get(7)
    ta, tb = sa.get(8), sb.get(8)
    sa.set(253, sb.get(253)); sa.set(7, elapsed)
    for n in (8, 9, 10, 11, 26):  # timer, distance, strides, calories, laps
        sa.set(n, sa.get(n) + sb.get(n))
    recs = [m for m in a + b if m.num == RECORD]
    for n in (14, 124):  # average speed, mm/s
        if n in sa.fields: sa.set(n, round(sa.get(9) * 10 / (sa.get(8) / 1000)))
    for n in (16, 18):  # average HR, cadence
        sa.set(n, round((sa.get(n) * ta + sb.get(n) * tb) / (ta + tb)))
    for n in (15, 125, 17, 19, 29, 30):  # maxima, NE corner
        if sa.get(n) is not None and sb.get(n) is not None: sa.set(n, max(sa.get(n), sb.get(n)))
    for n in (31, 32):  # SW corner
        if sa.get(n) is not None and sb.get(n) is not None: sa.set(n, min(sa.get(n), sb.get(n)))
    act = one(b, ACTIVITY); act.set(0, ta + tb)
    session_end = lambda m: m.num == EVENT and m.get(0) == 8
    out = [m for m in a if m.num not in (SESSION, ACTIVITY) and not session_end(m)]
    out += [m for m in b if m.num not in (0, 49, 12, SESSION, ACTIVITY)] + [sa, act]
    body, cur = bytearray(), {}
    for m in out:
        l = m.raw[0] & 15
        if cur.get(l) != m.defn: body += m.defn; cur[l] = m.defn
        body += m.raw
    head = bytearray(head); struct.pack_into('<I', head, 4, len(body))
    if len(head) >= 14: struct.pack_into('<H', head, 12, crc16(head[:12]))
    data = bytes(head + body)
    assert not os.path.exists(po), 'output exists'
    open(po, 'wb').write(data + struct.pack('<H', crc16(data)))

main(*sys.argv[1:4])
