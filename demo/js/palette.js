/*
 * Area palette for the castle map.  Keys are the AREA_* indices from
 * include/constants/areas.h; a name based fallback keeps the demo tolerant of
 * reordered ids in the exported JSON.
 */

export const AREA_PALETTE = [
  { id: 0, key: 'CORRIDOR', short: 'Corridor', color: '#c8553d' },
  { id: 1, key: 'CHAPEL', short: 'Chapel', color: '#8e5ea2' },
  { id: 2, key: 'STUDY', short: 'Study', color: '#4f7cac' },
  { id: 3, key: 'DANCE_HALL', short: 'Dance Hall', color: '#c06c84' },
  { id: 4, key: 'QUARTERS', short: 'Quarters', color: '#6a994e' },
  { id: 5, key: 'GARDEN', short: 'Garden', color: '#2a9d8f' },
  { id: 6, key: 'CLOCK_TOWER', short: 'Clock Tower', color: '#e9c46a' },
  { id: 7, key: 'RESERVOIR', short: 'Reservoir', color: '#3d5a80' },
  { id: 8, key: 'ARENA', short: 'Arena', color: '#b5651d' },
  { id: 9, key: 'TOP_FLOOR', short: 'Top Floor', color: '#d4a373' },
  { id: 10, key: 'FORBIDDEN', short: 'Forbidden', color: '#7f4f24' },
  { id: 11, key: 'REALM', short: 'Realm', color: '#9d4edd' },
];

const normalise = (value) => String(value || '')
  .toUpperCase()
  .replace(/[^A-Z0-9]+/g, '');

const BY_NAME = new Map();
for (const entry of AREA_PALETTE) {
  BY_NAME.set(normalise(entry.key), entry.color);
  BY_NAME.set(normalise(entry.short), entry.color);
}

const UNKNOWN_COLOR = '#8a93a8';

/** CSS colour string for an area id / short name. */
export function areaColorCss(areaId, shortName = '') {
  const entry = AREA_PALETTE.find((item) => item.id === areaId);
  if (entry) return entry.color;
  const byName = BY_NAME.get(normalise(shortName));
  return byName || UNKNOWN_COLOR;
}
