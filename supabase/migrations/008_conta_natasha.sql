-- Segunda conta do Asaas (Natasha): a baixa automática (de hora em hora) e a correção de
-- vencimentos (diária) passam a rodar nas duas contas. Resultados em public.integracao_config:
-- 'asaas_ultima_sincronizacao' / 'asaas_ultima_sincronizacao_natasha' e
-- 'asaas_ultimo_ajuste' / 'asaas_ultimo_ajuste_natasha'.
create or replace function privado.ajustar_vencimentos_asaas()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform privado.chamar_asaas('{"acao":"ajustar_vencimentos","dias":60}');
  perform privado.chamar_asaas('{"acao":"ajustar_vencimentos","dias":60,"conta":"natasha"}');
end;
$$;

create or replace function privado.sincronizar_pagamentos_asaas()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform privado.chamar_asaas('{"acao":"sincronizar_pagamentos","dias":7}');
  perform privado.chamar_asaas('{"acao":"sincronizar_pagamentos","dias":7,"conta":"natasha"}');
end;
$$;

revoke all on function privado.ajustar_vencimentos_asaas() from public, anon, authenticated;
revoke all on function privado.sincronizar_pagamentos_asaas() from public, anon, authenticated;
