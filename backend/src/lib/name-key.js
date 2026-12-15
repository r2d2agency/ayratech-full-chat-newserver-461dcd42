// Chave para comparar nomes de cadastro (departamento, cargo): ignora acento,
// maiúscula, pontuação e "de/da/do". Mesma regra de src/lib/import-links.ts.
export function nameKey(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/).filter((w) => w && !['de', 'do', 'da', 'dos', 'das', 'e'].includes(w)).join(' ');
}

/** Item da lista com o mesmo nome, ou null. */
export function findByName(items, name) {
  const key = nameKey(name);
  return (key && items.find((i) => nameKey(i.name) === key)) || null;
}
