// Faithful copy of the pre-Part-58 RoutineManager.analyzeRoutineIngredients matching rule,
// kept only to measure the baseline in the evaluation.
module.exports = function oldDetect(product, db) {
  const text = `${product.name} ${product.ingredients}`.toLowerCase();
  const found = [];
  db.ingredients.forEach(a => {
    const byName = text.includes(a.name.toLowerCase());
    const byId = a.id && text.includes(a.id.toLowerCase());
    const byKw = a.keywords && a.keywords.some(k => text.includes(k.toLowerCase()));
    if (byName || byId || byKw) found.push(a.id === 'retinol' ? 'retinoid' : a.id);
  });
  return found;
};
