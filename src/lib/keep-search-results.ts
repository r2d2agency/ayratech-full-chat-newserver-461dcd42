/**
 * Mantém a lista anterior na tela enquanto a nova busca carrega. Só quando o que
 * mudou foi o texto: ao trocar outro filtro (marca, situação) os resultados
 * antigos seriam de outra coisa.
 */
export function keepWhileSearching(filtersKey: string) {
  return <T>(previous: T | undefined, previousQuery?: { queryKey: readonly unknown[] }): T | undefined =>
    previousQuery && previousQuery.queryKey[previousQuery.queryKey.length - 1] === filtersKey ? previous : undefined;
}
