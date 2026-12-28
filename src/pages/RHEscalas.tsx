import { useState } from "react";
import { MainLayout } from "@/components/layout/MainLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Plus, Trash2, Pencil, Users, Calendar, CalendarRange, Copy } from "lucide-react";
import {
  useSchedules, useSaveSchedule, useDeleteSchedule,
  useScheduleAssignments, useAssignSchedule, useRemoveAssignment,
  useNovemberScheduleCorrectionPreview, useCorrectNovemberSchedules,
} from "@/hooks/use-rh-schedules";
import { useEmployees } from "@/hooks/use-rh";
import { SchedulePeriodDialog } from "@/components/rh/SchedulePeriodDialog";
import { toast } from "sonner";

const DAYS = [
  { v: 0, l: 'Dom' }, { v: 1, l: 'Seg' }, { v: 2, l: 'Ter' },
  { v: 3, l: 'Qua' }, { v: 4, l: 'Qui' }, { v: 5, l: 'Sex' }, { v: 6, l: 'Sáb' },
];

const TYPE_PRESETS: Record<string, any> = {
  '5x2':    { weekly_hours: 44, daily_hours: 8.8, workdays: [1,2,3,4,5], dsr_day: 0, entry_time: '08:00', exit_time: '17:48', break_start: '12:00', break_end: '13:00' },
  '6x1':    { weekly_hours: 44, daily_hours: 7.33, workdays: [1,2,3,4,5,6], dsr_day: 0, entry_time: '08:00', exit_time: '15:20', break_start: '12:00', break_end: '13:00' },
  '12x36':  { weekly_hours: 36, daily_hours: 12, workdays: [1,3,5], dsr_day: 0, entry_time: '07:00', exit_time: '19:00', break_start: '12:00', break_end: '13:00' },
  '4x2':    { weekly_hours: 44, daily_hours: 11, workdays: [1,2,3,4], dsr_day: 0, entry_time: '07:00', exit_time: '18:00', break_start: '12:00', break_end: '13:00' },
  'livre':  { weekly_hours: 44, daily_hours: 8.8, workdays: [1,2,3,4,5], dsr_day: 0, entry_time: '00:00', exit_time: '00:00', break_start: '00:00', break_end: '00:00' },
};

const EMPTY: any = { name: '', schedule_type: '5x2', ...TYPE_PRESETS['5x2'], tolerance_minutes: 10, break_minutes: 60, night_shift: false, active: true, notes: '' };

const TIME_FIELDS = ['schedule_type', 'weekly_hours', 'daily_hours', 'break_minutes', 'entry_time', 'exit_time', 'break_start', 'break_end', 'workdays', 'dsr_day', 'tolerance_minutes', 'pattern'];
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const br = (d?: string | null) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Não foi possível salvar');

