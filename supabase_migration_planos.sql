-- AGIOPAY — planos por quantidade de clientes (sem teste grátis).
-- JÁ APLICADO no projeto em produção. Rode só num projeto novo (depois do supabase_schema.sql
-- e dos outros arquivos supabase_migration_*.sql). Pode ser rodado de novo sem estragar nada.
--
-- Planos:   gratis     até 10 clientes   R$ 0
--           basico     até 50 clientes   R$ 29,90/mês
--           profissional até 100         R$ 44,90/mês
--           ilimitado  sem limite        R$ 79,90/mês
-- Os PREÇOS ficam em server/planos.js (o Asaas cobra o valor que o servidor manda).
-- Os LIMITES ficam aqui, na função limite_do_plano(): se mudar um, mude o outro.
--
-- Regras aplicadas pelo BANCO (não dá para burlar pelo navegador):
--  * criar cliente novo acima do limite do plano é recusado (erro LIMITE_CLIENTES);
--  * quem tem mais clientes do que o plano permite (ex.: pagamento atrasou) só consulta,
--    baixa os dados e apaga: criar/alterar fica bloqueado até assinar ou apagar clientes;
--  * conta "liberada" (lista abaixo) é ilimitada e nunca é cobrada.
-- O servidor (chave de serviço) ignora o RLS, então o webhook do Asaas continua funcionando.

-- e-mails que nunca pagam (contas de teste/administração)
create table if not exists public.contas_liberadas (
  email text primary key check (email = lower(email))
);
alter table public.contas_liberadas enable row level security; -- sem policies: só o servidor lê
insert into public.contas_liberadas (email) values ('teste1@email.com'), ('elder@email.com')
on conflict do nothing;

-- uma linha por usuário: situação da assinatura
create table if not exists public.assinaturas (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'gratis',
  teste_ate timestamptz, -- sobra da época do teste grátis; não é mais usada
  asaas_customer_id text,
  asaas_subscription_id text,
  plano text,
  valido_ate timestamptz, -- quem cancelou continua com o plano até aqui (fim do período já pago)
  reembolsado_em timestamptz, -- a conta já usou o reembolso de 7 dias (vale uma vez por conta)
  reembolso_pendente_em timestamptz, -- pediu reembolso e o Asaas não devolveu sozinho: precisa de atenção
  atualizado_em timestamptz not null default now()
);
alter table public.assinaturas add column if not exists plano text;
alter table public.assinaturas add column if not exists valido_ate timestamptz;
alter table public.assinaturas add column if not exists reembolsado_em timestamptz;
alter table public.assinaturas add column if not exists reembolso_pendente_em timestamptz;
alter table public.assinaturas alter column status set default 'gratis';
alter table public.assinaturas drop constraint if exists assinaturas_status_check;
alter table public.assinaturas drop constraint if exists assinaturas_plano_check;
-- quem estava "em teste" na versão antiga vira Grátis
update public.assinaturas set status = 'gratis' where status = 'teste';
alter table public.assinaturas add constraint assinaturas_status_check
  check (status in ('gratis','ativa','atrasada','cancelada','liberada'));
alter table public.assinaturas add constraint assinaturas_plano_check
  check (plano is null or plano in ('basico','profissional','ilimitado'));

alter table public.assinaturas enable row level security;
drop policy if exists "assinaturas select" on public.assinaturas;
create policy "assinaturas select" on public.assinaturas
  for select to authenticated using ((select auth.uid()) = user_id);
-- sem insert/update/delete para o usuário: só o servidor (chave de serviço) e o gatilho abaixo mexem

-- funções da versão com teste grátis, que não existem mais
drop function if exists public.tem_acesso();
drop function if exists public.dias_de_teste();

-- limite de clientes de cada plano
create or replace function public.limite_do_plano(p text) returns int
language sql immutable set search_path = public as $$
  select case p when 'basico' then 50 when 'profissional' then 100 when 'ilimitado' then 2147483647 else 10 end
$$;

-- plano que vale hoje: liberada = ilimitado; ativa = plano pago; cancelada dentro do período
-- já pago = o plano que ela tinha; qualquer outra situação = grátis
create or replace function public.plano_efetivo(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select case when a.status = 'liberada' then 'ilimitado'
                               when a.status = 'ativa' and a.plano is not null then a.plano
                               when a.status = 'cancelada' and a.plano is not null and a.valido_ate > now() then a.plano
                               else 'gratis' end
                   from public.assinaturas a where a.user_id = uid), 'gratis')
$$;
revoke execute on function public.plano_efetivo(uuid) from public, anon, authenticated;

