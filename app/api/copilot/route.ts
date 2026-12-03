import { getCopilotSessionService, type CopilotSessionService } from '@/lib/server/copilot-session.ts';
import type { IdeaProfile } from '@/lib/contracts/intake.ts';

export const runtime = 'nodejs';

interface CopilotRequestBody {
  action?: unknown;
  mode?: unknown;
  sessionId?: unknown;
  text?: unknown;
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await request.json() as CopilotRequestBody;
    const service = getCopilotSessionService();

    if (body.action === 'start') {
      const mode = body.mode === 'website' ? 'website' : 'chat';
      return Response.json(service.start(mode));
    }

    if (body.action === 'export-latest') {
      return Response.json(exportLatestProfile(service));
    }

    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    if (!sessionId) return apiError(400, 'sessionId is required');

    if (body.action === 'message') {
      if (typeof body.text !== 'string') return apiError(400, 'text is required');
      return Response.json(await service.send(sessionId, body.text));
    }
    if (body.action === 'confirm') {
      return Response.json(await service.confirm(sessionId));
    }
    if (body.action === 'correct') {
      return Response.json(service.requestCorrection(sessionId));
    }
    if (body.action === 'refresh') {
      return Response.json(service.refresh(sessionId));
    }
    if (body.action === 'export') {
      return Response.json(service.exportProfile(sessionId));
    }
    if (body.action === 'research-export') {
      return Response.json(service.exportResearchInput(sessionId));
    }
    if (body.action === 'research-result') {
      return Response.json(service.exportResearchResult(sessionId));
    }
    return apiError(400, 'action must be start, message, confirm, correct, refresh, export, export-latest, research-export, or research-result');
  } catch (error) {
    const status = typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 500;
    return apiError(status, error instanceof Error ? error.message : String(error));
  }
}

function exportLatestProfile(service: CopilotSessionService): IdeaProfile {
  if (typeof service.exportLatestProfile === 'function') return service.exportLatestProfile();
  const sessions = (service as unknown as {
    sessions?: Map<string, { confirmed?: boolean; profile?: IdeaProfile }>;
  }).sessions;
  let latest: IdeaProfile | null = null;
  for (const session of sessions?.values() ?? []) {
    if (!session.confirmed || !session.profile) continue;
    if (!latest || String(session.profile.confirmation.confirmed_at) > String(latest.confirmation.confirmed_at)) {
      latest = session.profile;
    }
  }
  if (!latest) {
    const error = new Error('no confirmed profile is available for research export') as Error & { status?: number };
    error.status = 404;
    throw error;
  }
  return structuredClone(latest);
}

function apiError(status: number, message: string): Response {
  return Response.json({ error: { message } }, { status });
}
