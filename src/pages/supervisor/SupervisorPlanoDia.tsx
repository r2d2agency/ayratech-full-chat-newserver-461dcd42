import { useState } from 'react';
import { DayBoard } from '@/components/merch/DayBoard';
import { useSupervisorDay } from '@/hooks/use-supervisor';
import { SupervisorLayout } from './SupervisorLayout';

export default function SupervisorPlanoDia() {
  const [date, setDate] = useState('');
  const { data, error } = useSupervisorDay(date);
  return (
    <SupervisorLayout>
      <div className="p-4 max-w-lg mx-auto space-y-4">
        <h1 className="text-lg font-bold">Plano do dia</h1>
        <DayBoard data={data} error={error} onDate={setDate} />
      </div>
    </SupervisorLayout>
  );
}
