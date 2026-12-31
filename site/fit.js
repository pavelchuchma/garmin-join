// Joins consecutive single-session FIT activities. Browser version of merge_fit.py; both must give identical bytes.

const FILE_ID = 0, SPORT = 12, SESSION = 18, LAP = 19, RECORD = 20, EVENT = 21, ACTIVITY = 34, FILE_CREATOR = 49;
const ONCE_PER_FILE = [FILE_ID, FILE_CREATOR, SPORT, SESSION, ACTIVITY];
const TIMESTAMP = 253, MESSAGE_INDEX = 254;
const START_TIME = 2, ELAPSED = 7, TIMER = 8, DISTANCE = 9, NUM_LAPS = 26; // session fields
const RECORD_DISTANCE = 5;

const SUMS = [TIMER, DISTANCE, 10, 11, 13, 22, 23, NUM_LAPS, 48, 59]; // strides, calories, ascent, work, moving time
const AVERAGES = [16, 18, 20, 57]; // heart rate, cadence, power, temperature
const MAXIMA = [15, 125, 17, 19, 21, 58, 50, 128, 29, 30]; // speed, HR, cadence, power, temperature, altitude, NE corner
const MINIMA = [71, 127, 31, 32]; // altitude, SW corner
const AVG_SPEED = [14, 124];
const END_POSITION = [38, 39];

// base type: [DataView accessor, size, invalid value]
const TYPES = {
  0x00: ['Uint8', 1, 0xFF], 0x02: ['Uint8', 1, 0xFF], 0x0A: ['Uint8', 1, 0], 0x01: ['Int8', 1, 0x7F],
  0x84: ['Uint16', 2, 0xFFFF], 0x8B: ['Uint16', 2, 0], 0x83: ['Int16', 2, 0x7FFF],
  0x86: ['Uint32', 4, 0xFFFFFFFF], 0x8C: ['Uint32', 4, 0], 0x85: ['Int32', 4, 0x7FFFFFFF],
};

const CRC_TABLE = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
  0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];

function crc16(data) {
  let crc = 0;
  for (const b of data) {
    crc = (crc >> 4) ^ CRC_TABLE[crc & 15] ^ CRC_TABLE[b & 15];
    crc = (crc >> 4) ^ CRC_TABLE[crc & 15] ^ CRC_TABLE[b >> 4];
  }
  return crc;
}

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const halfUp = (x) => Math.floor(x + 0.5);

class Message {
  constructor(num, definition, raw, fields) {
    Object.assign(this, { num, definition, raw, fields });
  }

  field(n) {
    const f = this.fields.get(n);
    const type = f && TYPES[f.type];
    return type && type[1] === f.size ? { offset: f.offset, little: f.little, accessor: type[0], invalid: type[2] } : null;
  }

  get(n) {
    const f = this.field(n);
    if (!f) return null;
    const value = viewOf(this.raw)['get' + f.accessor](f.offset, f.little);
    return value === f.invalid ? null : value;
  }

  set(n, value) {
    const f = this.field(n);
    if (f) viewOf(this.raw)['set' + f.accessor](f.offset, value, f.little);
  }
}

function parse(data) {
  if (data.length < 14 || String.fromCharCode(...data.subarray(8, 12)) !== '.FIT') {
    throw new Error('Soubor není ve formátu FIT.');
  }
  const view = viewOf(data);
  const headerSize = data[0];
  const end = headerSize + view.getUint32(4, true);
  if (data.length !== end + 2 || crc16(data) !== 0) throw new Error('Soubor FIT je poškozený.');
  const definitions = new Map();
  const messages = [];
  let pos = headerSize;
  while (pos < end) {
    const head = data[pos];
    if (head & 0x80) throw new Error('Tento typ souboru FIT (komprimované časy) neumím spojit.');
    if (head & 0x40) {
      const little = data[pos + 2] === 0;
      const num = view.getUint16(pos + 3, little);
      const fields = new Map();
      let offset = 1;
      let p = pos + 6;
      for (let i = data[pos + 5]; i > 0; i--, p += 3) {
        fields.set(data[p], { offset, size: data[p + 1], type: data[p + 2], little });
        offset += data[p + 1];
      }
      if (head & 0x20) { // developer fields: only their length matters
        for (let i = data[p++]; i > 0; i--, p += 3) offset += data[p + 1];
      }
      definitions.set(head & 15, { num, definition: data.subarray(pos, p), fields, length: offset });
      pos = p;
    } else {
      const d = definitions.get(head & 15);
      messages.push(new Message(d.num, d.definition, data.slice(pos, pos + d.length), d.fields));
      pos += d.length;
    }
  }
  return { header: data.slice(0, headerSize), messages };
}

function only(messages, num) {
  const found = messages.filter((m) => m.num === num);
  if (found.length !== 1) throw new Error('Umím spojit jen aktivity s jedním sportem (ne multisport).');
  return found[0];
}

