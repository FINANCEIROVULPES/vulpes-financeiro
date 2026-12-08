// Função "asaas": ponte entre o Vulpes Financeiro e a API do Asaas.
// - A chave do Asaas fica só no secret ASAAS_API_KEY (nunca no código, no site ou no GitHub).
// - Toda chamada precisa do header x-vulpes-token igual ao valor guardado em public.integracao_config,
//   tabela que ninguém lê pela API (RLS sem regras); só esta função, com a service role.
// - Duas contas do Asaas: "karol" (ASAAS_API_KEY, padrão) e "natasha" (ASAAS_API_KEY_NATASHA), escolhida por dados.conta.
// - Lê clientes e assinaturas; atualiza contato e notificações de clientes; cria assinaturas mensais.
// - Ajusta datas de cobranças pendentes para dia útil (verificação diária).
// - Dá baixa no sistema dos pagamentos recebidos no Asaas (de hora em hora).
// - Nunca saca nem transfere. Só remove cobranças PENDENTES (recriar_cobranca, remover_cobranca); nunca uma paga.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ASAAS = "https://api.asaas.com/v3";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function tokenInterno(): Promise<string | null> {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data } = await sb.from("integracao_config").select("valor").eq("chave", "asaas_token_interno").maybeSingle();
  return data?.valor ?? null;
}

