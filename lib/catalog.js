// Everything that can be found, in every vignette. The collection page reads
// this to draw the pack; a vignette reads it to name what it places.
// Names are in the voice of the Dictate: a thing, and what it stands beside.
export const CATALOG = [
  { id: 'lake-cup', name: '[cup/mouth]', vignette: 'the-still-lake' },
  { id: 'lake-lens', name: '[lens/eye]', vignette: 'the-still-lake' },
  { id: 'lake-key', name: '[key/question]', vignette: 'the-still-lake' },
];

const KEY = 'automata-prophecy.pack.v1';
export function loadPack() {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Set(); }
}
export function savePack(set) {
  try { localStorage.setItem(KEY, JSON.stringify([...set])); } catch { /* storage may be unavailable; the pack then lasts one visit */ }
}
