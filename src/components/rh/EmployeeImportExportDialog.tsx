import { useState, useCallback, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { FileSpreadsheet, Upload, Download, Check, X, AlertCircle, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { EMPLOYEE_FIELDS, autoMapColumns, normalizeEmployeeRow } from "@/lib/employee-import";
import { groupValues, resolveChoice, suggestLinks, type LinkChoice, type LinkGroup, type LinkOption, type LinkSuggestion } from "@/lib/import-links";
import { EmployeeImportLinks, linkOptionLabel } from "@/components/rh/EmployeeImportLinks";
import { CompanySelect } from "@/components/rh/EmployeeCompanyField";
import { companyName, useAssignCompany, useCompanies } from "@/hooks/use-companies";
import * as XLSX from "xlsx";

interface ImportRow {
  id: number;
  data: Record<string, string>;
  mapped: Record<string, string>;
  selected: boolean;
  errors: string[];
  warnings: string[];
}

type LinkField = "department" | "position" | "schedule";
interface LinkColumn { groups: LinkGroup[]; suggestions: Record<string, LinkSuggestion>; choices: Record<string, LinkChoice> }
const NO_LINKS: Record<LinkField, LinkColumn> = {
  department: { groups: [], suggestions: {}, choices: {} },
  position: { groups: [], suggestions: {}, choices: {} },
  schedule: { groups: [], suggestions: {}, choices: {} },
};

interface ImportFailure { id: number; name: string; reason: string }

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  employees: any[];
  departments: any[];
  branches: any[];
  positions: LinkOption[];
  schedules: (LinkOption & { active?: boolean })[];
  /** Criam o cadastro, ou devolvem o que já existe com o mesmo nome. */
  onCreateDepartment: (name: string) => Promise<LinkOption>;
  onCreatePosition: (name: string) => Promise<LinkOption>;
  /** Grava um colaborador; a rejeição traz o motivo da recusa. */
  onImport: (row: Record<string, any>) => Promise<{ id?: string; import_updated?: boolean; schedule_kept?: boolean }>;
  /** Chamado uma vez no fim, para atualizar a lista. */
  onImported: () => void;
}

export function EmployeeImportExportDialog({ open, onOpenChange, employees, departments, branches, positions, schedules, onCreateDepartment, onCreatePosition, onImport, onImported }: Props) {
  const [mode, setMode] = useState<"choose" | "import-upload" | "import-mapping" | "import-links" | "import-preview" | "importing" | "import-result">("choose");
  const [columns, setColumns] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [importRows, setImportRows] = useState<ImportRow[]>([]);
  const [importProgress, setImportProgress] = useState(0);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: number; updated: number; scheduleKept: number; failures: ImportFailure[] }>({ ok: 0, updated: 0, scheduleKept: 0, failures: [] });
  const [links, setLinks] = useState<Record<LinkField, LinkColumn>>(NO_LINKS);
  const [defaultSchedule, setDefaultSchedule] = useState<LinkChoice>("skip");
  const { data: companies = [] } = useCompanies();
  const assignCompany = useAssignCompany();
  const [companyId, setCompanyId] = useState("");
  const [companyResult, setCompanyResult] = useState<{ kept: number; error?: string } | null>(null);
  const company = companies.find(c => c.id === companyId);

  const linkOptions: Record<LinkField, LinkOption[]> = {
    department: departments, position: positions, schedule: schedules.filter(s => s.active !== false),
  };
  /** Cadastro escolhido para o valor da linha: "id:...", "new:..." ou "skip". */
  const choiceFor = (row: ImportRow, field: LinkField) => {
    const c = resolveChoice(row.mapped[field], links[field].choices);
    return field === "schedule" && c === "skip" ? defaultSchedule : c;
  };
  const choiceName = (row: ImportRow, field: LinkField) => {
    const c = choiceFor(row, field);
    if (c.startsWith("id:")) return linkOptions[field].find(o => o.id === c.slice(3))?.name || "—";
    if (c.startsWith("new:")) return `${links[field].groups.find(g => g.key === c.slice(4))?.label} (novo)`;
    return "—";
  };
  const setChoice = (field: LinkField) => (key: string, choice: LinkChoice) =>
    setLinks(l => ({ ...l, [field]: { ...l[field], choices: { ...l[field].choices, [key]: choice } } }));
  const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setMode("choose");
    setColumns([]);
    setRawRows([]);
    setMapping({});
    setImportRows([]);
    setImportProgress(0);
    setImportError(null);
    setLinks(NO_LINKS);
    setDefaultSchedule("skip");
    setCompanyId("");
    setCompanyResult(null);
  };

  const handleClose = (v: boolean) => {
    if (!v && mode === "importing") return; // fechar no meio esconderia o resultado
    if (!v) reset();
    onOpenChange(v);
  };

  // ========== EXPORT ==========
  const handleExport = () => {
    // Departamento entra abaixo, pelo nome; a jornada não vem na lista de colaboradores
    const fields = EMPLOYEE_FIELDS.filter(f => f.key !== "department" && f.key !== "schedule");
    const headers = fields.map(f => f.label);
    const keys = fields.map(f => f.key);
    const data = employees.map(emp => {
      const row: Record<string, any> = {};
      keys.forEach((k, i) => {
        let val = emp[k] ?? "";
        if (k === "birth_date" || k === "admission_date") val = val ? String(val).slice(0, 10) : "";
        if (k === "salary") val = val ? Number(val) : "";
        row[headers[i]] = val;
      });
      // Add department and branch names
      const dept = departments.find((d: any) => d.id === emp.department_id);
      const branch = branches.find((b: any) => b.id === emp.branch_id);
      row["Departamento"] = dept?.name || "";
      row["Filial"] = branch?.name || "";
      return row;
    });

    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Colaboradores");

    // Auto column width
    const colWidths = [...headers, "Departamento", "Filial"].map(h => ({ wch: Math.max(h.length + 2, 15) }));
    ws["!cols"] = colWidths;

    XLSX.writeFile(wb, `colaboradores_${new Date().toISOString().slice(0, 10)}.xlsx`);
    handleClose(false);
  };

  // ========== IMPORT ==========
  const handleFile = (file: File) => {
    setImportError(null);
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const wb = XLSX.read(data, { type: "array" });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const json = XLSX.utils.sheet_to_json<Record<string, string>>(ws, { defval: "" });
        if (!json.length) {
          setImportError("A planilha está vazia.");
          return;
        }

        const cols = Object.keys(json[0]);
        setColumns(cols);
        const rows = json.map(r => {
          const clean: Record<string, string> = {};
          cols.forEach(c => { clean[c] = String(r[c] ?? "").trim(); });
          return clean;
        }).filter(r => Object.values(r).some(Boolean)); // linhas vazias no fim da planilha
        setRawRows(rows);

        setMapping(autoMapColumns(cols));
        setMode("import-mapping");
      } catch {
        setImportError("Não foi possível ler a planilha.");
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  }, []);

  const applyMapping = () => {
    const seenCpf = new Set<string>();
    const seenName = new Set<string>();
    const rows: ImportRow[] = rawRows.map((raw, i) => {
      const mapped: Record<string, string> = {};
      EMPLOYEE_FIELDS.forEach(f => {
        if (mapping[f.key]) {
          mapped[f.key] = raw[mapping[f.key]] || "";
        }
      });
      const { values, errors, warnings } = normalizeEmployeeRow(mapped);
      if (values.cpf) {
        if (seenCpf.has(values.cpf)) warnings.push("CPF repetido na planilha: vale a última linha");
        seenCpf.add(values.cpf);
      } else if (values.full_name) {
        const name = values.full_name.toLowerCase();
        if (seenName.has(name)) warnings.push("Nome repetido e sem CPF: vale a última linha");
        seenName.add(name);
      }
      return { id: i, data: raw, mapped: values, selected: errors.length === 0, errors, warnings };
    });
    setImportRows(rows);
    const column = (field: LinkField): LinkColumn => {
      const groups = groupValues(rows.map(r => r.mapped[field]));
      const suggestions = suggestLinks(groups, linkOptions[field], field !== "schedule");
      return { groups, suggestions, choices: Object.fromEntries(groups.map(g => [g.key, suggestions[g.key].choice])) };
    };
    setLinks({ department: column("department"), position: column("position"), schedule: column("schedule") });
    setMode("import-links");
  };

  const doImport = async () => {
    const selected = importRows.filter(r => r.selected && r.errors.length === 0);
    if (!selected.length) return;
    setImportError(null);
    setImportProgress(0);
    setMode("importing");
    // Primeiro os cadastros novos, uma vez cada; depois as pessoas
    const createdItems: Record<string, LinkOption> = {};
    try {
      for (const field of ["department", "position"] as const) {
        for (const c of new Set(selected.map(r => choiceFor(r, field)))) {
          if (!c.startsWith("new:")) continue;
          const label = links[field].groups.find(g => g.key === c.slice(4))!.label.slice(0, 200);
          createdItems[field + c] = await (field === "department" ? onCreateDepartment : onCreatePosition)(label);
        }
      }
    } catch (error: any) {
      setImportError(`Não foi possível criar departamento ou cargo: ${error?.message || "erro desconhecido"}. Nenhum colaborador foi importado.`);
      setMode("import-preview");
      return;
    }
    const linked = (row: ImportRow, field: LinkField) => {
      const c = choiceFor(row, field);
      return c.startsWith("id:") ? linkOptions[field].find(o => o.id === c.slice(3)) : createdItems[field + c];
    };
    let updated = 0;
    let scheduleKept = 0;
    const failures: ImportFailure[] = [];
    const savedIds = new Set<string>();
    for (let i = 0; i < selected.length; i++) {
      const row = selected[i];
      try {
        const { department: _department, schedule: _schedule, position: _position, ...data } = row.mapped;
        const saved = await onImport({
          ...data,
          department_id: linked(row, "department")?.id,
          position: linked(row, "position")?.name,
          schedule_id: linked(row, "schedule")?.id,
        });
        if (saved?.id) savedIds.add(saved.id);
        if (saved?.import_updated) updated++;
        if (saved?.schedule_kept) scheduleKept++;
      } catch (error: any) {
        failures.push({ id: row.id, name: row.mapped.full_name, reason: error?.message || "Erro desconhecido" });
      }
      setImportProgress(Math.round(((i + 1) / selected.length) * 100));
    }
    setCompanyResult(null);
    if (companyId && savedIds.size) {
      try {
        const { kept } = await assignCompany.mutateAsync({ company_id: companyId, employee_ids: [...savedIds], only_missing: true });
        setCompanyResult({ kept });
      } catch (error: any) {
        setCompanyResult({ kept: 0, error: error?.message || "erro desconhecido" });
      }
    }
    onImported();
    // Só as que falharam continuam marcadas, para tentar de novo sem repetir as outras
    const failed = new Set(failures.map(f => f.id));
    setImportRows(rows => rows.map(r => ({ ...r, selected: failed.has(r.id) })));
    setResult({ ok: selected.length - failures.length, updated, scheduleKept, failures });
    setMode("import-result");
  };

  const selectedCount = importRows.filter(r => r.selected && r.errors.length === 0).length;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="flex h-[90vh] max-w-4xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5" />
            {mode === "choose" ? "Importar / Exportar Colaboradores" :
             mode === "importing" ? "Importando..." :
             mode === "import-result" ? "Resultado da importação" :
             mode === "import-upload" ? "Upload da Planilha" :
             mode === "import-links" ? "Departamentos, cargos e jornadas" :
             mode === "import-mapping" ? "Mapeamento de Colunas" : "Pré-visualização"}
          </DialogTitle>
        </DialogHeader>

        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); }} />

        {importError && mode !== "import-preview" && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {importError}
          </div>
        )}

        {mode === "choose" && (
          <div className="grid grid-cols-2 gap-4 py-6">
            <button onClick={() => setMode("import-upload")} className="flex flex-col items-center gap-3 p-8 rounded-xl border-2 border-dashed border-muted-foreground/30 hover:border-primary hover:bg-primary/5 transition-all">
              <Upload className="h-10 w-10 text-primary" />
              <span className="font-semibold text-lg">Importar</span>
              <span className="text-sm text-muted-foreground text-center">Envie uma planilha XLSX/CSV com os dados dos colaboradores</span>
            </button>
            <button onClick={handleExport} className="flex flex-col items-center gap-3 p-8 rounded-xl border-2 border-dashed border-muted-foreground/30 hover:border-primary hover:bg-primary/5 transition-all">
              <Download className="h-10 w-10 text-primary" />
              <span className="font-semibold text-lg">Exportar</span>
              <span className="text-sm text-muted-foreground text-center">Baixe todos os colaboradores em formato XLSX</span>
            </button>
          </div>
        )}

        {mode === "import-upload" && (
          <div
            className="flex flex-col items-center gap-4 p-12 rounded-xl border-2 border-dashed border-muted-foreground/30 hover:border-primary transition-all cursor-pointer"
            onClick={() => fileRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={handleDrop}
          >
            <FileSpreadsheet className="h-16 w-16 text-muted-foreground" />
            <p className="text-lg font-medium">Arraste a planilha aqui ou clique para selecionar</p>
            <p className="text-sm text-muted-foreground">Formatos aceitos: .xlsx, .xls, .csv</p>
          </div>
        )}

        {mode === "import-mapping" && (
          <div className="flex min-h-0 flex-1 flex-col space-y-4">
            <p className="text-sm text-muted-foreground">Mapeie as colunas da planilha para os campos do sistema. Encontramos <strong>{rawRows.length}</strong> linhas.</p>
            <div className="min-h-0 flex-1 overflow-y-auto pr-2">
              <div className="space-y-2">
                {EMPLOYEE_FIELDS.map(f => (
                  <div key={f.key} className="flex items-center gap-3">
                    <Label className="w-48 text-sm flex-shrink-0">
                      {f.label}
                      {f.required && <span className="text-destructive ml-1">*</span>}
                    </Label>
                    <Select value={mapping[f.key] || "__none__"} onValueChange={v => setMapping(p => ({ ...p, [f.key]: v === "__none__" ? "" : v }))}>
                      <SelectTrigger className="flex-1">
                        <SelectValue placeholder="Não mapear" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Não mapear —</SelectItem>
                        {columns.map(c => (
                          <SelectItem key={c} value={c}>{c}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-between border-t pt-3">
              <Button variant="outline" onClick={() => setMode("import-upload")}>Voltar</Button>
              <Button onClick={applyMapping} disabled={!mapping.full_name}>Continuar</Button>
            </div>
          </div>
        )}

        {mode === "import-links" && (
          <div className="flex min-h-0 flex-1 flex-col space-y-4">
            <p className="text-sm text-muted-foreground">
              Na empresa, escolha o CNPJ de quem será importado. Abaixo, à esquerda, o que está na planilha (e em quantas pessoas). À direita, o cadastro que será usado.
            </p>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pr-2">
              {companies.length > 0 && (
                <section className="space-y-2">
                  <div>
                    <h3 className="text-sm font-semibold">Empresa (CNPJ)</h3>
                    <p className="text-xs text-muted-foreground">Vale para todos desta planilha. Quem já está em outra empresa continua nela.</p>
                  </div>
                  <CompanySelect value={companyId} onChange={setCompanyId} />
                </section>
              )}
              <EmployeeImportLinks title="Departamentos" hint="Só é criado o que não existe no cadastro."
                {...links.department} options={linkOptions.department} canCreate onChange={setChoice("department")} />
              <EmployeeImportLinks title="Cargos" hint="Só é criado o que não existe no cadastro."
                {...links.position} options={linkOptions.position} canCreate onChange={setChoice("position")} />
              <EmployeeImportLinks title="Jornadas" hint="Escolha entre as jornadas cadastradas. Para usar uma nova, cadastre a jornada antes de importar."
                {...links.schedule} options={linkOptions.schedule} canCreate={false} onChange={setChoice("schedule")} />
              <section className="space-y-2">
                <div>
                  <h3 className="text-sm font-semibold">Jornada para os demais</h3>
                  <p className="text-xs text-muted-foreground">
                    Vale para quem não teve a jornada definida acima. Quem já tem jornada no sistema continua com a dele.
                  </p>
                </div>
                <Select value={defaultSchedule} onValueChange={setDefaultSchedule}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="skip">— Deixar sem jornada —</SelectItem>
                    {linkOptions.schedule.map(s => <SelectItem key={s.id} value={`id:${s.id}`}>{linkOptionLabel(s)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </section>
            </div>
            <div className="flex justify-between border-t pt-3">
              <Button variant="outline" onClick={() => setMode("import-mapping")}>Voltar</Button>
              <Button onClick={() => setMode("import-preview")}>Pré-visualizar</Button>
            </div>
          </div>
        )}

        {mode === "import-preview" && (
          <div className="flex min-h-0 flex-1 flex-col space-y-4">
            {importError && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                {importError}
              </div>
            )}
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                <strong>{selectedCount}</strong> de {importRows.length} prontos para importar{companies.length > 0 && <> • Empresa: <strong>{company ? companyName(company) : "não definida"}</strong></>}
              </p>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setImportRows(r => r.map(row => ({ ...row, selected: row.errors.length === 0 })))}>Selecionar válidos</Button>
                <Button variant="outline" size="sm" onClick={() => setImportRows(r => r.map(row => ({ ...row, selected: false })))}>Desmarcar todos</Button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10"></TableHead>
                    <TableHead>Nome</TableHead>
                    <TableHead>CPF</TableHead>
                    <TableHead>Cargo</TableHead>
                    <TableHead>Departamento</TableHead>
                    <TableHead>Jornada</TableHead>
                    <TableHead>Vínculo</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {importRows.map(row => (
                    <TableRow key={row.id} className={cn(row.errors.length > 0 && "bg-destructive/5")}>
                      <TableCell>
                        <Checkbox
                          checked={row.selected}
                          disabled={row.errors.length > 0}
                          onCheckedChange={v => setImportRows(r => r.map(rr => rr.id === row.id ? { ...rr, selected: !!v } : rr))}
                        />
                      </TableCell>
                      <TableCell className="font-medium">{row.mapped.full_name || "—"}</TableCell>
                      <TableCell>{row.mapped.cpf || "—"}</TableCell>
                      <TableCell>{choiceName(row, "position")}</TableCell>
                      <TableCell>{choiceName(row, "department")}</TableCell>
                      <TableCell>{choiceName(row, "schedule")}</TableCell>
                      <TableCell>{row.mapped.employment_type || "—"}</TableCell>
                      <TableCell>
                        {row.errors.length > 0 ? (
                          <Badge variant="destructive" className="gap-1"><AlertCircle className="h-3 w-3" />{row.errors[0]}</Badge>
                        ) : row.warnings.length > 0 ? (
                          <div className="space-y-0.5 text-xs text-amber-600">
                            {row.warnings.map(w => <div key={w}>{w}</div>)}
                          </div>
                        ) : (
                          <Badge variant="outline" className="gap-1 text-green-600 border-green-200"><Check className="h-3 w-3" />OK</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="flex justify-between border-t pt-3">
              <Button variant="outline" onClick={() => setMode("import-links")}>Voltar</Button>
              <Button onClick={doImport} disabled={selectedCount === 0} className="gap-2">
                <Upload className="h-4 w-4" /> Importar {selectedCount} colaboradores
              </Button>
            </div>
          </div>
        )}

        {mode === "importing" && (
          <div className="space-y-4 py-8 text-center">
            <Loader2 className="h-10 w-10 animate-spin mx-auto text-primary" />
            <Progress value={importProgress} className="w-full" />
            <p className="text-sm text-muted-foreground">{importProgress}% concluído. Não feche esta janela.</p>
          </div>
        )}

        {mode === "import-result" && (
          <div className="flex min-h-0 flex-1 flex-col space-y-4">
            <div className="flex items-center gap-2 text-sm">
              {result.failures.length === 0 ? <Check className="h-5 w-5 text-green-600" /> : <AlertCircle className="h-5 w-5 text-destructive" />}
              <p>
                <strong>{result.ok}</strong> colaborador(es) importado(s)
                {result.failures.length > 0 && <>, <strong className="text-destructive">{result.failures.length}</strong> com erro. Corrija o motivo abaixo e tente de novo só com estes.</>}
              </p>
            </div>
            {(result.updated > 0 || result.scheduleKept > 0) && (
              <div className="text-sm text-muted-foreground">
                {result.updated > 0 && <p>Já estavam no cadastro e foram atualizados, sem duplicar: {result.updated}.</p>}
                {result.scheduleKept > 0 && <p>Já tinham outra jornada e continuaram com ela: {result.scheduleKept}.</p>}
              </div>
            )}
            {companyResult?.error ? (
              <p className="text-sm text-destructive">Os colaboradores foram salvos, mas a empresa não foi definida: {companyResult.error}. Marque-os em Colaboradores e toque em "Definir empresa".</p>
            ) : companyResult && company && (
              <p className="text-sm text-muted-foreground">
                Empresa definida: {companyName(company)}.{companyResult.kept > 0 && ` Já estavam em outra empresa e continuaram nela: ${companyResult.kept}.`}
              </p>
            )}
            {result.failures.length > 0 && (
              <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow><TableHead>Nome</TableHead><TableHead>Motivo</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.failures.map(f => (
                      <TableRow key={f.id}>
                        <TableCell className="font-medium">{f.name}</TableCell>
                        <TableCell className="text-sm text-destructive">{f.reason}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <div className="flex justify-between border-t pt-3">
              {result.failures.length > 0 ? <Button variant="outline" onClick={() => setMode("import-preview")}>Tentar de novo ({result.failures.length})</Button> : <span />}
              <Button onClick={() => handleClose(false)}>Fechar</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
