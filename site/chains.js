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

// Returns {pause, distance} when b continues a, otherwise null.
export function link(a, b) {
  const coordinates = [a.endLatitude, a.endLongitude, b.startLatitude, b.startLongitude];
  if (!a.endTimeGMT || !coordinates.every(isNumber)) return null;
  if (a.activityType?.typeKey !== b.activityType?.typeKey) return null;
  const pause = utc(b.startTimeGMT) - utc(a.endTimeGMT);
  const distance = distanceM(...coordinates);
  return pause >= 0 && pause <= MAX_PAUSE_S && distance <= MAX_DISTANCE_M ? { pause, distance } : null;
}

// Returns chains, newest first; inside a chain the activities are in time order and links[i] joins i and i + 1.
export function findChains(activities) {
  const chains = [];
  for (const activity of [...activities].sort((x, y) => utc(x.startTimeGMT) - utc(y.startTimeGMT))) {
    const last = chains.at(-1);
    const l = last && link(last.activities.at(-1), activity);
    if (l) {
      last.activities.push(activity);
      last.links.push(l);
    } else {
      chains.push({ activities: [activity], links: [] });
    }
  }
  return chains.reverse();
}
