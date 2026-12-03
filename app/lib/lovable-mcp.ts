import { randomBytes } from "crypto";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { getAccount, saveAccount } from "@/app/lib/landing-store";

// Lovable accepts localhost callbacks on every plan; a hosted app would need a Business workspace.
const SERVER = new URL("https://mcp.lovable.dev");
const DEFAULT_CALLBACK = process.env.LOVABLE_CALLBACK_URL ?? "http://localhost:3400/lovable/callback";

interface LovableAccount {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
  state?: string;
  callback?: string;
}

const load = async () => (await getAccount<LovableAccount>("lovable")) ?? {};
const update = async (patch: Partial<LovableAccount>) => saveAccount("lovable", { ...(await load()), ...patch });

function registeredFor(client: OAuthClientInformationMixed, callbackUrl: string): boolean {
  // Dynamic registration responses carry their redirect URIs. If the local port changed,
  // the interactive flow must register a fitting client instead of sending Lovable back
  // to a callback the old registration does not know.
  return !("redirect_uris" in client) || client.redirect_uris.includes(callbackUrl);
}

class LovableAuth implements OAuthClientProvider {
  authorizationUrl?: URL;
  constructor(private interactive = false, private callbackUrl = DEFAULT_CALLBACK) {}
  get redirectUrl() {
    return this.callbackUrl;
  }
  get clientMetadata() {
    return {
      client_name: "Founder Copilot (local)",
      redirect_uris: [this.callbackUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "offline projects:read projects:write workspaces:read workspaces:write",
    };
  }
  async state() {
    const state = randomBytes(24).toString("base64url");
    await update({ state });
    return state;
  }
  async clientInformation() {
    return (await load()).client;
  }
  saveClientInformation(client: OAuthClientInformationMixed) {
    return update({ client });
  }
  async tokens() {
    return (await load()).tokens;
  }
  saveTokens(tokens: OAuthTokens) {
    return update({ tokens });
  }
  redirectToAuthorization(url: URL) {
    if (!this.interactive) throw new LovableNotConnected();
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    return update({ verifier });
  }
  async codeVerifier() {
    const { verifier } = await load();
    if (!verifier) throw new Error("No Lovable login in progress");
    return verifier;
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    if (scope === "all") return update({ client: undefined, tokens: undefined, verifier: undefined });
    if (scope === "client" || scope === "tokens" || scope === "verifier") return update({ [scope]: undefined });
  }
}

export class LovableNotConnected extends Error {
  constructor() {
    super("Lovable is not connected");
  }
}

/** Where to send the person to log in, and the state their browser must bring back. */
export async function startLogin(callbackUrl = DEFAULT_CALLBACK): Promise<{ url: URL; state: string }> {
  const saved = await load();
  await update({
    tokens: undefined,
    callback: callbackUrl,
    ...(saved.client && !registeredFor(saved.client, callbackUrl) ? { client: undefined } : {}),
  });
  const provider = new LovableAuth(true, callbackUrl);
  await auth(provider, { serverUrl: SERVER });
  const { state } = await load();
  if (!provider.authorizationUrl || !state) throw new Error("Lovable did not start a login");
  return { url: provider.authorizationUrl, state };
}

export async function finishLogin(code: string, state: string, callbackUrl = DEFAULT_CALLBACK): Promise<void> {
  const saved = await load();
  if (!saved.state || saved.state !== state) throw new Error("Lovable login state does not match");
  const callback = saved.callback ?? callbackUrl;
  await update({ state: undefined, callback });
  await auth(new LovableAuth(true, callback), { serverUrl: SERVER, authorizationCode: code });
  await update({ verifier: undefined });
}

export async function isConnected(): Promise<boolean> {
  return Boolean((await load()).tokens);
}

/** Runs one Lovable tool and returns its JSON. Never retries: a repeat could build twice. */
export async function lovableTool<T>(name: string, args: Record<string, unknown>, timeout = 60_000): Promise<T> {
  const account = await load();
  if (!account.tokens) throw new LovableNotConnected();
  const client = new Client({ name: "founder-copilot", version: "1.0.0" });
  try {
    const authProvider = new LovableAuth(false, account.callback ?? DEFAULT_CALLBACK);
    await client.connect(new StreamableHTTPClientTransport(SERVER, { authProvider }));
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
    const content = result.content as Array<{ type: string; text?: string }> | undefined;
    const text = content?.flatMap((c) => (c.type === "text" && c.text ? [c.text] : [])).join("\n") ?? "";
    if (result.isError) throw new Error(`Lovable ${name} failed: ${text.slice(0, 400)}`);
    if (result.structuredContent) return result.structuredContent as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`Lovable ${name} returned text: ${text.slice(0, 400)}`);
    }
  } finally {
    await client.close().catch(() => undefined);
  }
}
