// Finds activities that follow each other: same sport, same place, short pause.

export const MAX_DISTANCE_M = 200;
export const MAX_PAUSE_S = 3 * 3600;

const utc = (text) => Date.parse(text.replace(' ', 'T') + 'Z') / 1000;
const isNumber = (x) => typeof x === 'number';

export function distanceM(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const h = Math.sin((lat2 - lat1) * rad / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

export const byStart = (activities) => [...activities].sort((x, y) => utc(x.startTimeGMT) - utc(y.startTimeGMT));

// Pause in seconds when b is the same sport and starts soon enough after a, otherwise null.
export function pauseBetween(a, b) {
  if (!a.endTimeGMT || a.activityType?.typeKey !== b.activityType?.typeKey) return null;
  const pause = utc(b.startTimeGMT) - utc(a.endTimeGMT);
  return pause >= 0 && pause <= MAX_PAUSE_S ? pause : null;
}

// Returns {pause, distance} when b continues a, otherwise null. end is the last GPS point of a.
export function link(a, b, end) {
  const pause = pauseBetween(a, b);
  const coordinates = [...(end ?? [a.endLatitude, a.endLongitude]), b.startLatitude, b.startLongitude];
  if (pause === null || !coordinates.every(isNumber)) return null;
  const distance = distanceM(...coordinates);
  return distance <= MAX_DISTANCE_M ? { pause, distance } : null;
}

// Returns chains, newest first; inside a chain the activities are in time order and links[i] joins i and i + 1.
// ends maps activityId to the last GPS point; endLatitude from Garmin is wrong for some watches.
export function findChains(activities, ends = new Map()) {
  const chains = [];
  for (const activity of byStart(activities)) {
    const last = chains.at(-1);
    const previous = last?.activities.at(-1);
    const l = last && link(previous, activity, ends.get(previous.activityId));
    if (l) {
      last.activities.push(activity);
      last.links.push(l);
    } else {
      chains.push({ activities: [activity], links: [] });
    }
  }
  return chains.reverse();
}
