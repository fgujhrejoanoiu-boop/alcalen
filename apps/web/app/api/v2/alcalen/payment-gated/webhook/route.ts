import { Buffer } from "node:buffer";
import { prisma } from "@calcom/prisma";
import {
  PaymentMismatch,
  parseStripeEvent,
  reconcile,
} from "../../../../../../../../core/payment-gated/stripe-events";
import { runtimeEnv } from "../../../../../../../api/v2/src/modules/alcalen/alcalen-env";

export async function POST(request: Request) {
  const secret = runtimeEnv.ALCALEN_STRIPE_CONNECT_WEBHOOK_SECRET;
  if (!secret?.startsWith("whsec_") || secret.length < 32) return new Response(null, { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature || !request.body) return new Response(null, { status: 400 });
  let event: ReturnType<typeof parseStripeEvent>;
  try {
    const stream = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let chunk = await stream.read(); !chunk.done; chunk = await stream.read()) {
      total += chunk.value.byteLength;
      if (total > 524288) {
        await stream.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(chunk.value);
    }
    event = parseStripeEvent(Buffer.concat(chunks), signature, secret);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!event) return new Response(null, { status: 204 });
  try {
    const result = await prisma.$transaction((tx) => reconcile(tx, event));
    return Response.json({ result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return new Response(null, { status: error instanceof PaymentMismatch ? 409 : 503 });
  }
}