-- true se a conta pode criar/alterar dados (não tem mais clientes do que o plano permite)
create or replace function public.pode_escrever() returns boolean
language sql stable security definer set search_path = public as $$
  select (select count(*) from public.clientes c where c.user_id = (select auth.uid()))
         <= public.limite_do_plano(public.plano_efetivo((select auth.uid())))
$$;
revoke execute on function public.pode_escrever() from public, anon;
grant execute on function public.pode_escrever() to authenticated;

-- recusa cliente novo acima do limite (lote de vários clientes também: cada linha conta)
create or replace function public.checar_limite_clientes() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; usados int;
begin
  if exists (select 1 from public.clientes c where c.id = new.id) then return new; end if; -- restaurar backup não é "novo"
  lim := public.limite_do_plano(public.plano_efetivo(new.user_id));
  select count(*) into usados from public.clientes c where c.user_id = new.user_id;
  if usados >= lim then
    raise exception 'LIMITE_CLIENTES: o seu plano permite % clientes', lim using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists limite_clientes_trg on public.clientes;
create trigger limite_clientes_trg before insert on public.clientes
  for each row execute function public.checar_limite_clientes();

-- toda conta nova ganha a linha de assinatura: liberada ou grátis
create or replace function public.criar_assinatura_ao_cadastrar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.assinaturas (user_id, status)
  values (new.id, case when exists (select 1 from public.contas_liberadas c where c.email = lower(new.email)) then 'liberada' else 'gratis' end)
  on conflict (user_id) do nothing;
  return new;
end $$;
revoke execute on function public.criar_assinatura_ao_cadastrar() from public, anon, authenticated;

drop trigger if exists criar_assinatura_trg on auth.users;
create trigger criar_assinatura_trg after insert on auth.users
  for each row execute function public.criar_assinatura_ao_cadastrar();

-- contas que já existem e estão na lista de liberadas
insert into public.assinaturas (user_id, status)
select u.id, 'liberada' from auth.users u
where lower(u.email) in (select email from public.contas_liberadas)
on conflict (user_id) do update set status = 'liberada', atualizado_em = now();

-- criar/alterar dados acima do limite é recusado (apagar e consultar continuam liberados).
-- clientes: o INSERT é controlado pelo gatilho acima, o UPDATE por pode_escrever().
alter policy "clientes update" on public.clientes
  using ((select auth.uid()) = user_id and (select public.pode_escrever()));

-- Cada ligação entre tabelas só pode apontar para itens da PRÓPRIA conta (empréstimo -> cliente,
-- parcela -> empréstimo, pagamento -> empréstimo e parcela). Sem isso, uma conta conseguiria ligar
-- dados seus a itens de outra conta se soubesse o código dela.
alter policy "emprestimos insert" on public.emprestimos
  with check (
    (select auth.uid()) = user_id
    and (select public.pode_escrever())
    and exists (select 1 from public.clientes c where c.id = emprestimos.cliente_id and c.user_id = (select auth.uid()))
  );
alter policy "emprestimos update" on public.emprestimos
  using ((select auth.uid()) = user_id and (select public.pode_escrever()))
  with check (
    (select auth.uid()) = user_id
    and (select public.pode_escrever())
    and exists (select 1 from public.clientes c where c.id = emprestimos.cliente_id and c.user_id = (select auth.uid()))
  );

alter policy "parcelas insert" on public.parcelas
  with check (
    (select auth.uid()) = user_id
    and (select public.pode_escrever())
    and exists (select 1 from public.emprestimos e where e.id = parcelas.emprestimo_id and e.user_id = (select auth.uid()))
  );
alter policy "parcelas update" on public.parcelas
  using ((select auth.uid()) = user_id and (select public.pode_escrever()))
  with check (
    (select auth.uid()) = user_id
    and (select public.pode_escrever())
    and exists (select 1 from public.emprestimos e where e.id = parcelas.emprestimo_id and e.user_id = (select auth.uid()))
  );

alter policy "pagamentos insert" on public.pagamentos
  with check (
    (select auth.uid()) = user_id
    and (select public.pode_escrever())
    and exists (select 1 from public.emprestimos e where e.id = pagamentos.emprestimo_id and e.user_id = (select auth.uid()))
    and (pagamentos.parcela_id is null or exists (select 1 from public.parcelas p where p.id = pagamentos.parcela_id and p.user_id = (select auth.uid())))
  );
alter policy "pagamentos update" on public.pagamentos
  using ((select auth.uid()) = user_id and (select public.pode_escrever()))
  with check (
    (select auth.uid()) = user_id
    and (select public.pode_escrever())
    and exists (select 1 from public.emprestimos e where e.id = pagamentos.emprestimo_id and e.user_id = (select auth.uid()))
    and (pagamentos.parcela_id is null or exists (select 1 from public.parcelas p where p.id = pagamentos.parcela_id and p.user_id = (select auth.uid())))
  );
