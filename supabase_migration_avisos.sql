-- AGIOPAY — avisos no celular/PC (notificação push): cobranças de hoje e atrasadas.
-- Rode uma vez no SQL Editor do Supabase. Pode ser rodado de novo sem estragar nada.
--
-- push_subscriptions : um registro por aparelho que ativou os avisos (cada pessoa só enxerga os seus).
--                      O cadastro de um aparelho passa pela função registrar_aviso (abaixo), nunca por insert direto.
-- config_servidor    : configuração só do servidor (as chaves do envio de avisos). Ninguém do app enxerga: sem política = sem acesso.

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and length(endpoint) between 20 and 2000),
  p256dh text not null check (length(p256dh) between 20 and 200),
  auth text not null check (length(auth) between 8 and 100),
  user_agent text check (user_agent is null or length(user_agent) <= 300),
  criado_em timestamptz not null default now(),
  ultimo_aviso date  -- dia (em Brasília) do último aviso enviado: evita mandar duas vezes no mesmo dia
);
create index if not exists push_subscriptions_user_idx on push_subscriptions (user_id);

alter table push_subscriptions enable row level security;
drop policy if exists "avisos select" on push_subscriptions;
drop policy if exists "avisos delete" on push_subscriptions;
create policy "avisos select" on push_subscriptions for select using ((select auth.uid()) = user_id);
create policy "avisos delete" on push_subscriptions for delete using ((select auth.uid()) = user_id);
-- sem política de insert/update: quem cadastra é a função registrar_aviso
revoke all on push_subscriptions from anon;
revoke insert, update on push_subscriptions from authenticated;

-- cadastra (ou troca de dono) o aparelho que ativou os avisos; no máximo 10 aparelhos por pessoa
create or replace function registrar_aviso(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'não autenticado' using errcode = '28000';
  end if;
  -- o mesmo aparelho pode ter sido usado por outra conta antes: o endereço dele passa a valer só para esta
  delete from push_subscriptions where endpoint = p_endpoint;
  -- limite: os mais antigos saem
  delete from push_subscriptions
   where id in (select id from push_subscriptions where user_id = uid order by criado_em desc offset 9);
  insert into push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (uid, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300));
end;
$$;
revoke all on function registrar_aviso(text, text, text, text) from public, anon;
grant execute on function registrar_aviso(text, text, text, text) to authenticated;

create table if not exists config_servidor (
  chave text primary key,
  valor jsonb not null,
  atualizado_em timestamptz not null default now()
);
alter table config_servidor enable row level security;
revoke all on config_servidor from anon, authenticated;
comment on table config_servidor is 'Só o servidor (chave de serviço) lê e grava aqui. RLS ligado e sem política de propósito.';
