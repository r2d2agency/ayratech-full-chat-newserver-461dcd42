import { useState } from 'react';
import { WeekBoard } from '@/components/merch/WeekBoard';
import { useSupervisorWeek } from '@/hooks/use-supervisor';
import { SupervisorLayout } from './SupervisorLayout';

export default function SupervisorSemana() {
  const [start, setStart] = useState('');
  const { data, error } = useSupervisorWeek(start);
  return (
    <SupervisorLayout>
      <div className="p-4 max-w-lg mx-auto space-y-4">
        <h1 className="text-lg font-bold">Semana das lojas</h1>
        <WeekBoard data={data} error={error} onWeek={setStart} />
      </div>
    </SupervisorLayout>
  );
}
