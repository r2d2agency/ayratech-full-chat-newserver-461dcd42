import { useEffect, useState } from 'react';

/**
 * Valor que só muda quando a pessoa para de digitar, para a busca não consultar
 * o servidor a cada letra. Campo limpo vale na hora.
 */
export function useDebouncedValue<T>(value: T, delayMs = 350): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return value ? settled : value;
}
