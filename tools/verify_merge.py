"""Compare a merged FIT file with its two sources: verify_merge.py first.fit second.fit merged.fit

Needs the fitdecode package (an independent decoder, so it also checks our own FIT writer).
"""
import sys

import fitdecode


def load(path):
    with fitdecode.FitReader(path, check_crc=fitdecode.CrcCheck.RAISE) as reader:
        return [(m.name, {f.name: f.value for f in m.fields})
                for m in reader if isinstance(m, fitdecode.FitDataMessage)]


def select(messages, name):
    return [fields for n, fields in messages if n == name]


def without_distance(record):
    return {k: v for k, v in record.items() if k != "distance"}


def main(first, second, merged):
    a, b, m = load(first), load(second), load(merged)
    ra, rb, rm = (select(x, "record") for x in (a, b, m))
    sa, sb, sm = (select(x, "session")[0] for x in (a, b, m))
    offset = sa["total_distance"]

    assert len(rm) == len(ra) + len(rb), "record count"
    assert rm[:len(ra)] == ra, "records of the first part changed"
    for src, dst in zip(rb, rm[len(ra):]):
        assert without_distance(src) == without_distance(dst), "record of the second part changed"
        assert abs(dst["distance"] - src["distance"] - offset) < 0.006, "distance offset"
    for p, q in zip(rm, rm[1:]):
        assert p["timestamp"] <= q["timestamp"] and p["distance"] <= q["distance"], "not monotonic"

    laps = select(m, "lap")
    assert len(laps) == len(select(a, "lap")) + len(select(b, "lap")), "lap count"
    assert [lap["message_index"] for lap in laps] == list(range(len(laps))), "lap numbering"
    for field in ("total_distance", "total_timer_time", "total_calories"):
        assert abs(sm[field] - sa[field] - sb[field]) < 0.01, field
    print(f"OK: {len(rm)} records, {len(laps)} laps, {sm['total_distance'] / 1000:.2f} km")


if __name__ == "__main__":
    main(*sys.argv[1:4])
