"""Join consecutive single-session FIT activities: merge_fit.py first.fit second.fit [more.fit ...] out.fit

site/fit.js is the browser version of the same code; both must give identical bytes.
"""
import math
import struct
import sys

FILE_ID, SPORT, SESSION, LAP, RECORD, EVENT, ACTIVITY, FILE_CREATOR = 0, 12, 18, 19, 20, 21, 34, 49
ONCE_PER_FILE = (FILE_ID, FILE_CREATOR, SPORT, SESSION, ACTIVITY)
TIMESTAMP, MESSAGE_INDEX = 253, 254
START_TIME, ELAPSED, TIMER, DISTANCE, NUM_LAPS = 2, 7, 8, 9, 26  # session fields
RECORD_DISTANCE = 5

SUMS = (TIMER, DISTANCE, 10, 11, 13, 22, 23, NUM_LAPS, 48, 59)  # strides, calories, ascent, work, moving time
AVERAGES = (16, 18, 20, 57)  # heart rate, cadence, power, temperature
MAXIMA = (15, 125, 17, 19, 21, 58, 50, 128, 29, 30)  # speed, HR, cadence, power, temperature, altitude, NE corner
MINIMA = (71, 127, 31, 32)  # altitude, SW corner
AVG_SPEED = (14, 124)
END_POSITION = (38, 39)

# base type: (struct code, invalid value)
TYPES = {0x00: ('B', 0xFF), 0x02: ('B', 0xFF), 0x0A: ('B', 0), 0x01: ('b', 0x7F),
         0x84: ('H', 0xFFFF), 0x8B: ('H', 0), 0x83: ('h', 0x7FFF),
         0x86: ('I', 0xFFFFFFFF), 0x8C: ('I', 0), 0x85: ('i', 0x7FFFFFFF)}


def crc16(data):
    table = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
             0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400]
    crc = 0
    for b in data:
        crc = (crc >> 4) ^ table[crc & 15] ^ table[b & 15]
        crc = (crc >> 4) ^ table[crc & 15] ^ table[b >> 4]
    return crc


def half_up(x):
    return math.floor(x + 0.5)


class Message:
    def __init__(self, num, definition, raw, fields):
        self.num, self.definition, self.raw, self.fields = num, definition, bytearray(raw), fields

    def _field(self, n):
        if n not in self.fields:
            return None
        offset, size, base_type, endian = self.fields[n]
        code, invalid = TYPES.get(base_type, (None, None))
        if code is None or size != struct.calcsize(code):
            return None
        return endian + code, offset, invalid

    def get(self, n):
        field = self._field(n)
        if field is None:
            return None
        value = struct.unpack_from(field[0], self.raw, field[1])[0]
        return None if value == field[2] else value

    def set(self, n, value):
        field = self._field(n)
        if field is not None:
            struct.pack_into(field[0], self.raw, field[1], value)


def parse(data):
    if len(data) < 14 or data[8:12] != b'.FIT':
        raise ValueError('not a FIT file')
    header_size, size = data[0], struct.unpack_from('<I', data, 4)[0]
    if len(data) != header_size + size + 2 or crc16(data) != 0:
        raise ValueError('damaged FIT file')
    pos, end, definitions, messages = header_size, header_size + size, {}, []
    while pos < end:
        head = data[pos]
        if head & 0x80:
            raise ValueError('compressed timestamps are not supported')
        if head & 0x40:
            endian = '>' if data[pos + 2] else '<'
            num, count = struct.unpack_from(endian + 'HB', data, pos + 3)
            fields, offset, p = {}, 1, pos + 6
            for _ in range(count):
                fields[data[p]] = (offset, data[p + 1], data[p + 2], endian)
                offset += data[p + 1]
                p += 3
            if head & 0x20:  # developer fields: only their length matters
                dev_count, p = data[p], p + 1
                for _ in range(dev_count):
                    offset += data[p + 1]
                    p += 3
            definitions[head & 15] = (num, data[pos:p], fields, offset)
            pos = p
        else:
            num, definition, fields, length = definitions[head & 15]
            messages.append(Message(num, definition, data[pos:pos + length], fields))
            pos += length
    return data[:header_size], messages


def only(messages, num):
    found = [m for m in messages if m.num == num]
    if len(found) != 1:
        raise ValueError('only activities with exactly one session are supported')
    return found[0]


def merge_session(a, b):
    """Extend session a by session b; the start values stay from a."""
    time_a, time_b = a.get(TIMER) or 0, b.get(TIMER) or 0
    a.set(TIMESTAMP, b.get(TIMESTAMP))
    a.set(ELAPSED, (b.get(START_TIME) - a.get(START_TIME)) * 1000 + b.get(ELAPSED))

    def both(fields, combine):
        for n in fields:
            x, y = a.get(n), b.get(n)
            if x is not None and y is not None:
                a.set(n, combine(x, y))
            elif y is not None:
                a.set(n, y)

    both(AVERAGES, lambda x, y: half_up((x * time_a + y * time_b) / (time_a + time_b)))
    both(SUMS, lambda x, y: x + y)
    both(MAXIMA, max)
    both(MINIMA, min)
    both(END_POSITION, lambda x, y: y)
    if a.get(DISTANCE) is not None and a.get(TIMER):
        for n in AVG_SPEED:
            if a.get(n) is not None:
                a.set(n, half_up(a.get(DISTANCE) * 10000 / a.get(TIMER)))


def is_session_end(m):
    return m.num == EVENT and m.get(0) == 8


def join_two(data_a, data_b):
    header, a = parse(data_a)
    _, b = parse(data_b)
    session_a, session_b, activity = only(a, SESSION), only(b, SESSION), only(b, ACTIVITY)
    only(a, ACTIVITY)
    if session_b.get(START_TIME) < session_a.get(START_TIME) + session_a.get(ELAPSED) // 1000:
        raise ValueError('activities overlap or are in the wrong order')

    distance = session_a.get(DISTANCE) or 0
    laps = sum(m.num == LAP for m in a)
    for m in b:
        if m.num == RECORD and m.get(RECORD_DISTANCE) is not None:
            m.set(RECORD_DISTANCE, m.get(RECORD_DISTANCE) + distance)
        if m.num == LAP and m.get(MESSAGE_INDEX) is not None:
            m.set(MESSAGE_INDEX, m.get(MESSAGE_INDEX) + laps)
    merge_session(session_a, session_b)
    activity.set(0, session_a.get(TIMER))

    out = [m for m in a if m.num not in (SESSION, ACTIVITY) and not is_session_end(m)]
    out += [m for m in b if m.num not in ONCE_PER_FILE] + [session_a, activity]
    body, current = bytearray(), {}
    for m in out:
        local = m.raw[0] & 15
        if current.get(local) != m.definition:
            body += m.definition
            current[local] = m.definition
        body += m.raw
    header = bytearray(header)
    struct.pack_into('<I', header, 4, len(body))
    if len(header) >= 14:
        struct.pack_into('<H', header, 12, crc16(header[:12]))
    data = bytes(header + body)
    return data + struct.pack('<H', crc16(data))


def join(parts):
    result = parts[0]
    for part in parts[1:]:
        result = join_two(result, part)
    return result


if __name__ == '__main__':
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    contents = []
    for path in sys.argv[1:-1]:
        with open(path, 'rb') as f:
            contents.append(f.read())
    joined = join(contents)
    with open(sys.argv[-1], 'xb') as f:
        f.write(joined)
