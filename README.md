# Família Cartões

Aplicação web para controle compartilhado de cartões de crédito e compras familiares.

## Recursos atuais

- Login por sessão HTTP-only com senha criptografada
- Recuperação de senha com token temporário
- Usuários, cartões, categorias, compras e orçamentos persistidos em SQLite
- Parcelamento mensal
- Total previsto por todos os cartões ou por cartão individual no painel de visão geral
- Registro administrativo do pagamento por cartão e mês, com valor e data; as compras permanecem no histórico e as parcelas futuras continuam nas próximas faturas
- Os gráficos de pessoa e cartão abrem as compras correspondentes; o relatório mensal pode ser baixado em CSV
- Administração de membros
- CRUD de compras, cartões, usuários, categorias e orçamentos
- Cadastro somente com convite: não há criação pública de conta nem de família
- Convites por link ou código vinculados à família do administrador; cada membro define a própria senha (não existe senha padrão nem criação direta pelo administrador)
- Vinculação posterior de uma conta criada sem convite pelo código do administrador, com aplicação do perfil escolhido e transferência dos dados da família individual
- Categorias e limites orçamentários por família, categoria ou membro
- Importação assistida de CSV e leitura básica de PDF
- A importação preserva o valor da parcela como aparece na fatura e segue a numeração identificada (por exemplo, 3/10); nas faturas seguintes, reconhece a sequência já registrada para não duplicar a compra nem recalcular o valor
- PDFs/CSVs são lidos no navegador: o arquivo e o texto bruto extraído não são enviados nem salvos; somente os lançamentos confirmados são persistidos
- Valores negativos não são importados como compras
- Compras importadas ficam sem responsável até que os membros as selecionem; a importação permite escolher o cartão da fatura
- A seleção de compras pode ser filtrada por membro ou por lançamentos sem responsável
- Compras podem ser divididas igualmente entre os usuários autorizados no cartão (“Dividir para todos”) ou entre participantes escolhidos um a um (“Dividido por…”, pelo menos duas pessoas, inclusive quem não tem acesso àquele cartão); o lançamento permanece único e centavos restantes são distribuídos de forma determinística
- Privacidade entre membros: cada membro só vê as próprias compras, a própria parte nas divididas e as compras sem responsável dos cartões liberados (para reivindicar as suas); valores e totais dos outros membros não são enviados ao navegador dele (para montar a lista do “Dividido por”, ele recebe só id e nome dos membros da família)
- Botão “Como usar” na Visão geral com passo a passo em linguagem simples (versão do membro e do administrador) e chamada quando há compras aguardando identificação
- Criações e importações usam chaves de idempotência para que reenvios da mesma operação não dupliquem registros
- Responsividade para celular e desktop
- Instalação como PWA em dispositivos compatíveis

## Executar localmente

```bash
npm install
npm start
```

A aplicação estará disponível em `http://localhost:3000`.

Em ambiente de desenvolvimento, os dados demonstrativos podem ser ativados definindo a senha deles na hora:

```bash
SEED_DEMO_DATA=true SEED_DEMO_PASSWORD="escolha-uma-senha-local" npm start
```

Usuários demonstrativos: `voce@familia.com`, `ana@familia.com` e `carlos@familia.com`, todos com a senha definida em `SEED_DEMO_PASSWORD`. Não existe senha demonstrativa fixa no código, e a validação de produção recusa subir com `SEED_DEMO_DATA=true`.

Em produção, copie `.env.example` para `.env`, configure o domínio, HTTPS, o provedor de e-mail e o administrador inicial.

## PostgreSQL e implantação

Com `DATABASE_URL` configurada, a aplicação usa PostgreSQL automaticamente. Sem essa variável, usa SQLite local.

Para migrar os dados locais existentes:

```bash
DATABASE_URL="postgresql://usuario:senha@host:5432/banco" npm run migrate:postgres
```

- Railway: crie um PostgreSQL no projeto e vincule `DATABASE_URL` ao serviço web.
- Render: use o arquivo `render.yaml` ou crie o PostgreSQL e adicione a conexão ao web service.
- Configure `NODE_ENV=production`, `APP_URL`, `RESEND_API_KEY`/`RESEND_FROM` (ou `SMTP_*`), `BOOTSTRAP_ADMIN_*` e `SEED_DEMO_DATA=false`. Depois do primeiro acesso, **remova as variáveis `BOOTSTRAP_ADMIN_*`** do ambiente.

### Implantação pelo Render

1. Confirme que o repositório está atualizado no GitHub.
2. No Render, abra **Blueprints** e selecione **New Blueprint**.
3. Conecte `wendellincoml-cell/cart-o` e escolha o arquivo `render.yaml`.
4. Informe os valores secretos solicitados:
   - `APP_URL`: use temporariamente a URL HTTPS fornecida pelo Render.
   - `BOOTSTRAP_ADMIN_EMAIL`.
   - `BOOTSTRAP_ADMIN_PASSWORD`: senha longa e exclusiva.
   - `BOOTSTRAP_FAMILY_NAME`.
