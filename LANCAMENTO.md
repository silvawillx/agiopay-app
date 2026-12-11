# AGIOPAY — o que falta para abrir ao público

Passo a passo curto, na ordem. Tudo aqui é configuração (nada precisa de código novo).
Marque cada item quando terminar.

## 1. Publicar o código (Vercel)
- [ ] Fazer o **merge da PR #1** (isso publica a versão nova no endereço de produção).
- [ ] Na Vercel, em **Settings → Environment Variables**, conferir que cada variável abaixo existe **marcada para Production** (não só Preview). Depois de mexer, fazer um **Redeploy** de produção.

| Variável | O que é | Segredo? |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | já vêm no `.env.production` | não |
| `VITE_EMAIL_CONTATO` | seu email de suporte (aparece nos Termos e no app) | não |
| `SUPABASE_SERVICE_ROLE_KEY` | chave de serviço do Supabase (sem `VITE_`) | **sim** |
| `ASAAS_API_KEY` | chave da API do Asaas **de produção** | **sim** |
| `ASAAS_AMBIENTE` | `production` | não |
| `ASAAS_WEBHOOK_TOKEN` | frase longa inventada por você | **sim** |
| `SITE_URL` | endereço oficial do site, com `https://` | não |
| `CRON_SECRET` | frase longa inventada por você; só a rotina diária dos avisos de cobrança (`/api/enviar-avisos`, 8h) a usa. Sem ela, os avisos não saem | **sim** |
| `ASAAS_VALOR_BASICO/_PROFISSIONAL/_ILIMITADO` | (opcional) trocar preços | não |

Apague as que não são mais usadas: `ADMIN_EMAILS` e `ASAAS_VALOR_MENSAL`.

## 2. Supabase (painel do projeto `agiopay`)
- [ ] **Authentication → SMTP Settings**: configurar um envio de email próprio (por exemplo Resend ou Brevo, que têm plano grátis). O envio padrão do Supabase tem limite baixo e pode mandar só para a equipe do projeto, então cadastro e "esqueci a senha" podem falhar com público.
- [ ] **Authentication → Sign In / Providers → Email**: manter o cadastro ligado e ligar **Confirm email**.
- [ ] **Authentication → URL Configuration**: **Site URL** = endereço final do site; em **Redirect URLs** colocar o mesmo endereço.
- [ ] **Authentication → Password security**: ligar **Leaked password protection** (pode exigir o plano Pro).
- [ ] **Backup**: o plano Free não faz backup que você possa restaurar. Com dados financeiros de terceiros, o plano **Pro** (backup diário) é o mínimo antes de ter usuários reais.

## 3. Asaas (produção)
- [ ] Conta **aprovada** pelo Asaas.
- [ ] Gerar a **chave de API de produção** e colocar em `ASAAS_API_KEY` (e `ASAAS_AMBIENTE=production`).
- [ ] **Integrações → Webhooks**: criar um aviso para `https://SEU-SITE/api/webhook-asaas`, com o mesmo token de `ASAAS_WEBHOOK_TOKEN`, marcando os eventos de cobrança (confirmada, recebida, vencida, estornada) e de assinatura (removida/inativada).
- [ ] Cadastrar o **endereço do site** nas informações da conta (o Asaas costuma exigir isso para levar a pessoa de volta ao site depois de pagar; se ele recusar, o pagamento continua funcionando, só sem a volta automática).
- [ ] Personalizar a página de pagamento (logo e cor) no painel do Asaas, se quiser.

## 4. Teste final em produção (2 contas)
- [ ] Criar uma conta nova pela aba **Criar conta grátis**, confirmar o email e entrar.
- [ ] Com uma **segunda conta**, conferir que ela **não vê** os clientes da primeira.
- [ ] Assinar o plano Básico (um pagamento real pequeno), conferir que o plano ativa sozinho.
- [ ] Pedir o **reembolso dos 7 dias** e conferir no painel do Asaas que o estorno apareceu.
- [ ] Restaurar um backup grande e ver a sugestão de plano.
- [ ] Excluir a conta de teste.

## Reembolsos: o Asaas devolve do SEU saldo
O estorno de um pagamento sai do saldo da sua conta no Asaas. Se o saldo disponível for menor que o valor
a devolver, o Asaas recusa ("não há saldo suficiente"). Foi o que aconteceu no teste real. Nesse caso o app
cancela a assinatura (sem nova cobrança), a pessoa fica com o plano até o fim do período e o pedido fica
marcado no banco. Para evitar isso:
- mantenha no Asaas um **saldo de reserva** que cubra alguns reembolsos (veja no painel se há a opção de adicionar saldo);
- ou estorne depois, **pelo painel do Asaas** (Cobranças → abrir a cobrança → Estornar). O AGIOPAY recebe o aviso,
  tira o plano da pessoa, marca o reembolso como usado e limpa o pedido pendente sozinho.

## Acompanhar depois de abrir
- **Reembolsos que não deram certo** ficam marcados no banco. Consulta no SQL Editor do Supabase:
  `select user_id, plano, reembolso_pendente_em from assinaturas where reembolso_pendente_em is not null;`
  Devolva pelo painel do Asaas e avise a pessoa por email.
