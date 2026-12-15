import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPLOYEE_FIELDS, autoMapColumns, normalizeEmployeeRow, parseImportDate, parseImportMoney } from '../src/lib/employee-import.ts';

test('cargo não vira RG e nome não vira número', () => {
  const map = autoMapColumns(['Nome', 'Cargo', 'CPF', 'Nome da Mãe', 'Data de Nascimento', 'Data de Admissão', 'Salário Base']);
  assert.deepEqual(map, { full_name: 'Nome', cpf: 'CPF', birth_date: 'Data de Nascimento', position: 'Cargo', salary: 'Salário Base', admission_date: 'Data de Admissão' });
});

test('planilha exportada pelo sistema volta com todas as colunas', () => {
  const map = autoMapColumns(EMPLOYEE_FIELDS.map((f) => f.label));
  for (const f of EMPLOYEE_FIELDS) assert.equal(map[f.key], f.label);
});

test('valores em formato brasileiro são aceitos', () => {
  const { values, warnings, errors } = normalizeEmployeeRow({
    full_name: ' Maria  Souza ', cpf: '1234567890', salary: 'R$ 2.500,00', admission_date: '05/03/24', birth_date: '32874', state: 'São Paulo',
    zip_code: '1310100', employment_type: 'CLT', status: 'Ativo', worker_profile: 'Promotora de Vendas', gender: 'F', bank_account_type: 'Conta Corrente',
  });
  assert.deepEqual([errors, warnings], [[], []]);
  assert.deepEqual(values, {
    full_name: 'Maria Souza', cpf: '012.345.678-90', birth_date: '1990-01-01', gender: 'feminino', state: 'SP', zip_code: '01310-100',
    worker_profile: 'promotor', employment_type: 'clt', salary: '2500.00', admission_date: '2024-03-05', bank_account_type: 'corrente', status: 'ativo',
  });
});

test('valor irreconhecível vira aviso e não derruba a linha', () => {
  const r = normalizeEmployeeRow({ full_name: 'João', birth_date: '31/02/1990', salary: 'a combinar', status: '???', cpf: '123' });
  assert.deepEqual(r.values, { full_name: 'João' });
  assert.equal(r.warnings.length, 4);
  assert.deepEqual(normalizeEmployeeRow({ cpf: '1' }).errors, ['Nome obrigatório']);
});

test('datas e valores', () => {
  assert.deepEqual(['2024-05-01 00:00:00', '1-5-2024', '01/05/85', ''].map(parseImportDate), ['2024-05-01', '2024-05-01', '1985-05-01', '']);
  assert.deepEqual(['2500', '2500.5', '2.500', '2,500.75', '1.234.567,89', '-'].map(parseImportMoney), ['2500.00', '2500.50', '2500.00', '2500.75', '1234567.89', '']);
});
