// Regra do atestado no cartão de ponto. Pura, sem banco, para ser testável.

const clock = (t) => {
  const m = String(t).match(/^(\d{1,2})(?:[:h](\d{2}))?h?$/i);
  return m ? Number(m[1]) * 60 + Number(m[2] || 0) : null;
};

/**
 * Horas do atestado parcial em minutos. O campo é texto livre na tela do RH:
 * aceita intervalo ("13:00-17:00", "13h às 17h", "13:00 a 17:00") e duração
 * ("4", "4,5", "4h", "4h30", "04:30", "4 horas"). 0 = não deu para entender.
 */
export function parseCertificateMinutes(value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return 0;
  const range = s.replace(/\s+/g, ' ').match(/^(?:das )?(\d{1,2}(?:[:h]\d{2})?h?) ?(?:-|–|às|as|até|ate|a) ?(\d{1,2}(?:[:h]\d{2})?h?)$/);
  if (range) {
    const span = clock(range[2]) - clock(range[1]);
    return span > 0 ? span : 0;
  }
  const compact = s.replace(/\s+/g, '').replace(/horas?$|hrs?$/, 'h').replace(/min(utos)?$/, '');
  const decimal = compact.match(/^(\d+(?:[.,]\d+)?)h?$/);
  if (decimal) return Math.round(Number(decimal[1].replace(',', '.')) * 60);
  return clock(compact) || 0;
}

/**
 * Minutos de um dia com atestado validado.
 * - Dia inteiro (ou parcial sem horas legíveis): vale o que foi trabalhado e o
 *   que falta para a jornada fica abonado. Ter batido ponto não anula o atestado.
 * - Parcial: as horas do atestado somam ao trabalhado.
 * Nunca gera débito. `expectedMinutes` é o que o dia conta no banco de horas:
 * limitado ao que foi cumprido, para o atestado não virar saldo nem falta.
 */
export function medicalDay({ workedMinutes = 0, scheduledMinutes = 0, isWorkday = true, isPartial = false, hours = null }) {
  const scheduled = isWorkday ? scheduledMinutes : 0;
  const justified = isPartial ? Math.min(parseCertificateMinutes(hours), scheduled) : 0;
  const total = workedMinutes + justified;
  return {
    partial: justified > 0,
    workedMinutes: total,
    creditMinutes: scheduled ? Math.max(0, total - scheduled) : 0,
    debitMinutes: 0,
    abonoMinutes: justified || Math.max(0, scheduled - workedMinutes),
    expectedMinutes: Math.min(total, scheduled),
  };
}
