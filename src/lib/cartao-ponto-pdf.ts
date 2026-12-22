import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { CartaoPonto, CartaoDay } from '@/hooks/use-rh';
import { formatCompanyCnpj } from '@/hooks/use-companies';

// O PDF consome exatamente os dados que a tela exibe: nada é recalculado aqui.
// Se a grade mudou, o PDF muda junto, porque os dois leem o mesmo objeto.

const DOW_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function dayLabel(day: CartaoDay) {
  const dow = day.isoDow ? DOW_LABELS[day.isoDow % 7] : '';
  const [, m, d] = day.date.split('-');
  return `${dow} ${d}/${m}`;
}

// Batidas em ordem, com o horário de São Paulo que o backend já entregou.
function timesCell(day: CartaoDay) {
  if (!day.punches.length) return '--';
  return day.punches.map((p) => p.time ?? '--').join('  ');
}

function typeMarker(day: CartaoDay) {
  if (day.punches.some((p) => p.source === 'manual')) return 'corrigido';
  if (day.punches.length) return '';
  return '';
}

export function medicalLabel(day: CartaoDay) {
  return [
    `Abonado por atestado${day.medicalCid ? ` (CID ${day.medicalCid})` : ''}`,
    day.medicalHours,
    day.abono && `${day.abono} abonadas`,
  ].filter(Boolean).join(' - ');
}

function statusCell(day: CartaoDay) {
  let s = '';
  if (day.dayType === 'feriado') s = day.holidayName || 'Feriado';
  else if (day.dayType === 'ausencia') s = day.absenceType || 'Afastado';
  else if (day.dayType === 'folga') s = 'Folga';
  else if (day.dayType === 'atestado') {
    s = medicalLabel(day);
  } else if (day.absenceType) s = `${day.absenceType} (com batida)`;
  if (day.closed) s = s ? `${s} (fechado)` : 'Período fechado';
  return s;
}

