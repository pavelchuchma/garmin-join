// Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { joinFit, lastPosition, unzipFit } from '../site/fit.js';
import { findChains, link } from '../site/chains.js';

const U8 = 0x02, U16 = 0x84, U32 = 0x86, S32 = 0x85;
const SIZE = { [U8]: 1, [U16]: 2, [U32]: 4, [S32]: 4 };

function crc(data) {
  let c = 0;
  for (const b of data) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = c & 1 ? (c >> 1) ^ 0xA001 : c >> 1;
  }
  return c;
}

function int(value, size, big) {
  const b = Buffer.alloc(size);
  if (big) b.writeUIntBE(value, 0, size); else b.writeUIntLE(value, 0, size);
  return b;
}

// A tiny FIT activity; fields are [number, type, value].
function makeFit({ start, seconds, meters, hr, laps = 1, sessions = 1, big = false, dev = false, positions = [] }) {
  const out = [];
  const message = (local, num, fields, devBytes = 0) => {
    out.push(Buffer.from([0x40 | (devBytes ? 0x20 : 0) | local, 0, big ? 1 : 0]), int(num, 2, big), Buffer.from([fields.length]));
    for (const [n, type] of fields) out.push(Buffer.from([n, SIZE[type], type]));
    if (devBytes) out.push(Buffer.from([1, 0, devBytes, 0]));
    out.push(Buffer.from([local]));
    for (const [, type, value] of fields) out.push(int(value, SIZE[type], big));
    if (devBytes) out.push(Buffer.alloc(devBytes, 7));
  };
  message(0, 0, [[4, U32, start]]);
  message(1, 21, [[253, U32, start], [0, U8, 0], [1, U8, 0]]);
  for (let i = 0; i <= 4; i++) {
    message(2, 20, [[253, U32, start + seconds * i / 4], [5, U32, meters * 25 * i], [3, U8, hr]], dev ? 3 : 0);
  }
  for (const [lat, lon] of positions) message(2, 20, [[253, U32, start + seconds], [0, S32, lat], [1, S32, lon]]);
  for (let i = 0; i < laps; i++) message(3, 19, [[254, U16, i], [253, U32, start + seconds]]);
  message(1, 21, [[253, U32, start + seconds], [0, U8, 8], [1, U8, 9]]);
  for (let i = 0; i < sessions; i++) {
    message(4, 18, [[253, U32, start + seconds], [2, U32, start], [7, U32, seconds * 1000], [8, U32, seconds * 1000],
      [9, U32, meters * 100], [11, U16, 100], [14, U16, Math.round(meters * 1000 / seconds)], [16, U8, hr], [17, U8, hr + 20],
      [22, U16, dev ? 0xFFFF : 50], [26, U16, laps]]);
  }
  message(5, 34, [[253, U32, start + seconds], [0, U32, seconds * 1000]]);
  const body = Buffer.concat(out);
  const header = Buffer.concat([Buffer.from([14, 16]), int(2100, 2), int(body.length, 4), Buffer.from('.FIT')]);
  const data = Buffer.concat([header, int(crc(header), 2), body]);
  return new Uint8Array(Buffer.concat([data, int(crc(data), 2)]));
}

const A = { start: 1000000, seconds: 3600, meters: 5000, hr: 100, laps: 2 };
const B = { start: 1007200, seconds: 1801, meters: 3000, hr: 131 };
const C = { start: 1010000, seconds: 900, meters: 1000, hr: 90, laps: 3 };

