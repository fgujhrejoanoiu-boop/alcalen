import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import process from "node:process";
import { prisma } from "@calcom/prisma";
import { chromium, type Page } from "@playwright/test";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import { runtimeEnv } from "../../../api/v2/src/modules/alcalen/alcalen-env";
import { resetSingleFeatureRouteHandlersForTests } from "../../../api/v2/src/modules/alcalen/alcalen-single-feature-runtime";
import { bookingTeam } from "../../components/alcalen/booking-team";

type Routes = Record<"GET" | "POST" | "PATCH" | "DELETE", (req: Request) => Promise<Response>>;
interface Scenario {
  slug: string;
  routes: Routes;
  panel: string;
  component: string;
  fields: Record<string, string>;
  submit: string;
  remove: string;
  result: string;
  edit?: string;
  checkout?: boolean;
}
async function setup() {
  if (!runtimeEnv.DATABASE_URL || runtimeEnv.DATABASE_URL !== runtimeEnv.ALCALEN_TEST_DATABASE_URL)
    throw Error("Select a disposable test database");
  vi.stubEnv("ALCALEN_SIGNING_SECRET", randomBytes(32).toString("hex"));
  resetSingleFeatureRouteHandlersForTests();
  const user = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid" } });
  const session = await prisma.session.create({
    data: { userId: user.id, sessionToken: randomUUID(), expires: new Date(Date.now() + 120000) },
  });
  const team = await prisma.team.create({ data: { name: "Local review" } });
  const member = await prisma.membership.create({
    data: { userId: user.id, teamId: team.id, accepted: true, role: "ADMIN" },
  });
  return { session, team, member };
}
async function prepareQuote(teamId: number) {
  const event = await prisma.eventType.create({
    data: { teamId, slug: randomUUID(), title: "Consultation", length: 30 },
  });
  const booking = await prisma.booking.create({
    data: {
      eventTypeId: event.id,
      title: "Quote",
      uid: randomUUID(),
      startTime: new Date(),
      endTime: new Date(Date.now() + 1800000),
    },
  });
  const externalId = "pi_" + randomBytes(12).toString("hex");
  await prisma.app.upsert({
    where: { slug: "stripe" },
    create: { slug: "stripe", dirName: "stripepayment", categories: ["payment"] },
    update: {},
  });
  await prisma.payment.create({
    data: {
      uid: randomUUID(),
      bookingId: booking.id,
      externalId,
      amount: 2400,
      fee: 0,
      success: false,
      refunded: false,
      data: { livemode: false },
      appId: "stripe",
      currency: "usd",
    },
  });
  return { "Booking UID": booking.uid, "Stripe payment intent ID": externalId };
}

// Run the actual React panel and route exports in isolation from the rest of the monorepo.
async function bundle(spec: Scenario) {
  const code = await build({
    write: false,
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    stdin: {
      loader: "tsx",
      resolveDir: process.cwd(),
      contents: `import {createRoot} from 'react-dom/client';
 import {${spec.component} as Panel} from "./${spec.panel}";
 createRoot(document.getElementById("root")).render(<Panel {...JSON.parse(document.getElementById("scope").textContent)}/>);`,
    },
  });
  return code.outputFiles[0].contents;
}
async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  spec: Scenario,
  js: Uint8Array,
  teamId: number,
  origin: string
) {
  const path = req.url;
  if (path === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    res.end(js);
    return;
  }
  if (path === "/alcalen/" + teamId + "/" + spec.slug) {
    const scope = await bookingTeam(req.headers.cookie ?? null, String(teamId));
    if (scope.state !== "granted") {
      res
        .writeHead(scope.state === "login" ? 401 : 403, { "content-type": "text/plain" })
        .end("Access denied");
      return;
    }
    res.setHeader("content-type", "text/html");
    res.end(
      `<!doctype html><div id="root"></div><script type="application/json" id="scope">${JSON.stringify(scope).replaceAll("<", "\\u003c")}</script><script src="/app.js"></script>`
    );
    return;
  }
  if (!path || path.split("?")[0] !== "/api/v2/alcalen/" + spec.slug) {
    res.writeHead(404).end();
    return;
  }
  const method = req.method;
  if (method !== "GET" && method !== "POST" && method !== "PATCH" && method !== "DELETE") {
    res.writeHead(405).end();
    return;
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers))
    if (typeof value === "string") headers.set(key, value);
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const response = await spec.routes[method](
    new Request(origin + path, {
      method,
      headers,
      body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined,
    })
  );
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  res.end(await response.text());
}
async function interact(page: Page, fields: Record<string, string>, spec: Scenario) {
  await page.getByText("No records yet for this team.").waitFor();
  for (const [label, value] of Object.entries(fields))
    await page.getByLabel(label, { exact: true }).fill(value);
  const click = async (name: string) => page.getByRole("button", { name, exact: true }).click();
  await click(spec.submit);
  await page.getByText(spec.result, { exact: false }).waitFor();
  await page.reload();
  await page.getByText(spec.result, { exact: false }).waitFor();
  if (spec.edit) {
    const concurrent = await page.context().newPage();
    try {
      await concurrent.goto(page.url());
      await concurrent.getByRole("button", { name: spec.edit, exact: true }).click();
      await concurrent.getByText("Updated record", { exact: false }).waitFor();
      await click(spec.edit);
      await page.getByText("Refresh before retrying.", { exact: false }).waitFor();
      await click("Refresh");
    } finally {
      await concurrent.close();
    }
  }
  await click(spec.remove);
  await click("Confirm removal");
  await page.getByText("No records yet for this team.").waitFor();
}
function testTeamWorkspace(spec: Scenario) {
  it(spec.slug + " uses the signed-in team, persists across refresh and denies revoked access", async () => {
    const { session, team, member } = await setup();
    const js = await bundle(spec);
    let origin = "";
    const failures: string[] = [];
    const server = createServer((req, res) => {
      serve(req, res, spec, js, team.id, origin).catch((error) => {
        failures.push(String(error));
        res.writeHead(500).end();
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing loopback listener");
    origin = "http://127.0.0.1:" + address.port;
    vi.stubEnv("NEXTAUTH_URL", origin);
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      browser = await chromium.launch({ executablePath: runtimeEnv.ALCALEN_TEST_CHROMIUM });
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.on("pageerror", (error) => failures.push(error.message));
      const url = origin + "/alcalen/" + team.id + "/" + spec.slug;
      expect((await page.goto(url))?.status()).toBe(401);
      await page.context().addCookies([
        {
          name: "alcalen.session-token",
          value: session.sessionToken,
          url: origin,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      expect((await page.goto(url))?.status()).toBe(200);
      const fields = spec.checkout ? { ...spec.fields, ...(await prepareQuote(team.id)) } : spec.fields;
      await interact(page, fields, spec);
      await prisma.membership.update({ where: { id: member.id }, data: { accepted: false } });
      await page.getByRole("button", { name: "Refresh" }).click();
      await page.getByText("Access denied.", { exact: false }).waitFor();
      expect((await page.reload())?.status()).toBe(403);
      expect(failures).toEqual([]);
    } finally {
      await browser?.close();
      server.close();
      resetSingleFeatureRouteHandlersForTests();
      vi.unstubAllEnvs();
      await prisma.$disconnect();
    }
  });
}
export { testTeamWorkspace };
