-- AGIOPAY — juro semanal.
-- JÁ APLICADO no projeto em produção. Rode só num banco antigo que ainda não tem a coluna.
-- Pode ser rodado de novo sem estragar nada.
--
-- O juro semanal funciona como o juro diário (juros_diario = true), mas o juro soma a cada SEMANA
-- (7 dias depois do empréstimo, 14, 21...) em vez de a cada dia de cobrança.
--   taxa_dia     = % por semana (no diário é % por dia)
--   prazo_dias   = quantidade de semanas (no diário é a quantidade de dias)
--   taxa_juros   = juro total em % (taxa × semanas), calculado pelo app
alter table emprestimos add column if not exists juros_semanal boolean not null default false;
