// Regras da importação de colaboradores: associar colunas da planilha aos campos
// e converter cada valor para o formato que o cadastro aceita. Um valor que não
// dá para converter fica em branco com aviso, em vez de derrubar a linha.

export interface EmployeeField {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
  /** Só associa com o nome exato: a palavra aparece em outras colunas. */
  exactOnly?: boolean;
  /** Tamanho máximo no cadastro. */
  max?: number;
}

export const EMPLOYEE_FIELDS: EmployeeField[] = [
  { key: "full_name", label: "Nome Completo", required: true, max: 255, aliases: ["nome", "nome completo", "colaborador", "funcionario", "nome do colaborador", "nome do funcionario", "empregado"] },
  { key: "social_name", label: "Nome Social", max: 255, aliases: ["nome social"] },
  { key: "cpf", label: "CPF", aliases: ["cpf"] },
  { key: "rg", label: "RG", max: 20, aliases: ["rg", "identidade"] },
  { key: "pis_pasep", label: "PIS/PASEP", max: 20, aliases: ["pis", "pasep", "pis pasep", "nis"] },
  { key: "birth_date", label: "Data Nascimento", aliases: ["data nascimento", "dt nascimento", "nascimento", "dt nasc", "data nasc"] },
  { key: "gender", label: "Gênero", max: 20, aliases: ["genero", "sexo"] },
  { key: "marital_status", label: "Estado Civil", max: 30, aliases: ["estado civil"] },
  { key: "skin_color", label: "Cor / Raça", max: 50, aliases: ["cor", "raca", "cor raca", "etnia"] },
  { key: "voter_id", label: "Título Eleitoral", max: 20, aliases: ["titulo eleitoral", "titulo eleitor", "titulo"] },
  { key: "voter_zone", label: "Zona Eleitoral", max: 20, aliases: ["zona", "zona eleitoral"] },
  { key: "voter_section", label: "Seção Eleitoral", max: 20, aliases: ["secao", "secao eleitoral"] },
  { key: "email", label: "E-mail", max: 255, aliases: ["email", "e-mail"] },
  { key: "phone", label: "Telefone", max: 20, aliases: ["telefone", "celular", "fone", "whatsapp", "tel", "telefone 1", "celular 1"] },
  { key: "phone2", label: "Telefone 2", max: 20, aliases: ["telefone 2", "celular 2"] },
  { key: "address", label: "Endereço (Rua)", aliases: ["endereco", "rua", "logradouro"] },
  { key: "address_number", label: "Número", exactOnly: true, max: 10, aliases: ["numero", "n", "no", "num", "numero endereco", "endereco numero"] },
  { key: "complement", label: "Complemento", max: 100, aliases: ["complemento", "compl"] },
  { key: "neighborhood", label: "Bairro", max: 100, aliases: ["bairro"] },
  { key: "city", label: "Cidade", max: 100, aliases: ["cidade", "municipio"] },
  { key: "state", label: "UF", exactOnly: true, aliases: ["uf", "estado", "estado uf", "uf estado"] },
  { key: "zip_code", label: "CEP", aliases: ["cep"] },
  { key: "registration_number", label: "Matrícula", max: 50, aliases: ["matricula"] },
  { key: "worker_profile", label: "Perfil (administrativo/supervisor/promotor/operacional)", aliases: ["perfil"] },
  { key: "employment_type", label: "Vínculo (clt/pj/freelancer/temporario/estagiario/aprendiz)", aliases: ["vinculo", "tipo contrato", "tipo vinculo", "regime", "contratacao"] },
  { key: "position", label: "Cargo", max: 255, aliases: ["cargo", "funcao"] },
  { key: "department", label: "Departamento", max: 255, aliases: ["departamento", "depto", "setor", "area"] },
  { key: "schedule", label: "Jornada / Escala", max: 120, aliases: ["jornada", "escala", "jornada trabalho", "escala trabalho", "horario trabalho", "turno"] },
  { key: "salary", label: "Salário", aliases: ["salario", "salario mensal", "salario base"] },
  { key: "admission_date", label: "Data Admissão", aliases: ["data admissao", "admissao", "dt admissao"] },
  { key: "bank_name", label: "Banco", max: 100, aliases: ["banco"] },
  { key: "bank_agency", label: "Agência", max: 20, aliases: ["agencia"] },
  { key: "bank_account", label: "Conta", max: 30, aliases: ["conta", "conta corrente", "numero conta"] },
  { key: "bank_account_type", label: "Tipo Conta", aliases: ["tipo conta"] },
  { key: "ctps_number", label: "CTPS", max: 30, aliases: ["ctps", "carteira trabalho"] },
  { key: "cnpj", label: "CNPJ (PJ)", max: 20, aliases: ["cnpj"] },
  { key: "company_name", label: "Razão Social (PJ)", max: 255, aliases: ["razao social"] },
  { key: "status", label: "Status (ativo/afastado/ferias/desligado/suspenso)", aliases: ["status", "situacao"] },
];

