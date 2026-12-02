// Fallback recognition with Claude, called straight from the browser with the
// user's own API key (stored only on this device).
import Anthropic from "@anthropic-ai/sdk";
import * as z from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

const CardSchema = z.object({
  name: z.string(),
  pokemon_en: z.string().nullable(),
  supertype: z.enum(["pokemon", "trainer", "energy"]),
  hp: z.string().nullable(),
  number: z.string().nullable(),
  total: z.string().nullable(),
  set_code: z.string().nullable(),
  set_name: z.string().nullable(),
  language: z.enum(["de", "en", "other"]),
  finish: z.enum(["normal", "holo", "reverse", "unknown"]),
  first_edition: z.boolean(),
});

const PROMPT = `Das Bild zeigt eine einzelne Pokémon-Sammelkarte (deutsch oder englisch), fotografiert mit einer Handykamera.
Lies die aufgedruckten Angaben ab:
- name: Kartenname wie gedruckt
- pokemon_en: englischer Name des Pokémon, falls es eine Pokémon-Karte ist, sonst null
- number / total: Sammlernummer unten auf der Karte vor bzw. nach dem Schrägstrich (z. B. "025" und "198"; Sondernummern wie "TG05" ohne total)
- set_code: aufgedrucktes Set-Kürzel wie PAL oder MEW, sonst null
- set_name: englischer Name des Sets, wenn du ihn sicher erkennst, sonst null
- finish: reverse = Rahmen/Hintergrund glänzt, das Bild nicht; holo = nur das Bild glänzt
Erfinde nichts: was du nicht lesen kannst, ist null.`;

export async function recognizeWithClaude(apiKey, jpegBase64) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 1 });
  const response = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: zodOutputFormat(CardSchema) },
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpegBase64 } },
          { type: "text", text: PROMPT },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new ScanError("refused", "Claude hat diese Anfrage abgelehnt.");
  if (response.stop_reason === "max_tokens") throw new ScanError("truncated", "Antwort von Claude war unvollständig.");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ScanError("invalid", "Antwort von Claude war nicht lesbar.");
  }
  const parsed = CardSchema.safeParse(data);
  if (!parsed.success) throw new ScanError("invalid", "Antwort von Claude war nicht lesbar.");
  return parsed.data;
}

export class ScanError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Maps SDK errors to a short German message for the UI. */
export function describeClaudeError(err) {
  if (err instanceof ScanError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "API-Schlüssel ungültig – bitte in den Einstellungen prüfen.";
  if (err instanceof Anthropic.PermissionDeniedError) return "Dieser API-Schlüssel darf das Modell nicht nutzen.";
  if (err instanceof Anthropic.RateLimitError) return "Zu viele Anfragen oder Guthaben aufgebraucht – kurz warten.";
  if (err instanceof Anthropic.BadRequestError) return "Claude konnte das Bild nicht verarbeiten.";
  if (err instanceof Anthropic.APIConnectionError) return "Keine Verbindung zu Claude.";
  if (err instanceof Anthropic.APIError) return "Claude ist gerade nicht erreichbar.";
  return "Erkennung mit Claude fehlgeschlagen.";
}
