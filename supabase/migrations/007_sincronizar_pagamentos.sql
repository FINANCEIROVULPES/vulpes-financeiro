-- De hora em hora: pagamentos recebidos no Asaas viram baixa no Vulpes Financeiro
-- (mensalidade + jobs marcados com cobradoCom). Resultado da última execução em
-- public.integracao_config, chave 'asaas_ultima_sincronizacao'.
-- As duas chamadas usam limite de 60 s (o padrão da extensão http é 5 s).
create or replace function privado.chamar_asaas(corpo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '60000');
  perform extensions.http((
    'POST',
    'https://xrhrzpikyxvgjzpiryku.supabase.co/functions/v1/asaas',
    array[extensions.http_header('x-vulpes-token',
      (select valor from public.integracao_config where chave = 'asaas_token_interno'))],
    'application/json',
    corpo
  )::extensions.http_request);
end;
$$;
revoke all on function privado.chamar_asaas(text) from public, anon, authenticated;

create or replace function privado.ajustar_vencimentos_asaas()
returns void language sql security definer set search_path = ''
as $$ select privado.chamar_asaas('{"acao":"ajustar_vencimentos","dias":60}') $$;

create or replace function privado.sincronizar_pagamentos_asaas()
returns void language sql security definer set search_path = ''
as $$ select privado.chamar_asaas('{"acao":"sincronizar_pagamentos","dias":7}') $$;

revoke all on function privado.ajustar_vencimentos_asaas() from public, anon, authenticated;
revoke all on function privado.sincronizar_pagamentos_asaas() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'sincronizar-pagamentos-asaas';
select cron.schedule('sincronizar-pagamentos-asaas', '23 * * * *', 'select privado.sincronizar_pagamentos_asaas()');