const plain = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const words = (s: unknown) => plain(s).split(/[^a-z0-9]+/).filter((w) => w && !["de", "do", "da", "dos", "das", "e"].includes(w));
// Colunas de outras pessoas: nunca são o dado do colaborador
const OTHER_PERSON = ["mae", "pai", "conjuge", "dependente", "dependentes", "emergencia", "filho", "filhos", "gestor", "supervisor"];

/** Associa cada campo a uma coluna; a mesma coluna nunca vai para dois campos. */
export function autoMapColumns(columns: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  const used = new Set<string>();
  const cols = columns.map((raw) => ({ raw, words: words(raw), text: words(raw).join("") })).filter((c) => c.text);
  for (const f of EMPLOYEE_FIELDS) {
    const names = [f.label, f.key, ...f.aliases].map((a) => words(a).join(""));
    const match = cols.find((c) => !used.has(c.raw) && names.includes(c.text));
    if (match) { map[f.key] = match.raw; used.add(match.raw); }
  }
  const loose: { key: string; raw: string; score: number }[] = [];
  for (const f of EMPLOYEE_FIELDS) {
    if (map[f.key] || f.exactOnly) continue;
    for (const c of cols) {
      if (used.has(c.raw) || c.words.some((w) => OTHER_PERSON.includes(w))) continue;
      for (const alias of f.aliases) {
        const aw = words(alias);
        if (aw.every((w) => c.words.includes(w))) loose.push({ key: f.key, raw: c.raw, score: aw.length * 100 + aw.join("").length });
      }
    }
  }
  for (const m of loose.sort((a, b) => b.score - a.score)) {
    if (map[m.key] || used.has(m.raw)) continue;
    map[m.key] = m.raw;
    used.add(m.raw);
  }
  return map;
}

/** 'AAAA-MM-DD', '' se vazio, null se não for uma data. */
export function parseImportDate(value: string): string | null {
  const v = String(value ?? "").trim();
  if (!v) return "";
  const build = (y: number, m: number, d: number) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return y >= 1900 && y <= 2100 && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
  };
  const iso = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (iso) return build(+iso[1], +iso[2], +iso[3]);
  const br = v.match(/^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2}|\d{4})(?:\s.*)?$/);
  if (br) {
    let y = +br[3];
    if (br[3].length === 2) y += y > (new Date().getFullYear() % 100) + 1 ? 1900 : 2000;
    return build(y, +br[2], +br[1]);
  }
  if (/^\d+(\.\d+)?$/.test(v)) {
    const n = Math.floor(Number(v)); // data do Excel
    if (n > 1000 && n < 100000) return new Date((n - 25569) * 86400000).toISOString().slice(0, 10);
  }
  return null;
}

/** '2500.00', '' se vazio, null se não for um valor. Aceita 'R$ 2.500,00' e '2500.5'. */
export function parseImportMoney(value: string): string | null {
  let v = String(value ?? "").replace(/r\$/i, "").replace(/\s/g, "");
  if (!v || v === "-") return "";
  const comma = v.lastIndexOf(",");
  const dot = v.lastIndexOf(".");
  if (comma > dot) v = v.replace(/\./g, "").replace(",", ".");
  else if (dot > comma && comma >= 0) v = v.replace(/,/g, "");
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, ""); // 2.500
  const n = Number(v);
  return v && Number.isFinite(n) && n >= 0 && n < 1e10 ? n.toFixed(2) : null;
}