// Extends session a by session b; the start values stay from a.
function mergeSession(a, b) {
  const timeA = a.get(TIMER) ?? 0;
  const timeB = b.get(TIMER) ?? 0;
  a.set(TIMESTAMP, b.get(TIMESTAMP));
  a.set(ELAPSED, (b.get(START_TIME) - a.get(START_TIME)) * 1000 + b.get(ELAPSED));

  const both = (fields, combine) => {
    for (const n of fields) {
      const x = a.get(n);
      const y = b.get(n);
      if (y !== null) a.set(n, x === null ? y : combine(x, y));
    }
  };
  both(AVERAGES, (x, y) => halfUp((x * timeA + y * timeB) / (timeA + timeB)));
  both(SUMS, (x, y) => x + y);
  both(MAXIMA, Math.max);
  both(MINIMA, Math.min);
  both(END_POSITION, (x, y) => y);
  if (a.get(DISTANCE) !== null && a.get(TIMER)) {
    for (const n of AVG_SPEED) {
      if (a.get(n) !== null) a.set(n, halfUp(a.get(DISTANCE) * 10000 / a.get(TIMER)));
    }
  }
}

const isSessionEnd = (m) => m.num === EVENT && m.get(0) === 8;
const sameBytes = (x, y) => x !== undefined && x.length === y.length && x.every((v, i) => v === y[i]);

function joinTwo(dataA, dataB) {
  const { header, messages: a } = parse(dataA);
  const { messages: b } = parse(dataB);
  const sessionA = only(a, SESSION);
  const sessionB = only(b, SESSION);
  const activity = only(b, ACTIVITY);
  only(a, ACTIVITY);
  if (sessionB.get(START_TIME) < sessionA.get(START_TIME) + Math.floor(sessionA.get(ELAPSED) / 1000)) {
    throw new Error('Aktivity se časově překrývají nebo jsou ve špatném pořadí.');
  }

  const distance = sessionA.get(DISTANCE) ?? 0;
  const laps = a.filter((m) => m.num === LAP).length;
  for (const m of b) {
    if (m.num === RECORD && m.get(RECORD_DISTANCE) !== null) m.set(RECORD_DISTANCE, m.get(RECORD_DISTANCE) + distance);
    if (m.num === LAP && m.get(MESSAGE_INDEX) !== null) m.set(MESSAGE_INDEX, m.get(MESSAGE_INDEX) + laps);
  }
  mergeSession(sessionA, sessionB);
  activity.set(0, sessionA.get(TIMER));

  const out = [
    ...a.filter((m) => m.num !== SESSION && m.num !== ACTIVITY && !isSessionEnd(m)),
    ...b.filter((m) => !ONCE_PER_FILE.includes(m.num)),
    sessionA, activity,
  ];
  const chunks = [];
  const current = new Map();
  for (const m of out) {
    const local = m.raw[0] & 15;
    if (!sameBytes(current.get(local), m.definition)) {
      chunks.push(m.definition);
      current.set(local, m.definition);
    }
    chunks.push(m.raw);
  }
  const bodySize = chunks.reduce((sum, c) => sum + c.length, 0);
  viewOf(header).setUint32(4, bodySize, true);
  if (header.length >= 14) viewOf(header).setUint16(12, crc16(header.subarray(0, 12)), true);

  const result = new Uint8Array(header.length + bodySize + 2);
  result.set(header);
  let pos = header.length;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  viewOf(result).setUint16(pos, crc16(result.subarray(0, pos)), true);
  return result;
}

export function joinFit(parts) {
  return parts.reduce(joinTwo);
}

// Returns [latitude, longitude] of the last recorded GPS point in degrees, or null.
export function lastPosition(data) {
  const last = parse(data).messages.findLast((m) => m.num === RECORD && m.get(0) !== null && m.get(1) !== null);
  return last ? [last.get(0), last.get(1)].map((semicircles) => semicircles * 180 / 2 ** 31) : null;
}

// Returns the only .fit file from a ZIP archive.
export async function unzipFit(zip) {
  const view = viewOf(zip);
  let eocd = zip.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054B50) eocd--;
  if (eocd < 0) throw new Error('Garmin neposlal platný ZIP.');
  const found = [];
  let pos = view.getUint32(eocd + 16, true);
  for (let i = view.getUint16(eocd + 10, true); i > 0; i--) {
    const nameLength = view.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(zip.subarray(pos + 46, pos + 46 + nameLength));
    if (name.toLowerCase().endsWith('.fit')) {
      found.push({ method: view.getUint16(pos + 10, true), size: view.getUint32(pos + 20, true), local: view.getUint32(pos + 42, true) });
    }
    pos += 46 + nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
  }
  if (found.length !== 1) throw new Error('Aktivita nemá původní soubor FIT (třeba byla zadaná ručně).');
  const { method, size, local } = found[0];
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const packed = zip.slice(start, start + size);
  if (method === 0) return packed;
  if (method !== 8) throw new Error('Neznámá komprese v ZIPu.');
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
