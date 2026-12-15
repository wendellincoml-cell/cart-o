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
- Cadastro público de novas famílias e criação de conta pelo login
- Convites por link ou código vinculados à família do administrador
- Vinculação posterior de uma conta criada sem convite pelo código do administrador, com aplicação do perfil escolhido e transferência dos dados da família individual
- Categorias e limites orçamentários por família, categoria ou membro
- Importação assistida de CSV e leitura básica de PDF
- A importação preserva o valor da parcela como aparece na fatura e segue a numeração identificada (por exemplo, 3/10); nas faturas seguintes, reconhece a sequência já registrada para não duplicar a compra nem recalcular o valor
- PDFs/CSVs são lidos no navegador: o arquivo e o texto bruto extraído não são enviados nem salvos; somente os lançamentos confirmados são persistidos
- Valores negativos não são importados como compras
- Compras importadas ficam sem responsável até que os membros as selecionem; a importação permite escolher o cartão da fatura
- A seleção de compras pode ser filtrada por membro ou por lançamentos sem responsável
- Compras podem ser divididas igualmente entre os usuários autorizados no cartão; o lançamento permanece único e centavos restantes são distribuídos de forma determinística
- Criações e importações usam chaves de idempotência para que reenvios da mesma operação não dupliquem registros
- Responsividade para celular e desktop
- Instalação como PWA em dispositivos compatíveis

## Executar localmente

```bash
npm install
npm start
```

A aplicação estará disponível em `http://localhost:3000`.

Em ambiente de desenvolvimento, os dados demonstrativos podem ser ativados com:

```bash
SEED_DEMO_DATA=true npm start
```

Usuários demonstrativos: `voce@familia.com`, `ana@familia.com` e `carlos@familia.com`.
Senha inicial local: `demo123`.

Em produção, copie `.env.example` para `.env`, configure o domínio, HTTPS, SMTP e o administrador inicial. Não mantenha `SEED_DEMO_DATA=true`.

## PostgreSQL e implantação

Com `DATABASE_URL` configurada, a aplicação usa PostgreSQL automaticamente. Sem essa variável, usa SQLite local.

Para migrar os dados locais existentes:

```bash
DATABASE_URL="postgresql://usuario:senha@host:5432/banco" npm run migrate:postgres
```

- Railway: crie um PostgreSQL no projeto e vincule `DATABASE_URL` ao serviço web.
- Render: use o arquivo `render.yaml` ou crie o PostgreSQL e adicione a conexão ao web service.
- Configure `NODE_ENV=production`, `APP_URL`, `SMTP_*`, `BOOTSTRAP_ADMIN_*` e `SEED_DEMO_DATA=false`.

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
7. Depois configure o domínio personalizado no Render e atualize `APP_URL` para o domínio HTTPS final.

## Domínio, HTTPS e backups

- Railway e Render fornecem HTTPS para o domínio gerado. Configure o domínio personalizado no painel e aponte o DNS com os registros fornecidos pela plataforma.
- Defina `APP_URL=https://seu-dominio.com` antes da primeira implantação.
- Não use HTTP ou um domínio temporário no valor de `APP_URL` em produção.
- Ative backups automáticos do PostgreSQL no painel do Railway ou Render.
- Adicionalmente, execute backups locais verificados:

```bash
npm run backup:postgres
npm run restore:postgres -- backups/arquivo.json
```

Arquivos de backup são ignorados pelo Git. Guarde cópias criptografadas fora da plataforma e teste restauração periodicamente.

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
- Administradores definem quais cartões cada membro pode acessar; membros começam sem acesso e visualizam as faturas autorizadas.
- O administrador pode liberar um ou vários cartões na criação ou edição do membro; novos convites também começam sem acesso até essa configuração.
- Membros podem alterar suas próprias compras e selecionar compras importadas sem responsável nos cartões liberados; administradores visualizam e alteram todas.
- Quem criou uma família individual por engano pode abrir **Perfil** e vincular a conta com um código de convite ainda válido. Os dados e compras existentes são transferidos para a família do convite; o administrador poderá visualizá-los. A vinculação só é permitida quando a conta ainda é a única usuária da família original.
- Ao registrar uma compra, o membro é vinculado automaticamente à própria conta, mesmo que envie outro responsável na requisição.
- Administradores podem revisar e reatribuir qualquer compra; as parcelas futuras acompanham o responsável selecionado.

Os dados agora são persistidos no servidor. Antes de publicar em produção, configure HTTPS, backups do banco, variáveis de ambiente seguras e um provedor de e-mail para recuperação de senha e convites. PDF e Open Finance ainda precisam de integração própria no servidor.