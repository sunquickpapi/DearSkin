#!/usr/bin/env python3
"""Build data/inci-names.txt: the ingredient names the pack scanner matches against (Part 63).

Sources
  1. EU CosIng ingredient inventory (European Commission), via the MIT-licensed mirror
     github.com/inhouse-work/cosing, file data/ingredients.csv (copied to tools/source/).
  2. Every ingredient of every product already in the app (cloud cache, master list,
     Digital Shelf evaluation sets), so all existing products are covered even where
     their label wording differs from CosIng (e.g. "Aqua (Water)", US-style "(Peach)").
  3. A few label spellings that are not INCI entries (Water, Aqua/Water/Eau, ...).

Run:  python3 tools/build_inci_names.py
"""
import csv, json, os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
key = lambda s: re.sub(r'[^A-Z0-9]', '', s.upper())

def split_list(text):
    text = re.sub(r'(\d),(\d)', r'\1§\2', text or '')
    parts = re.split(r'\s*[,;]\s*', text)
    out = []
    for p in parts:
        p = p.replace('§', ',').strip().rstrip('.').strip()
        if p: out.append(p)
    return out

def existing_product_lists():
    lists = []
    js = open(os.path.join(ROOT, 'js', 'cloud-cache.js'), encoding='utf-8').read()
    for m in re.finditer(r'ingredients_text:\s*"((?:[^"\\]|\\.)*)"', js):
        lists.append(('cloud-cache', m.group(1)))
    for p in json.load(open(os.path.join(ROOT, 'data', 'products-master.json'), encoding='utf-8')):
        lists.append(('products-master', p.get('ingredients', '')))
    for fx in ('shelf_dev.json', 'shelf_heldout.json'):
        for p in json.load(open(os.path.join(ROOT, 'test', 'fixtures', fx), encoding='utf-8'))['products']:
            lists.append((fx, p.get('ingredients', '')))
    return lists

def main():
    names = {}
    with open(os.path.join(ROOT, 'tools', 'source', 'cosing_ingredients.csv'), encoding='utf-8', newline='') as f:
        for row in csv.DictReader(f):
            n = re.sub(r'\s+', ' ', (row.get('inci_name') or '')).strip()
            # Names longer than 90 characters are chemical descriptions, never printed on packs.
            if n and 2 <= len(key(n)) and len(n) <= 90: names.setdefault(key(n), n)
    n_cosing = len(names)

    extras = ['WATER', 'AQUA/WATER', 'AQUA (WATER)', 'WATER/AQUA', 'AQUA/WATER/EAU', 'WATER (AQUA)',
              'PARFUM/FRAGRANCE', 'FRAGRANCE', 'FRAGRANCE (PARFUM)', 'PARFUM (FRAGRANCE)', 'EAU']
    added_existing = []
    for src, text in existing_product_lists():
        for item in split_list(text):
            item = re.sub(r'\s*\(?\d+(?:\.\d+)?\s*%\)?', '', item).strip()      # "Zinc Oxide 8%"
            k = key(item)
            k2 = key(re.sub(r'\([^)]*\)', '', item))                            # US "(Lemon)"
            if len(k) >= 2 and k not in names and k2 not in names:
                names[k] = item.upper(); added_existing.append((src, item))
    for e in extras: names.setdefault(key(e), e)

    out = os.path.join(ROOT, 'data', 'inci-names.txt')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(sorted(set(names.values()))) + '\n')
    print(f'CosIng names: {n_cosing}; added from existing products: {len(added_existing)}; total: {len(names)}')
    print(f'wrote {out} ({os.path.getsize(out)//1024} KB)')
    for src, it in added_existing[:40]: print(f'   + [{src}] {it}')

if __name__ == '__main__': main()
