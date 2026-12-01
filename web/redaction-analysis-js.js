const patterns = [
  /[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi,
  /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,
  /\b[2-9][0-9]{3}[ -]?[0-9]{4}[ -]?[0-9]{4}\b/g,
  /(?<!\d)(?:\+91[ .-]?)?[6-9]\d{4}[ .-]?\d{5}(?!\d)/g,
  /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g,
];

export function findRedactionCandidates(items) {
  let text = '';
  const offsets = [];
  for (const item of items) {
    offsets.push(text.length);
    text += item + ' ';
  }
  let matchCount = 0;
  const itemIndices = new Set();
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
    matchCount++;
    items.forEach((item, index) => {
      const start = offsets[index], end = start + item.length;
      if (match.index < end && match.index + match[0].length > start) itemIndices.add(index);
    });
  }
  return { matchCount, itemIndices: [...itemIndices] };
}
