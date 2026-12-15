import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { resolveChoice, type LinkChoice, type LinkGroup, type LinkOption, type LinkSuggestion } from "@/lib/import-links";

export const linkOptionLabel = (o: LinkOption) =>
  o.entry_time && o.exit_time ? `${o.name} (${o.entry_time.slice(0, 5)} às ${o.exit_time.slice(0, 5)})` : o.name;

interface Props {
  title: string;
  hint: string;
  groups: LinkGroup[];
  options: LinkOption[];
  suggestions: Record<string, LinkSuggestion>;
  choices: Record<string, LinkChoice>;
  canCreate: boolean;
  onChange: (key: string, choice: LinkChoice) => void;
}

/** De/para de uma coluna: cada valor da planilha e o cadastro que ele usa. */
export function EmployeeImportLinks({ title, hint, groups, options, suggestions, choices, canCreate, onChange }: Props) {
  if (!groups.length) return null;
  return (
    <section className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {groups.map(g => {
        const choice = choices[g.key] || "skip";
        const suggested = suggestions[g.key];
        const final = resolveChoice(g.label, choices);
        // Outros valores que serão criados: dá para juntar dois em um cadastro só
        const others = groups.filter(o => o.key !== g.key && (choices[o.key] === `new:${o.key}` || choice === `new:${o.key}`));
        return (
          <div key={g.key} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
            <Label className="min-w-0 text-sm sm:w-56 sm:flex-shrink-0">
              <span className="break-words">{g.label}</span>
              <span className="ml-1 text-xs text-muted-foreground">({g.count})</span>
            </Label>
            <Select value={choice} onValueChange={v => onChange(g.key, v)}>
              <SelectTrigger className="flex-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="skip">— Não preencher —</SelectItem>
                {canCreate && <SelectItem value={`new:${g.key}`}>+ Criar "{g.label}"</SelectItem>}
                {canCreate && others.map(o => (
                  <SelectItem key={o.key} value={`new:${o.key}`}>Usar o mesmo de "{o.label}"</SelectItem>
                ))}
                {options.map(o => <SelectItem key={o.id} value={`id:${o.id}`}>{linkOptionLabel(o)}</SelectItem>)}
              </SelectContent>
            </Select>
            <span className="text-xs sm:w-32 sm:flex-shrink-0">
              {final === "skip" ? <span className="text-amber-600">Fica sem preencher</span>
                : final === `new:${g.key}` ? <span className="text-primary">Será criado</span>
                : suggested?.choice === choice && suggested.match === "similar" ? <span className="text-amber-600">Parecido, confira</span>
                : <span className="text-green-600">Vinculado</span>}
            </span>
          </div>
        );
      })}
    </section>
  );
}