function iguais(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const CONTAS: Record<string, string> = { karol: "ASAAS_API_KEY", natasha: "ASAAS_API_KEY_NATASHA" };

/** Acesso ao Asaas de UMA conta (karol = conta principal; natasha = conta da sócia). */
function api(conta: string) {
  const nomeSecret = CONTAS[conta];
  if (!nomeSecret) throw new Error("conta desconhecida: " + conta);
  const chave = () => {
    const k = Deno.env.get(nomeSecret);
    if (!k) throw new Error(nomeSecret + " não configurada");
    return k;
  };
  const hdr = () => ({ access_token: chave(), "User-Agent": "VulpesFinanceiro", "Content-Type": "application/json" });
  async function get(path: string) {
    const r = await fetch(ASAAS + path, { headers: hdr() });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Asaas " + r.status + ": " + JSON.stringify(body?.errors ?? body));
    return body;
  }
  async function post(path: string, payload: unknown) {
    const r = await fetch(ASAAS + path, { method: "POST", headers: hdr(), body: JSON.stringify(payload) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Asaas " + r.status + ": " + JSON.stringify(body?.errors ?? body));
    return body;
  }
  async function del(path: string) {
    const r = await fetch(ASAAS + path, { method: "DELETE", headers: hdr() });
    return r.ok;
  }
  async function listar(path: string) {
    const itens: any[] = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const sep = path.includes("?") ? "&" : "?";
      const page = await get(`${path}${sep}limit=100&offset=${offset}`);
      itens.push(...(page.data ?? []));
      if (!page.hasMore) break;
    }
    return itens;
  }
  return { conta, get, post, del, listar };
}

// ---- Calendário (mesma regra do sistema, src/js/calendar-br.js) ----
// Datas tratadas como AAAA-MM-DD em UTC, sem fuso.
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
const parse = (s: string) => new Date(s + "T00:00:00Z");
const somaDias = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const diasEntre = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86400000);
const diasNoMes = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function pascoa(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return y + "-" + pad(mes) + "-" + pad(dia);
}
function feriados(y: number, bancarios: boolean) {
  const f = new Set(["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "12-25"].map((md) => y + "-" + md));
  if (y >= 2024) f.add(y + "-11-20");
  const p = pascoa(y);
  f.add(somaDias(p, -2));
  if (bancarios) { f.add(somaDias(p, -48)); f.add(somaDias(p, -47)); f.add(somaDias(p, 60)); }
  return f;
}
function diaUtil(s: string, bancarios: boolean) {
  const dow = parse(s).getUTCDay();
  return dow !== 0 && dow !== 6 && !feriados(Number(s.slice(0, 4)), bancarios).has(s);
}
function proximoDiaUtil(s: string, bancarios: boolean) {
  for (let i = 0; i < 15 && !diaUtil(s, bancarios); i++) s = somaDias(s, 1);
  return s;
}
function enesimoDiaUtil(y: number, m: number, n: number, bancarios: boolean) {
  let c = 0;
  for (let d = 1; d <= diasNoMes(y, m); d++) {
    const s = y + "-" + pad(m) + "-" + pad(d);
    if (diaUtil(s, bancarios) && ++c === n) return s;
  }
  return y + "-" + pad(m) + "-" + pad(diasNoMes(y, m));
}
/** Vencimento certo de um cliente num mês (y, m 1-12). */
function vencimentoDoMes(cli: { dueRule?: string; dueDay?: unknown }, y: number, m: number, bancarios: boolean) {
  if (cli.dueRule === "bd5") return enesimoDiaUtil(y, m, 5, bancarios);
  const dia = Math.min(Math.max(1, Number(cli.dueDay) || 1), diasNoMes(y, m));
  return proximoDiaUtil(y + "-" + pad(m) + "-" + pad(dia), bancarios);
}
function hojeBrasil() {
  return ymd(new Date(Date.now() - 3 * 3600 * 1000));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ erro: "método não permitido" }, 405);
  const recebido = req.headers.get("x-vulpes-token") ?? "";
  const esperado = await tokenInterno();
  if (!esperado || !iguais(recebido, esperado)) return json({ erro: "não autorizado" }, 401);

  let acao = "";
  let dados: any = {};
  try { dados = (await req.json()) ?? {}; acao = dados.acao ?? ""; } catch { /* corpo vazio */ }
  const conta = String(dados.conta ?? "karol");
  if (!CONTAS[conta]) return json({ erro: "conta deve ser karol ou natasha" }, 400);

  try {
    const A = api(conta);
    if (acao === "ver_conta") {
      // Só leitura: tipo de conta (CPF/CNPJ) e nome, para conferir a conta conectada.
      const c = await A.get("/myAccount/commercialInfo/");
      return json({ ok: true, conta, dados: { nome: c.name, tipoPessoa: c.personType, cpfCnpj: c.cpfCnpj, tipoEmpresa: c.companyType ?? null, email: c.email, cidade: c.city?.name ?? c.city ?? null } });
    }
    if (acao === "listar_clientes") {
      const clientes = await A.listar("/customers");
      return json({
        total: clientes.length,
        clientes: clientes.map((c) => ({
          id: c.id, nome: c.name, cpfCnpj: c.cpfCnpj, email: c.email, emailsAdicionais: c.additionalEmails, celular: c.mobilePhone,
          referencia: c.externalReference, notificacoesDesligadas: c.notificationDisabled, excluido: c.deleted,
        })),
      });
    }
    if (acao === "listar_assinaturas") {
      const assinaturas = await A.listar("/subscriptions");
      return json({
        total: assinaturas.length,
        assinaturas: assinaturas.map((s) => ({
          id: s.id, cliente: s.customer, valor: s.value, proximoVencimento: s.nextDueDate,
          ciclo: s.cycle, forma: s.billingType, status: s.status, referencia: s.externalReference,
        })),
      });
    }
    if (acao === "listar_cobrancas") {
      const sub = String(dados.assinatura ?? "");
      if (!/^sub_[A-Za-z0-9_]+$/.test(sub)) return json({ erro: "id de assinatura inválido" }, 400);
      const cobr = await A.listar("/payments?subscription=" + sub);
      return json({
        total: cobr.length,
        cobrancas: cobr.map((p) => ({
          id: p.id, valor: p.value, vencimento: p.dueDate, status: p.status, forma: p.billingType,
          linkFatura: p.invoiceUrl, linkBoleto: p.bankSlipUrl, referencia: p.externalReference,
        })),
      });
    }
    if (acao === "ver_cobranca") {
      const id = String(dados.cobranca ?? "");
      if (!/^pay_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cobrança inválido" }, 400);
      const p = await A.get("/payments/" + id);
      return json({ ok: true, cobranca: { id: p.id, cliente: p.customer, assinatura: p.subscription ?? null, valor: p.value, vencimento: p.dueDate, status: p.status, forma: p.billingType, descricao: p.description, multa: p.fine, juros: p.interest, desconto: p.discount, referencia: p.externalReference, linkFatura: p.invoiceUrl, linkBoleto: p.bankSlipUrl } });
    }
    if (acao === "ver_personalizacao") {
      const c = await A.get("/myAccount/paymentCheckoutConfig/");
      return json({ ok: true, personalizacao: {
        status: c.status, motivoRecusa: c.observations ?? null, temLogo: !!c.logoUrl,
        corFundoLogo: c.logoBackgroundColor, corFundoInfo: c.infoBackgroundColor, corFonte: c.fontColor, ativa: c.enabled,
      } });
    }
    if (acao === "listar_notificacoes") {
      const id = String(dados.cliente ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cliente inválido" }, 400);
      const n = await A.listar("/customers/" + id + "/notifications");
      return json({ total: n.length, notificacoes: n.map((x) => ({
        id: x.id, evento: x.event, dias: x.scheduleOffset, ativa: x.enabled,
        email: x.emailEnabledForCustomer, sms: x.smsEnabledForCustomer, whatsapp: x.whatsappEnabledForCustomer,
        ligacao: x.phoneCallEnabledForCustomer, emailParaVoce: x.emailEnabledForProvider, smsParaVoce: x.smsEnabledForProvider,
      })) });
    }
    if (acao === "configurar_notificacoes") {
      // Só liga/desliga avisos e canais do cliente e ajusta dias; não envia nada.
      const id = String(dados.cliente ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cliente inválido" }, 400);
      const lista = Array.isArray(dados.notificacoes) ? dados.notificacoes : [];
      if (!lista.length) return json({ erro: "lista de notificações vazia" }, 400);
      const permitidos = ["id", "enabled", "emailEnabledForCustomer", "smsEnabledForCustomer", "whatsappEnabledForCustomer", "phoneCallEnabledForCustomer", "scheduleOffset"];
      const limpa = lista.map((x: any) => Object.fromEntries(Object.entries(x).filter(([k]) => permitidos.includes(k))));
      if (limpa.some((x: any) => !/^not_[A-Za-z0-9_]+$/.test(String(x.id ?? "")))) return json({ erro: "id de notificação inválido" }, 400);
      const r = await A.post("/notifications/batch", { customer: id, notifications: limpa });
      return json({ ok: true, atualizadas: (r.notifications ?? []).length });
    }
    if (acao === "valor_assinatura") {
      // Muda o valor mensal da assinatura e das cobranças pendentes dela (as já pagas não mudam).
      const sub = String(dados.assinatura ?? "");
      if (!/^sub_[A-Za-z0-9_]+$/.test(sub)) return json({ erro: "id de assinatura inválido" }, 400);
      const valor = Number(dados.valor);
      if (!(valor > 0 && valor < 100000)) return json({ erro: "valor inválido" }, 400);
      const s = await A.post("/subscriptions/" + sub, { value: valor, updatePendingPayments: true });
      return json({ ok: true, assinatura: { id: s.id, valor: s.value, proximoVencimento: s.nextDueDate, forma: s.billingType } });
    }
    if (acao === "vencimento_assinatura") {
      // Muda a data do próximo vencimento da assinatura (os meses seguintes seguem esse dia).
      const sub = String(dados.assinatura ?? "");
      if (!/^sub_[A-Za-z0-9_]+$/.test(sub)) return json({ erro: "id de assinatura inválido" }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dados.proximoVencimento ?? ""))) return json({ erro: "data inválida (AAAA-MM-DD)" }, 400);
      const s = await A.post("/subscriptions/" + sub, { nextDueDate: dados.proximoVencimento });
      return json({ ok: true, assinatura: { id: s.id, valor: s.value, proximoVencimento: s.nextDueDate } });
    }
    if (acao === "vencimento_cobranca") {
      // Muda a data de uma cobrança ainda pendente; valor e forma ficam iguais.
      const id = String(dados.cobranca ?? "");
      if (!/^pay_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cobrança inválido" }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dados.vencimento ?? ""))) return json({ erro: "data inválida (AAAA-MM-DD)" }, 400);
      const atual = await A.get("/payments/" + id);
      if (atual.status !== "PENDING") return json({ erro: "só cobranças pendentes podem mudar de data (status: " + atual.status + ")" }, 409);
      const p = await A.post("/payments/" + id, { billingType: atual.billingType, value: atual.value, dueDate: dados.vencimento });
      return json({ ok: true, cobranca: { id: p.id, valor: p.value, vencimento: p.dueDate, status: p.status, linkFatura: p.invoiceUrl } });
    }
    if (acao === "descricao_assinatura") {
      // Muda só o texto da assinatura e das cobranças pendentes dela; valor, data e forma ficam iguais.
      const sub = String(dados.assinatura ?? "");
      if (!/^sub_[A-Za-z0-9_]+$/.test(sub)) return json({ erro: "id de assinatura inválido" }, 400);
      const texto = String(dados.descricao ?? "").trim();
      if (!texto || texto.length > 500) return json({ erro: "descrição vazia ou longa demais" }, 400);
      const s = await A.post("/subscriptions/" + sub, { description: texto, updatePendingPayments: true });
      return json({ ok: true, assinatura: { id: s.id, descricao: s.description, valor: s.value, forma: s.billingType } });
    }
    if (acao === "atualizar_cliente") {
      // Só nome, CPF/CNPJ, celular, e-mail e e-mails adicionais; nada financeiro.
      const id = String(dados.id ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cliente inválido" }, 400);
      const atual = await A.get("/customers/" + id);
      const patch: Record<string, string> = { name: dados.nome ?? atual.name };
      if (dados.celular !== undefined) patch.mobilePhone = String(dados.celular).replace(/\D/g, "");
      if (dados.email !== undefined) patch.email = String(dados.email);
      if (dados.emailsAdicionais !== undefined) patch.additionalEmails = String(dados.emailsAdicionais);
      if (dados.cpfCnpj !== undefined) {
        const doc = String(dados.cpfCnpj).replace(/\D/g, "");
        if (doc.length !== 11 && doc.length !== 14) return json({ erro: "CPF/CNPJ inválido" }, 400);
        patch.cpfCnpj = doc;
      }
      const c = await A.post("/customers/" + id, patch);
      return json({ ok: true, cliente: { id: c.id, nome: c.name, cpfCnpj: c.cpfCnpj, celular: c.mobilePhone, email: c.email, emailsAdicionais: c.additionalEmails } });
    }
    if (acao === "notificacoes_cliente") {
      const id = String(dados.id ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cliente inválido" }, 400);
      if (typeof dados.desligadas !== "boolean") return json({ erro: "informe desligadas: true ou false" }, 400);
      const atual = await A.get("/customers/" + id);
      const c = await A.post("/customers/" + id, { name: atual.name, notificationDisabled: dados.desligadas });
      return json({ ok: true, cliente: { id: c.id, nome: c.name, notificacoesDesligadas: c.notificationDisabled } });
    }
    if (acao === "criar_assinatura") {
      const id = String(dados.cliente ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cliente inválido" }, 400);
      const valor = Number(dados.valor);
      if (!(valor > 0 && valor < 100000)) return json({ erro: "valor inválido" }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dados.vencimento ?? ""))) return json({ erro: "vencimento inválido (AAAA-MM-DD)" }, 400);
      if (!["PIX", "BOLETO"].includes(dados.forma)) return json({ erro: "forma deve ser PIX ou BOLETO" }, 400);
      const ref = String(dados.referencia ?? "");
      const cli = await A.get("/customers/" + id);
      // Trava: só cria com as notificações do cliente desligadas, salvo pedido explícito.
      if (!cli.notificationDisabled && dados.permitirAvisos !== true) {
        return json({ erro: "notificações do cliente estão ligadas; desligue antes ou envie permitirAvisos: true" }, 409);
      }
      // Evita duplicar: já existe assinatura ativa deste cliente com a mesma referência?
      const existentes = await A.listar("/subscriptions?customer=" + id);
      const dup = existentes.find((x) => !x.deleted && x.status === "ACTIVE" && (ref ? x.externalReference === ref : true));
      if (dup) return json({ ok: true, jaExistia: true, assinatura: { id: dup.id, valor: dup.value, proximoVencimento: dup.nextDueDate, forma: dup.billingType } });
      const s = await A.post("/subscriptions", {
        customer: id, billingType: dados.forma, value: valor, nextDueDate: dados.vencimento, cycle: "MONTHLY",
        description: String(dados.descricao ?? "Mensalidade Agência Vulpes"), externalReference: ref || undefined,
        ...(Number(dados.multa) > 0 ? { fine: { value: Number(dados.multa), type: "PERCENTAGE" } } : {}),
      });
      return json({ ok: true, assinatura: { id: s.id, cliente: s.customer, valor: s.value, proximoVencimento: s.nextDueDate, forma: s.billingType, status: s.status, referencia: s.externalReference } });
    }
    if (acao === "copiar_cliente") {
      // Copia um cliente da conta principal (karol) para a conta escolhida (ex.: natasha), com os avisos DESLIGADOS
      // (nada é enviado ao cliente). Se já existir lá com a mesma referência, devolve o existente.
      const origem = String(dados.origem ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(origem)) return json({ erro: "id de cliente de origem inválido" }, 400);
      if (conta === "karol") return json({ erro: "escolha a conta de destino (ex.: natasha)" }, 400);
      const c = await api("karol").get("/customers/" + origem);
      const ref = String(c.externalReference ?? "");
      if (ref) {
        const ja = await A.listar("/customers?externalReference=" + encodeURIComponent(ref));
        const ex = ja.find((x) => !x.deleted);
        if (ex) return json({ ok: true, jaExistia: true, cliente: { id: ex.id, nome: ex.name, referencia: ex.externalReference } });
      }
      const campos = ["name", "cpfCnpj", "email", "additionalEmails", "mobilePhone", "phone", "postalCode", "address", "addressNumber", "complement", "province", "externalReference", "company", "municipalInscription", "stateInscription", "observations"];
      const novo: Record<string, unknown> = { notificationDisabled: true };
      for (const k of campos) if (c[k] !== null && c[k] !== undefined && c[k] !== "") novo[k] = c[k];
      const n = await A.post("/customers", novo);
      return json({ ok: true, cliente: { id: n.id, nome: n.name, cpfCnpj: n.cpfCnpj, email: n.email, emailsAdicionais: n.additionalEmails, celular: n.mobilePhone, referencia: n.externalReference, notificacoesDesligadas: n.notificationDisabled } });
    }
    if (acao === "copiar_notificacoes") {
      // Deixa os avisos de um cliente na conta escolhida iguais aos do cliente de origem na conta principal.
      // Pareia por evento e por "no dia" (0) x "dias antes/depois" (>0). Não envia nada.
      const origem = String(dados.origem ?? ""), destino = String(dados.destino ?? "");
      if (!/^cus_[A-Za-z0-9_]+$/.test(origem) || !/^cus_[A-Za-z0-9_]+$/.test(destino)) return json({ erro: "ids de cliente inválidos" }, 400);
      const de = await api("karol").listar("/customers/" + origem + "/notifications");
      const para = await A.listar("/customers/" + destino + "/notifications");
      const usados = new Set<string>();
      const lote: any[] = [];
      for (const d of para) {
        const zero = Number(d.scheduleOffset) === 0;
        const m = de.find((o) => o.event === d.event && (Number(o.scheduleOffset) === 0) === zero && !usados.has(o.id));
        if (!m) continue;
        usados.add(m.id);
        const item: any = {
          id: d.id, enabled: m.enabled,
          emailEnabledForCustomer: m.emailEnabledForCustomer, smsEnabledForCustomer: m.smsEnabledForCustomer,
          whatsappEnabledForCustomer: m.whatsappEnabledForCustomer, phoneCallEnabledForCustomer: m.phoneCallEnabledForCustomer,
          emailEnabledForProvider: m.emailEnabledForProvider, smsEnabledForProvider: m.smsEnabledForProvider,
        };
        if (!zero && m.scheduleOffset !== undefined) item.scheduleOffset = m.scheduleOffset;
        lote.push(item);
      }
      if (!lote.length) return json({ erro: "nenhum aviso para copiar" }, 400);
      const r = await A.post("/notifications/batch", { customer: destino, notifications: lote });
      return json({ ok: true, copiados: (r.notifications ?? []).length });
    }
    if (acao === "encerrar_assinatura") {
      // Define a data final da assinatura: depois dela o Asaas não gera mais cobranças. As já geradas ficam.
      const sub = String(dados.assinatura ?? "");
      if (!/^sub_[A-Za-z0-9_]+$/.test(sub)) return json({ erro: "id de assinatura inválido" }, 400);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dados.fim ?? ""))) return json({ erro: "data final inválida (AAAA-MM-DD)" }, 400);
      const s = await A.post("/subscriptions/" + sub, { endDate: dados.fim });
      return json({ ok: true, assinatura: { id: s.id, fim: s.endDate, proximoVencimento: s.nextDueDate, status: s.status } });
    }
    if (acao === "remover_cobranca") {
      // Remove UMA cobrança ainda pendente (pode ser restaurada no Asaas). Nunca mexe em cobrança paga.
      const id = String(dados.cobranca ?? "");
      if (!/^pay_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cobrança inválido" }, 400);
      const a = await A.get("/payments/" + id);
      if (a.status !== "PENDING") return json({ erro: "só cobranças pendentes podem ser removidas (status: " + a.status + ")" }, 409);
      const ok = await A.del("/payments/" + id);
      return json({ ok, removida: { id: a.id, valor: a.value, vencimento: a.dueDate, referencia: a.externalReference } });
    }
    if (acao === "ajustar_cobranca") {
      // Muda valor e/ou descrição de UMA cobrança pendente (ex.: mensalidade + job do mês).
      // A assinatura não muda: os meses seguintes continuam com o valor normal.
      const id = String(dados.cobranca ?? "");
      if (!/^pay_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cobrança inválido" }, 400);
      const atual = await A.get("/payments/" + id);
      if (atual.status !== "PENDING") return json({ erro: "só cobranças pendentes podem mudar (status: " + atual.status + ")" }, 409);
      const valor = dados.valor !== undefined ? Number(dados.valor) : atual.value;
      if (!(valor > 0 && valor < 100000)) return json({ erro: "valor inválido" }, 400);
      const texto = dados.descricao !== undefined ? String(dados.descricao).trim() : atual.description;
      if (texto && texto.length > 500) return json({ erro: "descrição longa demais (máx. 500)" }, 400);
      const p = await A.post("/payments/" + id, { billingType: atual.billingType, dueDate: atual.dueDate, value: valor, description: texto });
      return json({ ok: true, antes: { valor: atual.value, descricao: atual.description }, cobranca: { id: p.id, valor: p.value, vencimento: p.dueDate, descricao: p.description, status: p.status, linkFatura: p.invoiceUrl } });
    }
    if (acao === "recriar_cobranca") {
      // Gera um boleto novo igual a uma cobrança PENDENTE (mesmo cliente, valor, vencimento, descrição, multa e juros),
      // com os dados atuais do cliente, e só depois remove a antiga. A antiga pode ser restaurada no Asaas.
      const id = String(dados.cobranca ?? "");
      if (!/^pay_[A-Za-z0-9_]+$/.test(id)) return json({ erro: "id de cobrança inválido" }, 400);
      const a = await A.get("/payments/" + id);
      if (a.status !== "PENDING") return json({ erro: "só cobranças pendentes podem ser geradas de novo (status: " + a.status + ")" }, 409);
      const payload: Record<string, unknown> = {
        customer: a.customer, billingType: a.billingType, value: a.value, dueDate: a.dueDate,
        description: a.description, externalReference: a.externalReference ?? undefined,
      };
      if (a.fine?.value) payload.fine = { value: a.fine.value, type: a.fine.type };
      if (a.interest?.value) payload.interest = { value: a.interest.value };
      if (a.discount?.value) payload.discount = { value: a.discount.value, dueDateLimitDays: a.discount.dueDateLimitDays, type: a.discount.type };
      const n = await A.post("/payments", payload);
      const removida = await A.del("/payments/" + id);
      return json({ ok: true, antigaRemovida: removida, antiga: a.id, nova: { id: n.id, valor: n.value, vencimento: n.dueDate, descricao: n.description, status: n.status, linkFatura: n.invoiceUrl, linkBoleto: n.bankSlipUrl } });
    }
    if (acao === "sincronizar_pagamentos") {
      // De hora em hora: pagamentos recebidos no Asaas viram baixa no Vulpes Financeiro.
      // Acha a mensalidade pelo cliente (externalReference) e pelo vencimento; dá baixa também nos jobs
      // marcados como cobrados junto (job.data.cobradoCom = id da mensalidade). Nunca processa o mesmo pagamento duas vezes.
      const simular = dados.simular === true;
      const dias = Math.min(Math.max(Number(dados.dias) || 7, 1), 60);
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
      const desde = somaDias(hojeBrasil(), -dias);
      const pagos: any[] = [];
      for (const st of ["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]) {
        pagos.push(...await A.listar(`/payments?status=${st}&paymentDate[ge]=${desde}`));
        if (st === "CONFIRMED") pagos.push(...await A.listar(`/payments?status=${st}&dueDate[ge]=${somaDias(desde, -40)}`));
      }
      const vistos = new Set<string>();
      const { data: charges } = await sb.from("charges").select("id, data");
      const { data: jobs } = await sb.from("jobs").select("id, data");
      const forma = (b: string) => (b === "PIX" ? "pix" : b === "BOLETO" ? "boleto" : b === "CREDIT_CARD" ? "cartao" : "outro");
      const resultado: any[] = [];
      for (const p of pagos) {
        if (vistos.has(p.id)) continue;
        vistos.add(p.id);
        const ref = String(p.externalReference ?? "");
        if (!ref.startsWith("c_")) { resultado.push({ cobranca: p.id, valor: p.value, pulada: "sem cliente do sistema (referência vazia)" }); continue; }
        if ((charges ?? []).some((c) => c.data?.asaasPaymentId === p.id)) continue; // já processado
        const doCliente = (charges ?? []).filter((c) => c.data?.clientId === ref);
        const venc = [p.originalDueDate, p.dueDate].filter(Boolean);
        let ch = doCliente.find((c) => venc.includes(c.data?.dueDate));
        if (!ch) ch = doCliente.find((c) => c.data?.month === String(p.originalDueDate ?? p.dueDate).slice(0, 7));
        const item: any = { cobranca: p.id, cliente: ref, valor: p.value };
        if (!ch) { item.pulada = "mensalidade não encontrada no sistema"; resultado.push(item); continue; }
        item.mensalidade = ch.id;
        if (ch.data.status === "pago") { item.pulada = "já estava paga no sistema"; if (!simular) await sb.from("charges").update({ data: { ...ch.data, asaasPaymentId: p.id } }).eq("id", ch.id); resultado.push(item); continue; }
        const data = String(p.clientPaymentDate ?? p.paymentDate ?? p.confirmedDate ?? hojeBrasil()).slice(0, 10);
        const jobsJuntos = (jobs ?? []).filter((j) => j.data?.cobradoCom === ch!.id);
        const somaJobs = jobsJuntos.reduce((a, j) => a + (j.data.installments ?? []).filter((i: any) => i.status !== "pago").reduce((b: number, i: any) => b + (Number(i.amount) || 0), 0), 0);
        const valorMensalidade = Math.round((Number(p.value) - somaJobs) * 100) / 100;
        item.data = data; item.mensalidadeValor = valorMensalidade; item.jobs = jobsJuntos.map((j) => j.id);
        if (!simular) {
          const agora = new Date().toISOString();
          const nota = [ch.data.notes, "Baixa automática pelo Asaas (" + p.id + ")"].filter(Boolean).join(" · ");
          await sb.from("charges").update({ data: { ...ch.data, status: "pago", paidAt: data, paidAmount: valorMensalidade, paymentMethod: forma(p.billingType) === "outro" ? ch.data.paymentMethod : forma(p.billingType), asaasPaymentId: p.id, notes: nota, updatedAt: agora } }).eq("id", ch.id);
          for (const j of jobsJuntos) {
            const inst = (j.data.installments ?? []).map((i: any) => i.status === "pago" ? i : { ...i, status: "pago", paidAt: data, paidAmount: i.amount, paymentMethod: forma(p.billingType) === "outro" ? i.paymentMethod : forma(p.billingType) });
            await sb.from("jobs").update({ data: { ...j.data, installments: inst, updatedAt: agora } }).eq("id", j.id);
          }
          const nome = ch.data.clientName ?? ref;
          const meses = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
          const mes = meses[Number(String(ch.data.month).slice(5, 7)) - 1] ?? ch.data.month;
          const aid = "a_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
          await sb.from("activity").insert({ id: aid, data: { type: "payment", text: "Pagamento recebido de " + nome + " · " + mes + " (confirmado pelo Asaas" + (conta === "karol" ? "" : ", conta " + conta) + ")", at: agora, clientId: ref, chargeId: ch.id, amount: Number(p.value), date: data } });
          item.baixa = true;
        }
        resultado.push(item);
      }
      const log = { conta, em: new Date().toISOString(), desde, simular, conferidos: vistos.size, resultado };
      if (!simular) await sb.from("integracao_config").upsert({ chave: "asaas_ultima_sincronizacao" + (conta === "karol" ? "" : "_" + conta), valor: JSON.stringify(log) });
      return json({ ok: true, ...log });
    }
    if (acao === "ajustar_vencimentos") {
      // Verificação diária: cobranças PENDENTES dos próximos dias que caem em sábado, domingo ou feriado
      // (ou fora da regra do cliente, como o 5º dia útil) passam para a data certa.
      // Só mexe na data; nunca em valor, forma ou status. simular: true só mostra o que faria.
      const simular = dados.simular === true;
      const janela = Math.min(Math.max(Number(dados.dias) || 60, 1), 90);
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
      const { data: cfg } = await sb.from("settings").select("data").eq("id", "main").maybeSingle();
      const bancarios = cfg?.data?.bankDays !== false;
      const { data: clis } = await sb.from("clients").select("data");
      const porAssinatura = new Map<string, any>();
      for (const r of clis ?? []) if (r.data?.asaasSubscriptionId) porAssinatura.set(r.data.asaasSubscriptionId, r.data);
      const hoje = hojeBrasil();
      const ate = somaDias(hoje, janela);
      const pend = await A.listar(`/payments?status=PENDING&dueDate[ge]=${hoje}&dueDate[le]=${ate}`);
      const resultado: any[] = [];
      for (const p of pend) {
        const cli = p.subscription ? porAssinatura.get(p.subscription) : null;
        let alvo: string;
        if (cli) {
          // Regra do cliente no mês da cobrança e no anterior (caso já tenha virado o mês); fica a mais próxima.
          const y = Number(p.dueDate.slice(0, 4)), m = Number(p.dueDate.slice(5, 7));
          const ant = m === 1 ? [y - 1, 12] : [y, m - 1];
          const cands = [vencimentoDoMes(cli, y, m, bancarios), vencimentoDoMes(cli, ant[0], ant[1], bancarios)];
          alvo = cands.sort((a, b) => Math.abs(diasEntre(p.dueDate, a)) - Math.abs(diasEntre(p.dueDate, b)))[0];
        } else {
          alvo = proximoDiaUtil(p.dueDate, bancarios);
        }
        if (alvo === p.dueDate) continue;
        const item: any = { cobranca: p.id, cliente: cli?.name ?? p.customer, de: p.dueDate, para: alvo };
        if (alvo <= hoje) { item.pulada = "nova data já passou ou é hoje"; resultado.push(item); continue; }
        if (Math.abs(diasEntre(p.dueDate, alvo)) > 12) { item.pulada = "diferença grande demais, conferir à mão"; resultado.push(item); continue; }
        if (!simular) {
          const atual = await A.get("/payments/" + p.id);
          if (atual.status !== "PENDING") { item.pulada = "status " + atual.status; resultado.push(item); continue; }
          await A.post("/payments/" + p.id, { billingType: atual.billingType, value: atual.value, dueDate: alvo });
          item.alterada = true;
        }
        resultado.push(item);
      }
      const log = { conta, hoje, ate, simular, conferidas: pend.length, mudancas: resultado };
      if (!simular) await sb.from("integracao_config").upsert({ chave: "asaas_ultimo_ajuste" + (conta === "karol" ? "" : "_" + conta), valor: JSON.stringify(log) });
      return json({ ok: true, ...log });
    }
    return json({ erro: "ação desconhecida", acoes: ["ver_conta", "listar_clientes", "listar_assinaturas", "listar_cobrancas", "ver_cobranca", "ver_personalizacao", "listar_notificacoes", "configurar_notificacoes", "valor_assinatura", "vencimento_assinatura", "vencimento_cobranca", "descricao_assinatura", "atualizar_cliente", "notificacoes_cliente", "criar_assinatura", "copiar_cliente", "copiar_notificacoes", "encerrar_assinatura", "remover_cobranca", "ajustar_cobranca", "recriar_cobranca", "sincronizar_pagamentos", "ajustar_vencimentos"] }, 400);
  } catch (e) {
    return json({ erro: String((e as Error).message ?? e) }, 502);
  }
});
