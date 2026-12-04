import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeHasCheckin } from '../src/lib/route-slot.ts';

const day = '2026-12-04';
const visit = { pdv_id: 'L1', slot_time: '08:00:00', checkin_at: '2026-12-04T11:00:00Z' };

test('rota única do PDV+horário: a visita vale como check-in', () => {
  const a = { id: 'a', pdv_id: 'L1', visit_date: day, scheduled_time: '08:00', status: 'scheduled' };
  assert.equal(routeHasCheckin(a, [visit], [a]), true);
});

test('loja repetida no mesmo horário: o check-in de uma não marca a outra', () => {
  const a = { id: 'a', pdv_id: 'L1', visit_date: day, scheduled_time: '08:00', status: 'in_progress', checkin_at: 'x' };
  const b = { id: 'b', pdv_id: 'L1', visit_date: day, scheduled_time: '08:00', status: 'scheduled' };
  assert.equal(routeHasCheckin(a, [visit], [a, b]), true);
  assert.equal(routeHasCheckin(b, [visit], [a, b]), false);
});

test('loja repetida sem horário: cada uma precisa do próprio check-in', () => {
  const v0 = { pdv_id: 'L1', slot_time: '00:00:00', checkin_at: 'x' };
  const a = { id: 'a', pdv_id: 'L1', visit_date: day, status: 'in_progress', checkin_at: 'x' };
  const b = { id: 'b', pdv_id: 'L1', visit_date: day, status: 'scheduled' };
  assert.equal(routeHasCheckin(b, [v0], [a, b]), false);
});

test('outro horário ou outra loja não interferem', () => {
  const a = { id: 'a', pdv_id: 'L1', visit_date: day, scheduled_time: '14:00', status: 'scheduled' };
  const other = { id: 'c', pdv_id: 'L2', visit_date: day, scheduled_time: '08:00', status: 'scheduled' };
  assert.equal(routeHasCheckin(a, [visit], [a, other]), false);
  assert.equal(routeHasCheckin(other, [visit], [a, other]), false);
});