5. Implante o web service e aguarde o health check em `/api/health`.
6. Entre com o e-mail e senha configurados.
7. **Remova as variáveis `BOOTSTRAP_ADMIN_*`** do serviço no Render — elas só servem para criar o primeiro administrador.
8. Depois configure o domínio personalizado no Render e atualize `APP_URL` para o domínio HTTPS final.

## Domínio, HTTPS e backups

- Railway e Render fornecem HTTPS para o domínio gerado. Configure o domínio personalizado no painel e aponte o DNS com os registros fornecidos pela plataforma.
- Defina `APP_URL=https://seu-dominio.com` antes da primeira implantação.
- Não use HTTP ou um domínio temporário no valor de `APP_URL` em produção.
- Ative backups automáticos do PostgreSQL no painel do Railway ou Render. **Atenção:** o PostgreSQL free do Render expira 30 dias após a criação (com 14 dias de carência) e não tem backup automático — confira a data no painel e faça upgrade ou migre antes do vencimento.
- Adicionalmente, execute backups locais verificados (incluem todas as tabelas de dados; sessões e tokens de recuperação ficam fora de propósito):

```bash
npm run backup:postgres
npm run restore:postgres -- backups/arquivo.json
```

Arquivos de backup são ignorados pelo Git e contêm hashes de senha: guarde cópias criptografadas fora da plataforma e teste a restauração periodicamente. Backups antigos incompletos só restauram com `--allow-incomplete-backup`. Após restaurar, todos precisam entrar de novo.

Para desenvolvimento com reinicialização automática:

```bash
npm run dev
```

## Testes

```bash
npm test
npx playwright install chromium
npm run test:e2e
```

## Usar no celular

Abra o endereço HTTPS da aplicação no navegador do celular. Em navegadores compatíveis, use **Instalar aplicativo** ou **Adicionar à tela inicial**. No iPhone/iPad, use Compartilhar → **Adicionar à Tela de Início** no Safari.

O PWA permite abrir a interface básica sem conexão, mas despesas e demais dados exigem internet e nunca são armazenados no cache offline.

## Segurança e próximos passos

### Permissões

- Administradores podem visualizar e alterar registros de todos os membros.
- Administradores podem gerenciar membros, cartões, categorias e orçamentos.
- Administradores definem quais cartões cada membro pode acessar; membros começam sem acesso e, veem somente as próprias compras, a própria parte nas compras divididas (mesmo em cartão não liberado para eles, só com o nome do cartão) e, nos cartões liberados, as compras sem responsável para reivindicar. O servidor não envia ao membro compras, partes, totais, limite do cartão nem pagamentos de fatura de outras pessoas — apenas id e nome dos membros, para ele escolher os participantes do “Dividido por”; o resumo mensal, os gráficos e o CSV do membro mostram só os valores dele (“Você deve neste mês”).
- O administrador pode liberar um ou vários cartões na edição do membro; quem entra por convite começa sem acesso até essa configuração.
- Membros podem alterar suas próprias compras e selecionar compras importadas sem responsável nos cartões liberados (em lote ou uma a uma); compra dividida não pode ser reivindicada em lote nem ter os dados ou os participantes editados pelo membro — ele só mantém a divisão ou fica com ela sozinho. Ao lançar ou reivindicar uma compra, o membro pode usar “Dividido por…” e escolher os participantes. Administradores visualizam e alteram todas.
- Quem criou uma família individual por engano pode abrir **Perfil** e vincular a conta com um código de convite ainda válido. Os dados e compras existentes são transferidos para a família do convite; o administrador poderá visualizá-los. A vinculação só é permitida quando a conta ainda é a única usuária da família original.
- Ao registrar uma compra, o membro é vinculado automaticamente à própria conta, mesmo que envie outro responsável na requisição.
- Administradores podem revisar e reatribuir qualquer compra; as parcelas futuras acompanham o responsável selecionado.

### Autenticação

- Senhas com bcrypt; sessões, tokens de recuperação e códigos de convite são guardados no banco somente como hash SHA-256.
- Login, cadastro com convite, recuperação e resgate de convite têm limite de tentativas por IP/conta.
- Redefinir a senha encerra todas as sessões e invalida todos os links de recuperação do usuário.
- A recuperação de senha usa a API HTTPS do Resend (`RESEND_API_KEY` + `RESEND_FROM`) ou SMTP como alternativa; sem provedor configurado, nenhum e-mail é enviado.
- Somente os arquivos do frontend são públicos; código do servidor, scripts, testes e backups retornam 404.
- A leitura de PDF usa o PDF.js empacotado localmente (sem CDN), sempre no navegador.