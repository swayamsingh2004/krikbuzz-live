export const clean = (n) => String(n ?? '').replace(/\s*\(wk\)$/, '');
export const surname = (n) => clean(n).split(' ').slice(-1)[0];
export const sr = (r, b) => (b ? ((r * 100) / b).toFixed(1) : '-');
export const econ = (r, balls) => (balls ? ((r * 6) / balls).toFixed(2) : '-');
export const oversOf = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;

export function chipKind(label = '') {
  if (label.includes('W')) return 'w';
  if (label === '4' || label.endsWith('+4')) return 'four';
  if (label === '6' || label.endsWith('+6')) return 'six';
  if (/wd|nb|lb|b$/.test(label)) return 'extra';
  if (label === '•') return 'dot';
  return 'run';
}

export function chipLabel(label = '') {
  const map = { '•': 'dot ball', W: 'wicket', wd: 'wide', nb: 'no ball' };
  if (map[label]) return map[label];
  if (/^\d$/.test(label)) return `${label} run${label === '1' ? '' : 's'}`;
  return label.replace('wd', ' wides').replace('nb+', 'no ball plus ').replace('lb', ' leg byes').replace(/(\d)b$/, '$1 byes').replace('W', ' and a wicket');
}

export const timeAgo = (ts) => {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

export const ordinal = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : `${n}th`);
