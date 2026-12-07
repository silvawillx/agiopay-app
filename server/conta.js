// AGIOPAY — excluir a própria conta (a pessoa decide, sem pedir a ninguém).
// Apaga TODOS os dados dela. Não tem volta; por isso o app pede para baixar um backup antes
// e para digitar EXCLUIR.

import { ErroHttp } from "./assinatura.js";

// usuario: { id }. supa precisa da chave de serviço (auth.admin).
export async function excluirConta({ supa, asaas, usuario }) {
  const { data: ass, error } = await supa.from("assinaturas").select("*").eq("user_id", usuario.id).maybeSingle();
  if (error) throw error;

  // 1) assinatura paga: encerra no Asaas ANTES de apagar, senão a pessoa continuaria sendo cobrada.
  //    Se não conseguir, não apaga nada (a pessoa tenta de novo).
  if (ass?.asaas_subscription_id) {
    try {
      await asaas.cancelarAssinatura(ass.asaas_subscription_id);
    } catch (e) {
      if (e.status !== 404) throw e; // 404 = já não existe lá
    }
  }

  // 2) cadastro dela no Asaas: melhor esforço (o Asaas pode recusar apagar quem já tem cobrança paga)
  if (ass?.asaas_customer_id) {
    try {
      await asaas.excluirCliente(ass.asaas_customer_id);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("AGIOPAY excluir-conta — cadastro no Asaas não removido:", e.status || "", e.message);
    }
  }

  // 3) apaga o usuário: clientes, empréstimos, parcelas, pagamentos e assinatura saem juntos (cascade)
  const { error: errDel } = await supa.auth.admin.deleteUser(usuario.id);
  if (errDel) throw errDel;
  return { ok: true };
}

export function confirmacaoValida(texto) {
  return String(texto || "").trim().toUpperCase() === "EXCLUIR";
}

export { ErroHttp };