// Minutos com sinal, em HH:MM. O sinal é explícito porque "00:15" ao lado de
// uma soma não diz se entrou ou saiu do banco.
function formatSigned(minutes: number | null | undefined) {
  const m = Math.round(minutes || 0);
  const sign = m > 0 ? '+' : m < 0 ? '-' : '';
  const abs = Math.abs(m);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function typeStyles(day: CartaoDay) {
  if (day.dayType === 'feriado') return [250, 245, 255] as [number, number, number];
  if (day.dayType === 'ausencia') return [239, 246, 255] as [number, number, number];
  if (day.dayType === 'atestado') return [236, 253, 245] as [number, number, number];
  if (day.dayType === 'folga') return [243, 244, 246] as [number, number, number];
  return null;
}

// Desenha o cartão de um colaborador a partir da página atual do documento.
function drawCartaoPonto(doc: jsPDF, data: CartaoPonto) {
  const margin = 12;
  let y = margin;

  doc.setFontSize(15);
  doc.setFont('helvetica', 'bold');
  doc.text('Cartão de Ponto', margin, y);

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(data.employee.full_name, margin, y + 6);
  const sub = [data.employee.position, data.employee.cpf ? `CPF ${data.employee.cpf}` : null]
    .filter(Boolean)
    .join('  |  ');
  doc.setFontSize(8);
  doc.setTextColor(90);
  doc.text(sub, margin, y + 11);
  doc.text(
    `Período: ${data.period.start.split('-').reverse().join('/')} a ${data.period.end.split('-').reverse().join('/')}`,
    margin,
    y + 16,
  );
  // Empregador. Com transferência no meio do período, uma linha por empresa.
  const employers = data.employers || [];
  const br = (date: string) => date.split('-').reverse().join('/');
  employers.forEach((e, i) => {
    const dates = employers.length > 1 ? ` (${br(e.from)} a ${br(e.to)})` : '';
    doc.text(`Empregador: ${e.legal_name}  |  CNPJ ${formatCompanyCnpj(e.cnpj)}${dates}`, margin, y + 21 + i * 5);
  });
  doc.setTextColor(0);
  y += 24 + employers.length * 5;

  const body = data.days.map((day) => [
    dayLabel(day),
    day.schedule.entry,
    day.schedule.exit,
    day.expected,
    timesCell(day),
    typeMarker(day),
    day.worked,
    day.credit,
    day.debit,
    statusCell(day),
  ]);

  const tableStart = y;
  autoTable(doc, {
    startY: tableStart,
    margin: { left: margin, right: margin },
    head: [['Dia', 'Prev. entrada', 'Prev. saída', 'Prev. jornada', 'Batidas', '', 'Trabalhado', 'Crédito', 'Débito', 'Situação']],
    body,
    styles: { fontSize: 7.5, cellPadding: 1.4, textColor: [30, 30, 46] },
    headStyles: { fillColor: [30, 30, 46], textColor: 255, fontStyle: 'bold', fontSize: 7.5, halign: 'center' },
    alternateRowStyles: { fillColor: [252, 252, 254] },
    columnStyles: {
      0: { cellWidth: 22 },
      1: { cellWidth: 18, halign: 'center' },
      2: { cellWidth: 18, halign: 'center' },
      3: { cellWidth: 20, halign: 'center' },
      4: { cellWidth: 58, halign: 'center' },
      5: { cellWidth: 16, halign: 'center', textColor: [180, 83, 9] },
      6: { cellWidth: 20, halign: 'center' },
      7: { cellWidth: 18, halign: 'center' },
      8: { cellWidth: 18, halign: 'center' },
      9: { cellWidth: 40 },
    },
    // A linha de cada dia herda a cor do seu tipo, para o papel bater com a tela.
    // O "--" de um valor ausente é cinza e o débito é vermelho: sem isso, um dia
    // inteiro sem batida imprime uma coluna de zeros que parece um saldo real.
    didParseCell: (hookData) => {
      if (hookData.section !== 'body') return;
      const day = data.days[hookData.row.index];
      if (!day) return;
      const tint = typeStyles(day);
      if (tint) hookData.cell.styles.fillColor = tint;
      const raw = hookData.cell.raw;
      const text = typeof raw === 'string' ? raw : String(raw ?? '');
      if (text.trim() === '--') {
        hookData.cell.styles.textColor = [160, 160, 170];
      } else if (hookData.column.index === 8 && text.trim()) {
        hookData.cell.styles.textColor = [200, 40, 40];
      } else if (hookData.column.index === 7 && text.trim()) {
        hookData.cell.styles.textColor = [22, 130, 70];
      }
    },
    foot: [[
      '',
      '',
      '',
      '',
      'TOTAIS',
      '',
      data.totals.worked,
      data.totals.credit,
      data.totals.debit,
      `${data.totals.daysWorked} dias trabalhados`,
    ]],
    footStyles: { fillColor: [235, 235, 242], textColor: 0, fontStyle: 'bold', fontSize: 7.5, halign: 'center' },
  });

  const lastY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(30);
  // Só o total do período. O acumulado do ano entrava no rodapé, mas este
  // documento é a ficha de um mês: um número de doze meses ao lado da soma do
  // mês não se compara com nada, e o gestor não sabe em que base foi calculado.
  doc.text(
    `Esperado no periodo: ${data.totals.expected}  |  `
    + `Saldo do periodo: ${formatSigned(data.totals.saldoMinutes)}`,
    margin,
    lastY + 8,
  );
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(120);
  doc.text(
    `Emitido em ${new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date())}`
    + '  |  Horários em America/Sao_Paulo',
    margin,
    lastY + 13,
  );

  // Banco de horas por mes. O saldo legal e mensal, e o esperado vem da
  // jornada -- nao de 220h fixos -- entao o gestor precisa ver a conta aberta
  // no impresso, igual a tela.
  y = lastY + 20;
  if (data.monthBank && data.monthBank.length) {
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(0);
    doc.text('Banco de horas por mês', margin, y);
    y += 4;

    // A v5 do jspdf-autotable nao registra doc.autoTable: a segunda tabela do
    // documento tem que chamar a funcao importada, como o resto do projeto.
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      head: [['Mês', 'Dias', 'Esperado', 'Trabalhado', 'Saldo', 'Situação']],
      body: data.monthBank.map((m) => [
        m.reference_month.split('-').reverse().join('/'),
        `${m.daysWorked}/${m.daysWorked + m.daysAbsent}`,
        m.expected,
        m.worked,
        m.saldo,
        m.status === 'banco' ? 'Banco de horas' : m.status === 'deficit' ? 'Déficit' : 'Em nível',
      ]),
      styles: { fontSize: 7.5, halign: 'center', textColor: [30, 30, 46] },
      headStyles: { fillColor: [240, 240, 246], textColor: [30, 30, 46], fontStyle: 'bold' },
      columnStyles: { 0: { halign: 'left' }, 5: { halign: 'left' } },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
  }

  doc.setTextColor(120);
}

const newDoc = () => new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

export function exportCartaoPontoPdf(data: CartaoPonto) {
  const doc = newDoc();
  drawCartaoPonto(doc, data);
  const slug = (data.employee.full_name || 'colaborador')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .toLowerCase()
    .replace(/^-|-$/g, '');
  doc.save(`cartao-ponto-${slug}-${data.period.start}_${data.period.end}.pdf`);
}

/** Um único PDF com o cartão de cada colaborador, cada um começando em página nova. */
export function exportCartoesPontoLotePdf(cards: CartaoPonto[], referenceMonth: string) {
  if (!cards.length) return;
  const doc = newDoc();
  const sorted = [...cards].sort((a, b) => (a.employee.full_name || '').localeCompare(b.employee.full_name || '', 'pt-BR'));
  sorted.forEach((data, index) => {
    if (index > 0) doc.addPage();
    drawCartaoPonto(doc, data);
  });
  doc.save(`cartoes-ponto-fechados-${referenceMonth}.pdf`);
}