const STATES: Record<string, string> = {
  acre: "AC", alagoas: "AL", amapa: "AP", amazonas: "AM", bahia: "BA", ceara: "CE", "distrito federal": "DF", "espirito santo": "ES",
  goias: "GO", maranhao: "MA", "mato grosso": "MT", "mato grosso do sul": "MS", "minas gerais": "MG", para: "PA", paraiba: "PB", parana: "PR",
  pernambuco: "PE", piaui: "PI", "rio de janeiro": "RJ", "rio grande do norte": "RN", "rio grande do sul": "RS", rondonia: "RO", roraima: "RR",
  "santa catarina": "SC", "sao paulo": "SP", sergipe: "SE", tocantins: "TO",
};

// O primeiro padrão que combinar decide
const CHOICES: Record<string, [RegExp, string][]> = {
  worker_profile: [[/superv/, "supervisor"], [/promot/, "promotor"], [/adm/, "administrativo"], [/operac/, "operacional"]],
  employment_type: [
    [/aprendiz/, "aprendiz"], [/estag/, "estagiario"], [/tempor/, "temporario"], [/free|autonom/, "freelancer"],
    [/\bpj\b|juridic|\bmei\b|prestador/, "pj"], [/clt|celetist|efetiv|registrad|mensalist|horist|intermit/, "clt"],
  ],
  status: [
    [/inativ|deslig|demit|rescis|dispens/, "desligado"], [/feria/, "ferias"], [/afast|licenc|inss/, "afastado"], [/suspens/, "suspenso"],
    [/ativ|trabalhando|admitid|normal/, "ativo"],
  ],
  bank_account_type: [[/poup/, "poupanca"], [/corrent|\bcc\b/, "corrente"], [/salario/, "salario"]],
  gender: [[/^f|femin|mulher/, "feminino"], [/^m|mascul|homem/, "masculino"]],
};
const KEEP_IF_UNKNOWN = new Set(["gender", "bank_account_type"]);
// Documento cortado é documento errado: nesses, melhor em branco
const NEVER_CUT = new Set(["rg", "pis_pasep", "voter_id", "ctps_number", "cnpj", "bank_agency", "bank_account", "email", "phone", "phone2", "registration_number"]);

export interface NormalizedEmployee { values: Record<string, string>; errors: string[]; warnings: string[] }

/** Converte uma linha já associada aos campos. */
export function normalizeEmployeeRow(mapped: Record<string, string>): NormalizedEmployee {
  const values: Record<string, string> = {};
  const errors: string[] = [];
  const warnings: string[] = [];
  const blank = (f: EmployeeField, raw: string) => warnings.push(`${f.label.split(" (")[0]} "${raw.slice(0, 30)}" não reconhecido: fica em branco`);

  for (const f of EMPLOYEE_FIELDS) {
    const raw = String(mapped[f.key] ?? "").replace(/\s+/g, " ").trim();
    if (!raw) continue;
    let v: string | null = raw;
    const digits = raw.replace(/\D/g, "");
    if (f.key === "cpf") {
      // O Excel tira os zeros à esquerda quando a coluna é número
      const d = digits.length >= 8 ? digits.padStart(11, "0") : digits;
      v = d.length === 11 ? d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4") : null;
    } else if (f.key === "zip_code") {
      const d = digits.length === 7 ? `0${digits}` : digits;
      v = d.length === 8 ? d.replace(/(\d{5})(\d{3})/, "$1-$2") : null;
    } else if (f.key === "birth_date" || f.key === "admission_date") v = parseImportDate(raw);
    else if (f.key === "salary") v = parseImportMoney(raw);
    else if (f.key === "state") {
      const s = plain(raw);
      v = Object.values(STATES).includes(s.toUpperCase()) ? s.toUpperCase() : STATES[s] || null;
    } else if (f.key === "phone" && raw.length > 20) {
      const [first, second] = raw.split(/\s*[/;,|]\s*/);
      v = first;
      if (second && !mapped.phone2) values.phone2 = second.slice(0, 20);
    } else if (CHOICES[f.key]) {
      v = CHOICES[f.key].find(([re]) => re.test(plain(raw)))?.[1] ?? (KEEP_IF_UNKNOWN.has(f.key) ? raw.slice(0, 20) : null);
    }
    if (v === null) { blank(f, raw); continue; }
    if (f.max && v.length > f.max) {
      if (NEVER_CUT.has(f.key)) { blank(f, raw); continue; }
      v = v.slice(0, f.max).trim();
      warnings.push(`${f.label}: texto cortado em ${f.max} letras`);
    }
    if (v) values[f.key] = v;
  }
  if (!values.full_name) errors.push("Nome obrigatório");
  return { values, errors, warnings };
}
