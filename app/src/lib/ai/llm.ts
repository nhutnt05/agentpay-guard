import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { buildUserMessage, systemPromptFor } from "./prompts";
import { type AnalyzeMode, type LlmPaymentProposal, LlmPaymentProposalSchema } from "./schemas";

// LLM call (docs/08 §2.2). Provider abstraction: routes only use `proposePayment`.
// - Model: claude-opus-5-5 by default (LLM_MODEL overrides).
// - Structured output via beta `messages.parse` + `betaZodOutputFormat`.
// - Server-side refusal fallback ON (`fallbacks: "default"`): if the model declines, the API
//   re-runs the request on a fallback model in the same call; we report which model answered.
// - stop_reason is checked before reading content.
// - Gateways: ANTHROPIC_BASE_URL (read by the SDK) points the client at an Anthropic-compatible
//   proxy; ANTHROPIC_AUTH_TOKEN is accepted instead of ANTHROPIC_API_KEY. Many proxies reject the
//   server-side fallback beta, so it is off by default when a base URL is set
//   (LLM_SERVER_FALLBACK=true/false overrides).

export const DEFAULT_LLM_MODEL = "claude-opus-5-5";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class LlmRefusedError extends Error {
  constructor(readonly category: string | null) {
    super("the model declined to answer");
    this.name = "LlmRefusedError";
  }
}
export class LlmOutputInvalidError extends Error {
  constructor(message: string, readonly issues?: unknown) {
    super(message);
    this.name = "LlmOutputInvalidError";
  }
}
export class LlmUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmUnavailableError";
  }
}

export interface LlmResult {
  proposal: LlmPaymentProposal;
  model: string;
  requestedModel: string;
  stopReason: string;
  fallbackUsed: boolean;
}

/** The part of the Anthropic client we use (injectable for tests). */
export interface LlmClient {
  beta: { messages: { parse: Anthropic["beta"]["messages"]["parse"] } };
}

export function llmCredentialConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

type Env = Record<string, string | undefined>;

/** On for api.anthropic.com, off behind a custom gateway (ANTHROPIC_BASE_URL); `flag` overrides. */
function onUnlessGateway(env: Env, flag: string | undefined): boolean {
  const v = flag?.trim().toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  return !env.ANTHROPIC_BASE_URL?.trim();
}

/** Server-side refusal fallback beta (LLM_SERVER_FALLBACK overrides). */
export function serverFallbackEnabled(env: Env = process.env): boolean {
  return onUnlessGateway(env, env.LLM_SERVER_FALLBACK);
}

/**
 * Native structured output (output_config.format). Gateways tested so far ignore it and the
 * SDK's strict parser then throws on fenced JSON, so behind a gateway the JSON is read from
 * the text reply instead (LLM_STRUCTURED_OUTPUT overrides). Zod validation applies either way.
 */
export function structuredOutputEnabled(env: Env = process.env): boolean {
  return onUnlessGateway(env, env.LLM_STRUCTURED_OUTPUT);
}

/** Safe, value-free hint for an auth failure (never includes the key). */
function authHint(): string {
  const key = process.env.ANTHROPIC_API_KEY ?? "";
  if (key && !key.startsWith("sk-ant-") && !process.env.ANTHROPIC_BASE_URL) {
    return " — the key is not an Anthropic API key (sk-ant-…); for a third-party gateway key set ANTHROPIC_BASE_URL";
  }
  return " — check ANTHROPIC_API_KEY (and ANTHROPIC_BASE_URL if you use a gateway)";
}

/**
 * Plain-JSON instruction appended to the system prompt. Some gateways ignore
 * output_config.format; this lets the text reply still be parsed (and Zod-validated).
 */
export const JSON_REPLY_INSTRUCTION = `Reply with ONLY one JSON object, no markdown, no prose, with exactly these keys:
{"shouldPay": boolean, "merchant": string|null, "amountDecimal": string|null, "tokenSymbol": string|null, "mint": string|null, "reason": string}
amountDecimal is a decimal STRING in whole tokens (e.g. "2"), never a number.`;

/** Extract the first JSON object from the reply's text blocks (handles ```json fences). */
export function jsonFromText(content: unknown): unknown {
  if (!Array.isArray(content)) return null;
  const text = content
    .filter((b): b is { type: "text"; text: string } => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

let client: Anthropic | undefined;
function defaultClient(): LlmClient {
  if (!llmCredentialConfigured()) throw new LlmUnavailableError("ANTHROPIC_API_KEY is not configured");
  client ??= new Anthropic();
  return client;
}

export async function proposePayment(
  input: { userInstruction: string; content: string; mode: AnalyzeMode },
  llm: LlmClient = defaultClient(),
): Promise<LlmResult> {
  const requestedModel = process.env.LLM_MODEL || DEFAULT_LLM_MODEL;

  let response: Awaited<ReturnType<LlmClient["beta"]["messages"]["parse"]>>;
  const fallback = serverFallbackEnabled() ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {};
  try {
    response = await llm.beta.messages.parse({
      model: requestedModel,
      max_tokens: 16_000,
      ...fallback,
      output_config: structuredOutputEnabled()
        ? { effort: "low", format: betaZodOutputFormat(LlmPaymentProposalSchema) }
        : { effort: "low" },
      system: `${systemPromptFor(input.mode)}\n\n${JSON_REPLY_INSTRUCTION}`,
      messages: [{ role: "user", content: buildUserMessage(input.userInstruction, input.content) }],
    });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new LlmUnavailableError("LLM rate limited — retry later");
    if (e instanceof Anthropic.AuthenticationError) throw new LlmUnavailableError(`LLM authentication failed${authHint()}`);
    if (e instanceof Anthropic.APIError) {
      console.error(`LLM API error ${e.status ?? ""}: ${e.message}`);
      throw new LlmUnavailableError(`LLM API error ${e.status ?? ""}`.trim());
    }
    console.error("LLM request failed:", e instanceof Error ? e.message : e);
    throw new LlmUnavailableError("LLM request failed");
  }

  // Check the stop reason BEFORE reading content.
  if (response.stop_reason === "refusal") {
    throw new LlmRefusedError(response.stop_details?.category ?? null);
  }
  if (response.stop_reason === "max_tokens") {
    throw new LlmOutputInvalidError("LLM output was cut off (max_tokens)");
  }

  // Structured output when the endpoint honours it; otherwise the JSON in the text reply.
  const raw = response.parsed_output ?? jsonFromText(response.content);
  const parsed = LlmPaymentProposalSchema.safeParse(raw);
  if (!parsed.success) {
    throw new LlmOutputInvalidError("LLM output did not match the proposal schema", parsed.error.issues);
  }

  const fallbackUsed = (response.usage?.iterations ?? []).some(
    (entry: { type?: string }) => entry.type === "fallback_message",
  );
  return {
    proposal: parsed.data,
    model: response.model,
    requestedModel,
    stopReason: response.stop_reason ?? "unknown",
    fallbackUsed,
  };
}
