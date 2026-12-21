import process from "node:process";
import type { NextApiRequest } from "next";
import z from "zod";
import logger from "./logger";

function parseIpFromHeaders(value: string | string[]): string {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.split(",", 1)[0].trim() ?? "";
}

/**
 * Tries to extract IP address from a request.
 *
 * Header priority (CF → Vercel setup):
 *  1. cf-connecting-ip  – set by Cloudflare with the real client IP
 *  2. true-client-ip    – set by Cloudflare (Enterprise / Managed Transforms)
 *  3. x-forwarded-for   – first IP is the real client; survives the CF → Vercel hop
 *  4. x-real-ip         – set by Vercel to the *connecting* IP (CF edge IP when
 *                         behind Cloudflare, so least reliable)
 *
 * @see https://github.com/vercel/examples/blob/main/edge-functions/ip-blocking/lib/get-ip.ts
 **/
function getIP(request: Request | NextApiRequest) {
  const headers: readonly string[] = ["cf-connecting-ip", "true-client-ip", "x-forwarded-for", "x-real-ip"];

  const configured = process.env.TRUSTED_PROXY_HEADER?.trim().toLowerCase();
  if (configured && !headers.includes(configured)) throw new Error("Invalid TRUSTED_PROXY_HEADER");
  for (const header of configured ? [configured] : headers) {
    const value = request instanceof Request ? request.headers.get(header) : request.headers[header];
    if (value) {
      const candidate = parseIpFromHeaders(value);
      if (z.string().ip().safeParse(candidate).success) return candidate;
    }
  }

  if (!(request instanceof Request) && request.socket?.remoteAddress) return request.socket.remoteAddress;
  if (configured) throw new Error("Trusted gateway did not supply a valid client IP");
  return "127.0.0.1";
}

const banlistSchema = z.array(z.string());

function isIpInBanlist(request: Request | NextApiRequest) {
  const IP = getIP(request);
  const rawBanListJson = process.env.IP_BANLIST || "[]";
  const banList = banlistSchema.parse(JSON.parse(rawBanListJson));
  if (banList.includes(IP)) {
    logger.warn(`Found banned IP: ${IP} in IP_BANLIST`);
    return true;
  }
  return false;
}

function isIpInBanListString(identifer: string) {
  const rawBanListJson = process.env.IP_BANLIST || "[]";
  const banList = banlistSchema.parse(JSON.parse(rawBanListJson));
  if (banList.includes(identifer)) {
    logger.warn(`Found banned IP: ${identifer} in IP_BANLIST`);
    return true;
  }
  return false;
}

export default getIP;
export { parseIpFromHeaders, isIpInBanlist, isIpInBanListString };
