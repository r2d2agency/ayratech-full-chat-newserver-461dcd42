# App do promotor: iOS e uso offline

O app iOS é o mesmo código do PWA, empacotado com Capacitor (`ios/`). Requer iOS 16 ou superior.

## Gerar o app

Precisa de um Mac com Xcode e Node 24, e de uma conta Apple Developer.

1. `npm ci --legacy-peer-deps`
2. Confira `VITE_API_URL` no `.env` (em 02/12/2026 apontava para `api2.ayratech.app.br`, que
   respondia 503; `api2.ayratech.app` estava no ar): esse endereço fica gravado dentro do app.
3. `npm run ios:sync` (build + modelos faciais + cópia para o projeto iOS)
4. `npx cap open ios` e, em *Signing & Capabilities*, escolha o time da empresa.
5. *Product > Archive* e envie ao TestFlight / App Store Connect.

Antes da primeira publicação: confirmar o identificador `br.com.ayratech.promotor`
(não muda depois de publicado) e trocar o ícone padrão em
`ios/App/App/Assets.xcassets` por um PNG de 1024x1024 sem transparência.

Sem Mac: use o workflow abaixo para testar. A versão assinada para a loja precisa
de um Mac ou de um serviço como o Codemagic.

## Teste local no iPhone, sem App Store

1. Envie o código para a branch `ios-teste`. O workflow **iOS build** (GitHub
   Actions) gera o artefato `ayratech-promotor-ipa`, sem assinatura.
2. Baixe e extraia o artefato no Windows.
3. Com o iPhone no cabo, abra o `.ipa` no Sideloadly (ou AltStore) e entre com um
   Apple ID gratuito. Ele assina e instala. Use um Apple ID só para testes.
4. No iPhone: *Ajustes > Geral > VPN e Gerenciamento de Dispositivo* > confiar no
   Apple ID, e *Ajustes > Privacidade e Segurança > Modo de Desenvolvedor* > ativar.

Limites do Apple ID gratuito: o app vence em 7 dias (basta reinstalar) e cabem até
3 apps assim por aparelho. Não serve para distribuir aos promotores.
O app de teste usa o `VITE_API_URL` definido no workflow (`https://api2.ayratech.app`),
ou seja, grava dados reais. Use um promotor de teste.

## Atualizações

Toda mudança no app exige novo `npm run ios:sync` e nova versão na loja. O PWA
continua sendo atualizado pelo deploy normal.

## Como funciona offline

- O primeiro login precisa de internet. Depois, a sessão (30 dias) abre direto.
- Com internet, o app baixa as rotas de **hoje e amanhã**.
- Check-in, checkout, fotos, execução e ponto ficam no aparelho e são enviados
  em ordem quando há conexão e o app está **aberto**. O iOS não envia com o app fechado.
- O servidor grava a hora real da ação (`offline_at` / `offline_local_time`), até
  7 dias atrás. A hora é a do relógio do aparelho; check-ins offline ficam
  marcados em `route_execution_logs` e pontos em `time_punches.is_offline`.
- Área do PDV, jornada e intervalo são validados no envio; uma recusa aparece em
  Config > diagnóstico de sincronização.

Exigem internet: contagem de estoque, pesquisa de preço, documentos, justificativas e QR de acesso.
