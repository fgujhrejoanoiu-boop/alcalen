import { acknowledge } from "../../../../../../../../integrations/n8n/acknowledgement";
export async function POST(request: Request): Promise<Response> {
  return acknowledge(request);
}
