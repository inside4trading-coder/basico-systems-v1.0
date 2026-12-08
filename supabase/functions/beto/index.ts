// [B]eto, el asistente de IA: responde preguntas del negocio con datos reales.
//
//   1. Con la sesión de quien pregunta, beto_start valida add-on, permiso,
//      cuota y ritmo, guarda la pregunta y devuelve el contexto e historial.
//   2. Se llama al modelo (OpenRouter, chat con herramientas). Cada
//      herramienta es una RPC de lectura de firma fija que corre con la misma
//      sesión: RLS, negocio activo y permisos se heredan.
//   3. beto_finish (solo service_role) guarda la respuesta, tokens y costo;
//      las fallidas no gastan cuota.
// Secretos (en Supabase, nunca en Vercel ni en el repo): OPENROUTER_API_KEY
// (la misma del Estudio) y, opcional, BETO_MODEL (modelo principal).
// Si el principal falla o lo retiran, OpenRouter pasa solo al siguiente de la
// lista (parámetro `models`).

import { createClient } from "npm:@supabase/supabase-js@2.99.3";
import { buildSystemPrompt, resolveTool, toolSchemas, trimResult, type BetoContext, type Kpi, type LinkBlock } from "../_shared/beto-tools.ts";

// Principal y respaldos, en orden. OpenRouter retira modelos sin aviso
// (gemini-2.5-flash dejó de existir el 8-dic-2026): con respaldos [B]eto sigue.
const DEFAULT_MODELS = ["anthropic/claude-haiku-5.5", "google/gemini-3.1-flash-lite", "openai/gpt-5-mini"];
const MAX_ROUNDS = 5;
const MAX_CALLS_PER_ROUND = 4;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-tenant-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Siempre 200 con { error }: así la app muestra el motivo.
function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método no permitido" });

  const authorization = req.headers.get("Authorization");
  const tenantId = req.headers.get("x-tenant-id") ?? "";
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Sesión requerida" });
  if (!UUID_RE.test(tenantId)) return json({ error: "Negocio no indicado" });

  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) return json({ error: "[B]eto no está configurado todavía. Avisa a soporte." });
  const primary = Deno.env.get("BETO_MODEL")?.trim();
  const models = primary ? [primary, ...DEFAULT_MODELS.filter((m) => m !== primary)].slice(0, 3) : DEFAULT_MODELS;
  // El modelo que respondió de verdad (lo dice OpenRouter); se guarda con la respuesta.
  let model = models[0];
  const apiUrl = Deno.env.get("BETO_API_URL") || "https://openrouter.ai/api/v1/chat/completions";

  let body: { conversation_id?: unknown; message?: unknown; page?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "JSON inválido" });
  }
  const conversationId = typeof body.conversation_id === "string" && UUID_RE.test(body.conversation_id) ? body.conversation_id : null;
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const page = typeof body.page === "string" && /^\/[\w\-/]{0,80}$/.test(body.page) ? body.page : null;

  const url = Deno.env.get("SUPABASE_URL")!;
  const asCaller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authorization, "x-tenant-id": tenantId } },
    auth: { persistSession: false },
  });
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // 1. Permisos, cuota y contexto (con la sesión de quien pregunta).
  const { data: start, error: startError } = await asCaller.rpc("beto_start", { p_conversation_id: conversationId, p_message: message });
  if (startError || !start?.message_id) return json({ error: startError?.message ?? "No se pudo iniciar" });
  const ctx = start as BetoContext & { conversation_id: string; message_id: string; history: { role: "user" | "assistant"; content: string }[] };

  const tools: string[] = [];
  let blocks: Kpi[] = [];
  // Botones «Ir a…» (máximo 2), armados desde las guías.
  const links: LinkBlock[] = [];
  let tokensIn = 0;
  let tokensOut = 0;
  let cost: number | null = null;
  // Gemini a veces escribe el texto junto con la llamada a una herramienta y
  // después devuelve vacío: se guarda el último texto como respaldo.
  let draft = "";
  let lastFinish: string | null = null;
  const guidesSent = new Set<string>();

  const finish = async (ok: boolean, text: string, error: string | null) => {
    await admin.rpc("beto_finish", {
      p_message_id: ctx.message_id,
      p_ok: ok,
      p_content: text,
      p_blocks: blocks.length || links.length ? [...blocks, ...links] : null,
      p_tools: [...new Set(tools)],
      p_model: model,
      p_tokens_in: tokensIn || null,
      p_tokens_out: tokensOut || null,
      p_cost: cost,
      p_error: error,
    });
  };
  const fail = async (userMessage: string, detail: string) => {
    await finish(false, "", detail);
    return json({ error: userMessage, conversation_id: ctx.conversation_id, message_id: ctx.message_id });
  };

  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(ctx, page) },
    ...ctx.history.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: message },
  ];
  const schemas = toolSchemas(ctx);

  const callModel = async (allowTools: boolean) => {
    const res = await fetch(apiUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        models,
        messages,
        tools: schemas,
        tool_choice: allowTools ? "auto" : "none",
        temperature: 0.2,
        max_tokens: 1500,
        usage: { include: true },
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw Object.assign(new Error(`OpenRouter ${res.status}: ${text.slice(0, 300)}`), { status: res.status });
    }
    const data = await res.json();
    tokensIn += data?.usage?.prompt_tokens ?? 0;
    tokensOut += data?.usage?.completion_tokens ?? 0;
    if (typeof data?.usage?.cost === "number") cost = (cost ?? 0) + data.usage.cost;
    lastFinish = data?.choices?.[0]?.finish_reason ?? null;
    if (typeof data?.model === "string" && data.model) model = data.model;
    return data?.choices?.[0]?.message as ChatMessage | undefined;
  };

  try {
    // 2. Modelo y herramientas.
    let answer = "";
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const reply = await callModel(round < MAX_ROUNDS);
      if (!reply) return await fail("[B]eto no pudo responder. Intenta de nuevo.", "Respuesta vacía del modelo");
      const calls = (reply.tool_calls ?? []).slice(0, MAX_CALLS_PER_ROUND);
      if (reply.content?.trim()) draft = reply.content.trim();
      if (calls.length === 0 || round === MAX_ROUNDS) {
        answer = (reply.content ?? "").trim();
        break;
      }
      messages.push({ role: "assistant", content: reply.content ?? null, tool_calls: calls });
      for (const call of calls) {
        const action = resolveTool(call.function?.name ?? "", call.function?.arguments, ctx);
        let result: string;
        if (!action) {
          result = JSON.stringify({ error: "Herramienta no disponible para este usuario" });
        } else if (action.kind === "kpis") {
          blocks = action.kpis;
          tools.push(call.function.name);
          result = JSON.stringify({ ok: true });
        } else if (action.kind === "guide") {
          tools.push(call.function.name);
          if (typeof action.result.tema === "string") guidesSent.add(action.result.tema);
          result = JSON.stringify(action.result);
        } else if (action.kind === "link") {
          tools.push(call.function.name);
          if (action.link && links.length < 2 && !links.some((l) => l.to === action.link!.to)) links.push(action.link);
          // Si pidió el botón sin leer la guía, se la damos aquí para que explique los pasos.
          const tema = typeof action.guide.tema === "string" ? action.guide.tema : "";
          const guia = tema && !guidesSent.has(tema) ? action.guide : undefined;
          if (tema) guidesSent.add(tema);
          result = JSON.stringify(
            action.link
              ? { ok: true, boton: action.link.label, guia, siguiente: "Escribe ahora la respuesta para la persona con los pasos, en texto." }
              : { ok: false, motivo: "Sin permiso para esa pantalla", guia },
          );
        } else if (action.kind === "locations") {
          tools.push(call.function.name);
          const { data, error } = await asCaller.from("locations").select("id, name, type").is("deleted_at", null).order("name");
          result = error ? JSON.stringify({ error: error.message }) : trimResult(data);
        } else {
          tools.push(call.function.name);
          const { data, error } = await asCaller.rpc(action.fn, action.params);
          result = error ? JSON.stringify({ error: error.message }) : trimResult(data);
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
    // Respaldo: si el modelo terminó en vacío después de usar herramientas,
    // se le pide una vez más la respuesta en texto, sin herramientas.
    if (!answer && tools.length) {
      messages.push({ role: "user", content: "Escribe ahora tu respuesta final para mí, en texto, usando lo que obtuviste. No llames más herramientas." });
      const last = await callModel(false);
      answer = (last?.content ?? "").trim();
    }
    if (!answer) answer = draft;
    if (!answer) return await fail("[B]eto no pudo armar la respuesta. Intenta con otra pregunta.", `Sin texto final (finish: ${lastFinish ?? "?"})`);

    // 3. Guardar y responder.
    await finish(true, answer, null);
    return json({ conversation_id: ctx.conversation_id, message_id: ctx.message_id, text: answer, blocks: [...blocks, ...links] });
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 429) return await fail("[B]eto está ocupado. Intenta en un minuto.", (err as Error).message);
    if (status === 402) return await fail("[B]eto no tiene saldo. Avisa a soporte.", (err as Error).message);
    if ((err as Error).name === "TimeoutError") return await fail("[B]eto tardó demasiado. Intenta con una pregunta más corta.", "Timeout");
    return await fail("[B]eto no pudo responder. Intenta de nuevo.", (err as Error).message);
  }
});
