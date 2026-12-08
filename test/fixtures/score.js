module.exports = function score(set, detectFn) {
  const C = set.classes; let tp = 0, fp = 0, fn = 0, tn = 0; const errors = [];
  for (const p of set.products) {
    const got = new Set(detectFn(p).filter(x => C.includes(x))), t = new Set(p.truth);
    for (const c of C) { const g = got.has(c), tr = t.has(c);
      if (g && tr) tp++; else if (g) { fp++; errors.push(`FP ${c} — ${p.brand} ${p.name}`); }
      else if (tr) { fn++; errors.push(`FN ${c} — ${p.brand} ${p.name}`); } else tn++; }
  }
  const precision = tp / (tp + fp), recall = tp / (tp + fn);
  return { tp, fp, fn, tn, precision, recall, f1: 2 * precision * recall / (precision + recall), errors };
};
