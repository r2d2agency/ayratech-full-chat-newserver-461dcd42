// Impressão digital do app do promotor: muda só quando muda algo que o app dele
// usa. Uma publicação que mexe apenas no painel mantém o valor, e o aviso de
// atualização não aparece no celular do promotor.
//
// Parte das telas em src/pages/promotor e segue os imports. A conta é feita sobre
// os arquivos-fonte (e não sobre o código gerado), porque a build grava a hora
// dentro do código e mudaria sempre.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

export const PROMOTER_HASH_PLACEHOLDER = "__PROMOTER_APP_HASH_VALUE__";

const slash = (p) => p.split(sep).join("/");
const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

/** "pacote@versão" de um arquivo dentro de node_modules. */
function packageOf(file) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    const { name, version } = JSON.parse(readFileSync(manifest, "utf8"));
    if (name && version) return `${name}@${version}`;
  }
  return "";
}

/** Arquivos e pacotes que formam o app do promotor. `imports(id)` devolve os ids importados. */
export function promoterParts(root, ids, imports) {
  const rel = (id) => slash(relative(root, id.split("?")[0]));
  const queue = ids.filter((id) => {
    const file = rel(id);
    return file.startsWith("src/pages/promotor/Promotor") || file === "src/main.tsx";
  });
  const seen = new Set();
  const files = new Set();
  const packages = new Set();
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id) || id.startsWith("\0")) continue;
    seen.add(id);
    const path = id.split("?")[0];
    if (path.includes("node_modules")) { packages.add(packageOf(path)); continue; }
    const file = rel(path);
    // App.tsx importa o sistema inteiro: dele só interessam as linhas do promotor.
    if (file === "src/App.tsx" || !existsSync(path)) continue;
    files.add(file);
    queue.push(...imports(id));
  }
  return { files: [...files].sort(), packages: [...packages].filter(Boolean).sort() };
}

const EXTRA = ["src/components/layout/PWAUpdateBanner.tsx", "index.html", "tailwind.config.ts", "public/push-sw.js", "public/manifest.webmanifest"];

export function promoterHash(root, { files, packages }) {
  const hash = createHash("sha256");
  for (const file of [...files, ...EXTRA]) {
    if (existsSync(join(root, file))) hash.update(`${file}\n${read(join(root, file))}\n`);
  }
  const app = join(root, "src/App.tsx");
  if (existsSync(app)) hash.update(read(app).split("\n").filter((line) => /promotor/i.test(line)).join("\n"));
  hash.update(packages.join("\n"));
  return hash.digest("hex").slice(0, 16);
}

export function promoterVersionPlugin(root) {
  let value = null;
  return {
    name: "promoter-version",
    apply: "build",
    renderStart() {
      const parts = promoterParts(root, [...this.getModuleIds()], (id) => {
        const info = this.getModuleInfo(id);
        return info ? [...info.importedIds, ...info.dynamicallyImportedIds] : [];
      });
      if (!parts.files.some((f) => f.startsWith("src/pages/promotor/"))) this.error("Telas do promotor não encontradas para calcular a versão do app");
      value = promoterHash(root, parts);
      if (process.env.PROMOTER_VERSION_DEBUG) console.log(JSON.stringify(parts, null, 1));
      console.log(`Promoter app version ${value} (${parts.files.length} files)`);
    },
    // Antes de o Rollup calcular o nome do arquivo, para o nome acompanhar o conteúdo.
    renderChunk(code) {
      return code.includes(PROMOTER_HASH_PLACEHOLDER)
        ? { code: code.replaceAll(PROMOTER_HASH_PLACEHOLDER, value), map: null }
        : null;
    },
    writeBundle({ dir }) {
      const target = join(dir, "version.json");
      writeFileSync(target, `${JSON.stringify({ ...JSON.parse(readFileSync(target, "utf8")), promoterHash: value }, null, 2)}\n`);
    },
  };
}
