// As funções ensure* criam tabelas e colunas que faltam. Um ALTER TABLE, mesmo
// quando a coluna já existe, pede a tabela só para ele: enquanto espera uma
// consulta demorada terminar, todas as outras entram na fila atrás. Por isso
// rodam uma vez por processo, e não a cada requisição.

const RETRY_MS = 10000;

/**
 * Executa `fn` uma única vez; chamadas simultâneas esperam a mesma execução.
 * Se falhar, a próxima chamada tenta de novo. Com `onError`, a falha é só
 * registrada (quem chamou segue) e a nova tentativa espera alguns segundos.
 */
export function once(fn, { onError } = {}) {
  let running = null;
  return () => {
    if (!running) {
      running = Promise.resolve().then(fn).catch((err) => {
        if (!onError) {
          running = null;
          throw err;
        }
        onError(err);
        setTimeout(() => { running = null; }, RETRY_MS).unref?.();
      });
    }
    return running;
  };
}