function python(parts) {
  const dir = mkdtempSync(join(tmpdir(), 'garmin-join-'));
  try {
    const paths = parts.map((p, i) => join(dir, `${i}.fit`));
    parts.forEach((p, i) => writeFileSync(paths[i], p));
    execFileSync('python3', [new URL('../merge_fit.py', import.meta.url).pathname, ...paths, join(dir, 'out.fit')]);
    return new Uint8Array(readFileSync(join(dir, 'out.fit')));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

for (const [name, parts] of Object.entries({
  'two parts': [A, B],
  'three parts': [A, B, C],
  'big endian': [{ ...A, big: true }, { ...B, big: true }],
  'mixed definitions and developer fields': [A, { ...B, dev: true }, { ...C, big: true }],
})) {
  test(`JavaScript and Python give the same bytes: ${name}`, () => {
    const files = parts.map(makeFit);
    assert.deepEqual(joinFit(files), python(files));
  });
}

test('joined session has the right totals', () => {
  const joined = Buffer.from(joinFit([A, B, C].map(makeFit)));
  assert.equal(crc(joined), 0);
  // The session is followed only by the activity definition (12), activity message (9) and CRC (2).
  const session = joined.subarray(joined.length - 23 - 31, joined.length - 23);
  assert.equal(session[0], 4);
  assert.equal(session.readUInt32LE(1), C.start + C.seconds);
  assert.equal(session.readUInt32LE(5), A.start);
  assert.equal(session.readUInt32LE(9), (C.start + C.seconds - A.start) * 1000);
  assert.equal(session.readUInt32LE(13), 6301000);
  assert.equal(session.readUInt32LE(17), 900000);
  assert.equal(session.readUInt16LE(21), 300);
  assert.equal(session.readUInt16LE(23), Math.round(9000 * 1000 / 6301));
  assert.equal(session[26], 151);
  assert.equal(session.readUInt16LE(27), 150);
  assert.equal(session.readUInt16LE(29), 6);
});

test('last position skips points without GPS', () => {
  const noFix = 0x7FFFFFFF;
  const positions = [[2 ** 29, 2 ** 28], [2 ** 29, 2 ** 27], [noFix, noFix]];
  assert.deepEqual(lastPosition(makeFit({ ...A, positions })), [45, 11.25]);
  assert.equal(lastPosition(makeFit(A)), null);
});

test('bad input is refused', () => {
  const a = makeFit(A);
  assert.throws(() => joinFit([makeFit(B), a]), /překrývají/);
  assert.throws(() => joinFit([a, makeFit({ ...B, sessions: 2 })]), /jedním sportem/);
  const damaged = makeFit(B);
  damaged[40] ^= 1;
  assert.throws(() => joinFit([a, damaged]), /poškozený/);
  assert.throws(() => joinFit([a, new Uint8Array(50)]), /formátu FIT/);
});

test('FIT file is read from a ZIP', async () => {
  const fit = makeFit(A);
  const name = Buffer.from('1_ACTIVITY.fit');
  for (const [method, packed] of [[0, Buffer.from(fit)], [8, deflateRawSync(fit)]]) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014B50, 0); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(packed.length, 20); central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054B50, 0); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(30 + name.length + packed.length, 16);
    assert.deepEqual(await unzipFit(new Uint8Array(Buffer.concat([local, name, packed, central, name, end]))), fit);
  }
  await assert.rejects(unzipFit(new Uint8Array(100)), /ZIP/);
});

const activity = (start, end, lat = 49, typeKey = 'walking') => ({
  startTimeGMT: `2026-01-01 ${start}`, endTimeGMT: `2026-01-01 ${end}`, activityType: { typeKey },
  startLatitude: lat, startLongitude: 18, endLatitude: lat, endLongitude: 18,
});

test('chains follow the time, place and sport rules', () => {
  const a = activity('08:00:00', '09:00:00');
  assert.ok(link(a, activity('12:00:00', '13:00:00')));
  assert.equal(link(a, activity('12:00:01', '13:00:00')), null);
  assert.equal(link(a, activity('08:59:00', '13:00:00')), null);
  assert.ok(link(a, activity('10:00:00', '11:00:00', 49.0017)));
  assert.equal(link(a, activity('10:00:00', '11:00:00', 49.0019)), null);
  assert.equal(link(a, activity('10:00:00', '11:00:00', 49, 'running')), null);
  assert.equal(link({ ...a, endLatitude: null }, activity('10:00:00', '11:00:00')), null);

  // Garmin's end is far away, the recorded one is right (and the other way round).
  const wrong = { ...a, activityId: 1, endLatitude: 50 };
  const next = { ...activity('10:00:00', '11:00:00'), activityId: 2 };
  assert.equal(findChains([wrong, next]).length, 2);
  assert.equal(findChains([wrong, next], new Map([[1, [49, 18]]])).length, 1);
  assert.equal(findChains([{ ...a, activityId: 1 }, next], new Map([[1, [50, 18]]])).length, 2);

  const chains = findChains([activity('18:00:00', '19:00:00'), activity('11:30:00', '12:00:00'), activity('10:00:00', '11:00:00'), a]);
  assert.deepEqual(chains.map((c) => c.activities.length), [1, 3]);
  assert.equal(chains[1].activities[0], a);
  assert.equal(chains[1].links[0].pause, 3600);
});