export default function RHEscalas() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>({ ...EMPTY });
  const [assignOpen, setAssignOpen] = useState<any>(null);
  const [periodOpen, setPeriodOpen] = useState(false);
  const [original, setOriginal] = useState<any>(null);
  const [validity, setValidity] = useState<'date' | 'always'>('date');
  const [validFrom, setValidFrom] = useState(today());
  const [novemberCorrectionOpen, setNovemberCorrectionOpen] = useState(false);

  const { data: schedules = [] } = useSchedules();
  const { data: employees = [] } = useEmployees({ status: 'ativo' });
  const {
    data: novemberCorrectionCandidates = [],
    isLoading: loadingNovemberCorrection,
    error: novemberCorrectionError,
  } = useNovemberScheduleCorrectionPreview(novemberCorrectionOpen);
  const save = useSaveSchedule();
  const del = useDeleteSchedule();
  const correctNovember = useCorrectNovemberSchedules();

  const openNew = () => { setForm({ ...EMPTY }); setOriginal(null); setOpen(true); };
  const openEdit = (s: any, copy = false) => {
    const loaded: any = {
      ...s,
      workdays: s.workdays || [1,2,3,4,5],
      entry_time: (s.entry_time || '08:00').slice(0,5),
      exit_time: (s.exit_time || '17:48').slice(0,5),
      break_start: (s.break_start || '12:00').slice(0,5),
      break_end: (s.break_end || '13:00').slice(0,5),
    };
    if (copy) { delete loaded.id; loaded.name = `${s.name} (cópia)`; loaded.active = true; }
    setForm(loaded);
    setOriginal(copy ? null : loaded);
    setValidity('date');
    setValidFrom(today());
    setOpen(true);
  };

  const changeType = (t: string) => {
    setForm((f: any) => ({ ...f, schedule_type: t, ...(TYPE_PRESETS[t] || {}) }));
  };

  const toggleDay = (d: number) => {
    setForm((f: any) => {
      const wd: number[] = f.workdays || [];
      return { ...f, workdays: wd.includes(d) ? wd.filter(x => x !== d) : [...wd, d].sort() };
    });
  };

  // Só pergunta desde quando vale se os horários mudaram.
  const timesChanged = Boolean(original && TIME_FIELDS.some((f) => JSON.stringify(form[f] ?? null) !== JSON.stringify(original[f] ?? null)));

  const submit = () => {
    if (!form.name) { toast.error('Nome obrigatório'); return; }
    if (timesChanged && validity === 'date' && !validFrom) { toast.error('Informe a partir de quando vale'); return; }
    const effective_from = timesChanged && validity === 'date' ? validFrom : undefined;
    save.mutate({ ...form, effective_from }, {
      onSuccess: () => { toast.success(effective_from ? `Escala salva, valendo a partir de ${br(effective_from)}` : 'Escala salva'); setOpen(false); },
      onError: (e) => toast.error(errorText(e)),
    });
  };

  return (
    <MainLayout>
      <div className="p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold">Escalas de Trabalho</h1>
            <p className="text-sm text-muted-foreground">5x2, 6x1, 12x36 e escalas personalizadas com DSR e tolerância</p>
          </div>
          <div className="flex gap-2 flex-wrap justify-end">
            <Button variant="outline" onClick={() => setNovemberCorrectionOpen(true)}>
              <Calendar className="h-4 w-4 mr-1" /> Corrigir novembro/2026
            </Button>
            <Button variant="outline" onClick={() => setPeriodOpen(true)}>
              <CalendarRange className="h-4 w-4 mr-1" /> Aplicar por período
            </Button>
            <Button onClick={openNew}><Plus className="h-4 w-4 mr-1" /> Nova Escala</Button>
          </div>
        </div>

        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nome</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Jornada</TableHead>
                  <TableHead>Dias</TableHead>
                  <TableHead>Horário</TableHead>
                  <TableHead>Colaboradores</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {schedules.map((s: any) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-medium">{s.name}</TableCell>
                    <TableCell><Badge variant="outline">{s.schedule_type}</Badge></TableCell>
                    <TableCell>{s.weekly_hours}h/sem</TableCell>
                    <TableCell className="text-xs">
                      {(s.workdays || []).map((d: number) => DAYS[d]?.l).join(', ')}
                    </TableCell>
                    <TableCell className="text-xs">{s.pattern?.per_day ? <Badge variant="outline">Personalizado por dia</Badge> : `${(s.entry_time || '').slice(0,5)} - ${(s.exit_time || '').slice(0,5)}`}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => setAssignOpen(s)}>
                        <Users className="h-3 w-3 mr-1" /> {s.assigned_count || 0}
                      </Button>
                    </TableCell>
                    <TableCell>{s.active ? <Badge>Ativa</Badge> : <Badge variant="secondary">Inativa</Badge>}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="icon" title="Editar" onClick={() => openEdit(s)}><Pencil className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" title="Duplicar" onClick={() => openEdit(s, true)}><Copy className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" onClick={() => { if (confirm('Excluir escala?')) del.mutate(s.id); }}><Trash2 className="h-4 w-4" /></Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!schedules.length && <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">Nenhuma escala cadastrada</TableCell></TableRow>}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <SchedulePeriodDialog open={periodOpen} onOpenChange={setPeriodOpen} schedules={schedules} />

        <Dialog open={novemberCorrectionOpen} onOpenChange={setNovemberCorrectionOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Corrigir jornadas de novembro/2026</DialogTitle>
              <DialogDescription>
                A jornada atualmente vigente será aplicada desde 01/11. Para quem foi admitido depois dessa data,
                o ajuste começa na data de admissão. A correção não altera outros meses nem as batidas.
              </DialogDescription>
            </DialogHeader>
            {loadingNovemberCorrection ? (
              <p className="text-sm text-muted-foreground">Verificando colaboradores...</p>
            ) : novemberCorrectionError ? (
              <p className="text-sm text-destructive">Não foi possível carregar a lista de colaboradores.</p>
            ) : novemberCorrectionCandidates.length ? (
              <div className="max-h-60 overflow-y-auto rounded border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Colaborador</TableHead>
                      <TableHead>Jornada</TableHead>
                      <TableHead>Início atual</TableHead>
                      <TableHead>Início corrigido</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {novemberCorrectionCandidates.map((candidate) => (
                      <TableRow key={candidate.assignment_id}>
                        <TableCell>{candidate.full_name}</TableCell>
                        <TableCell>{candidate.schedule_name}</TableCell>
                        <TableCell>{String(candidate.start_date).slice(0, 10).split('-').reverse().join('/')}</TableCell>
                        <TableCell>{String(candidate.corrected_start_date).slice(0, 10).split('-').reverse().join('/')}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                Nenhum colaborador ativo precisa de correção. A rotina considera apenas jornadas vigentes atribuídas durante novembro.
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setNovemberCorrectionOpen(false)}>Cancelar</Button>
              <Button
                disabled={!novemberCorrectionCandidates.length || loadingNovemberCorrection || Boolean(novemberCorrectionError) || correctNovember.isPending}
                onClick={() => correctNovember.mutate(undefined, {
                  onSuccess: (result) => {
                    toast.success(`Jornada corrigida para ${result.corrected_count} colaborador(es)`);
                    setNovemberCorrectionOpen(false);
                  },
                  onError: (error) => toast.error(
                    `Não foi possível corrigir as jornadas: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
                  ),
                })}
              >
                {correctNovember.isPending ? 'Corrigindo...' : 'Aplicar correção'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Escala editor */}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col p-0">
            <DialogHeader className="px-6 pt-6"><DialogTitle>{form.id ? 'Editar' : 'Nova'} Escala</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-3 overflow-y-auto px-6 py-2 flex-1">
              <div className="col-span-2">
                <Label>Nome *</Label>
                <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Ex: Comercial 5x2" />
              </div>
              <div>
                <Label>Tipo</Label>
                <Select value={form.schedule_type} onValueChange={changeType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="5x2">5x2 (Seg-Sex)</SelectItem>
                    <SelectItem value="6x1">6x1 (Seg-Sab)</SelectItem>
                    <SelectItem value="12x36">12x36</SelectItem>
                    <SelectItem value="4x2">4x2</SelectItem>
                    <SelectItem value="livre">Jornada Livre</SelectItem>
                    <SelectItem value="personalizado">Personalizado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Horas semanais</Label>
                <Input type="number" step="0.5" value={form.weekly_hours} onChange={e => setForm({ ...form, weekly_hours: parseFloat(e.target.value) })} />
              </div>
              <div>
                <Label>Entrada</Label>
                <Input type="time" value={form.entry_time} onChange={e => setForm({ ...form, entry_time: e.target.value })} />
              </div>
              <div>
                <Label>Saída</Label>
                <Input type="time" value={form.exit_time} onChange={e => setForm({ ...form, exit_time: e.target.value })} />
              </div>
              <div>
                <Label>Início intervalo</Label>
                <Input type="time" value={form.break_start} onChange={e => setForm({ ...form, break_start: e.target.value })} />
              </div>
              <div>
                <Label>Fim intervalo</Label>
                <Input type="time" value={form.break_end} onChange={e => setForm({ ...form, break_end: e.target.value })} />
              </div>
              <div>
                <Label>Tolerância (min)</Label>
                <Input type="number" value={form.tolerance_minutes} onChange={e => setForm({ ...form, tolerance_minutes: parseInt(e.target.value) })} />
              </div>
              <div>
                <Label>DSR (dia)</Label>
                <Select value={String(form.dsr_day ?? 0)} onValueChange={v => setForm({ ...form, dsr_day: parseInt(v) })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{DAYS.map(d => <SelectItem key={d.v} value={String(d.v)}>{d.l}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="col-span-2">
                <Label>Dias de trabalho</Label>
                <div className="flex gap-2 flex-wrap mt-1">
                  {DAYS.map(d => (
                    <Button key={d.v} type="button" size="sm"
                      variant={(form.workdays || []).includes(d.v) ? 'default' : 'outline'}
                      onClick={() => toggleDay(d.v)}>{d.l}</Button>
                  ))}
                </div>
              </div>

              <div className="col-span-2 border-t pt-3">
                <div className="flex items-center justify-between">
                  <div>
                    <Label>Horários diferentes por dia</Label>
                    <p className="text-xs text-muted-foreground">Ex: Seg-Sex 08:00-18:00, Sáb 08:00-12:00</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={form.pattern?.per_day ? 'default' : 'outline'}
                    onClick={() => {
                      const enabled = !form.pattern?.per_day;
                      const days: Record<string, any> = { ...(form.pattern?.days || {}) };
                      if (enabled) {
                        (form.workdays || []).forEach((d: number) => {
                          if (!days[d]) days[d] = {
                            entry: form.entry_time || '08:00',
                            exit: form.exit_time || '18:00',
                            break_start: form.break_start || '12:00',
                            break_end: form.break_end || '13:00',
                          };
                        });
                      }
                      setForm({ ...form, pattern: { ...(form.pattern || {}), per_day: enabled, days } });
                    }}
                  >
                    {form.pattern?.per_day ? 'Ativado' : 'Ativar'}
                  </Button>
                </div>
                {form.pattern?.per_day && (
                  <div className="mt-3 space-y-2">
                    {DAYS.filter(d => (form.workdays || []).includes(d.v)).map(d => {
                      const day = form.pattern?.days?.[d.v] || { entry: '08:00', exit: '18:00', break_start: '12:00', break_end: '13:00' };
                      const setDay = (patch: any) => {
                        const days = { ...(form.pattern?.days || {}), [d.v]: { ...day, ...patch } };
                        setForm({ ...form, pattern: { ...form.pattern, days } });
                      };
                      return (
                        <div key={d.v} className="grid grid-cols-5 gap-2 items-center bg-muted/40 rounded p-2">
                          <div className="text-sm font-medium">{d.l}</div>
                          <div>
                            <Label className="text-[10px]">Entrada</Label>
                            <Input type="time" value={day.entry} onChange={e => setDay({ entry: e.target.value })} />
                          </div>
                          <div>
                            <Label className="text-[10px]">Saída</Label>
                            <Input type="time" value={day.exit} onChange={e => setDay({ exit: e.target.value })} />
                          </div>
                          <div>
                            <Label className="text-[10px]">Ini. Intervalo</Label>
                            <Input type="time" value={day.break_start || ''} onChange={e => setDay({ break_start: e.target.value })} />
                          </div>
                          <div>
                            <Label className="text-[10px]">Fim Intervalo</Label>
                            <Input type="time" value={day.break_end || ''} onChange={e => setDay({ break_end: e.target.value })} />
                          </div>
                        </div>
                      );
                    })}
                    <p className="text-xs text-muted-foreground">Os campos "Entrada/Saída" acima passam a servir apenas como padrão para dias sem configuração específica.</p>
                  </div>
                )}
              </div>

              <div className="col-span-2">
                <Label>Observações</Label>
                <Textarea value={form.notes || ''} onChange={e => setForm({ ...form, notes: e.target.value })} />
              </div>
              {timesChanged && (
                <div className="col-span-2 rounded border border-primary/40 bg-primary/5 p-3 space-y-2">
                  <Label>Desde quando o novo horário vale?</Label>
                  <label className="flex items-center gap-2 text-sm flex-wrap">
                    <input type="radio" name="validity" checked={validity === 'date'} onChange={() => setValidity('date')} />
                    A partir de
                    <Input type="date" aria-label="Vale a partir de" className="w-40" value={validFrom} disabled={validity !== 'date'} onChange={e => setValidFrom(e.target.value)} />
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name="validity" checked={validity === 'always'} onChange={() => setValidity('always')} />
                    Em todos os dias, inclusive os que já passaram
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {validity === 'date'
                      ? 'Os dias anteriores continuam com o horário antigo, guardado em uma cópia desta escala.'
                      : 'O ponto dos dias passados será recalculado. Use só para corrigir uma escala cadastrada errada.'}
                  </p>
                </div>
              )}
            </div>
            <DialogFooter className="px-6 pb-6 pt-3 border-t">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancelar</Button>
              <Button onClick={submit} disabled={save.isPending}>Salvar</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Assignments */}
        <Dialog open={!!assignOpen} onOpenChange={() => setAssignOpen(null)}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>Colaboradores — {assignOpen?.name}</DialogTitle></DialogHeader>
            {assignOpen && <AssignmentPanel schedule={assignOpen} employees={employees} />}
          </DialogContent>
        </Dialog>
      </div>
    </MainLayout>
  );
}

function AssignmentPanel({ schedule, employees }: any) {
  const [empId, setEmpId] = useState('');
  const [start, setStart] = useState(today());
  const { data: assignments = [] } = useScheduleAssignments(schedule.id);
  const assign = useAssignSchedule();
  const remove = useRemoveAssignment();

  const addOne = () => {
    if (!empId || !start) return;
    assign.mutate({ employee_id: empId, schedule_id: schedule.id, start_date: start }, {
      onSuccess: () => { toast.success(`Colaborador atribuído a partir de ${br(start)}`); setEmpId(''); },
      onError: (e) => toast.error(errorText(e)),
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Select value={empId} onValueChange={setEmpId}>
          <SelectTrigger><SelectValue placeholder="Selecionar colaborador..." /></SelectTrigger>
          <SelectContent>
            {employees.map((e: any) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input type="date" aria-label="A partir de" className="w-40 shrink-0" value={start} onChange={e => setStart(e.target.value)} />
        <Button onClick={addOne} disabled={!empId || !start || assign.isPending}>Atribuir</Button>
      </div>
      <Table>
        <TableHeader>
          <TableRow><TableHead>Nome</TableHead><TableHead>De</TableHead><TableHead>Até</TableHead><TableHead>Status</TableHead><TableHead></TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {assignments.map((a: any) => (
            <TableRow key={a.id}>
              <TableCell>{a.full_name}</TableCell>
              <TableCell className="text-xs">{br(a.start_date)}</TableCell>
              <TableCell className="text-xs">{br(a.end_date) || 'em diante'}</TableCell>
              <TableCell>{!a.active ? <Badge variant="outline">Substituída</Badge>
                : a.end_date && a.end_date < today() ? <Badge variant="secondary">Encerrada</Badge>
                : a.start_date > today() ? <Badge variant="outline">Começa depois</Badge> : <Badge>Ativa</Badge>}</TableCell>
              <TableCell className="text-right">
                {a.active && !(a.end_date && a.end_date < today()) && <Button variant="ghost" size="icon" onClick={() => remove.mutate(a.id)}><Trash2 className="h-4 w-4" /></Button>}
              </TableCell>
            </TableRow>
          ))}
          {!assignments.length && <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-4">Nenhum colaborador</TableCell></TableRow>}
        </TableBody>
      </Table>
    </div>
  );
}
