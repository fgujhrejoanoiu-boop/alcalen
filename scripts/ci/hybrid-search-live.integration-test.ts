import { prisma } from "@calcom/prisma";
import { expect, it } from "vitest";
import { POST } from "../../apps/web/app/api/v2/alcalen/hybrid-search/bookings/route";
import { scope } from "./team-query";

it("returns current team bookings without guest data and removes cancelled or erased hits", async () => {
  const { send, booking, other, verify } = await scope("hybrid-search/bookings", POST);
  const a = await booking(),
    b = await booking(),
    foreign = await booking(other.id);
  const query = { query: "FOLLOW UP", limit: 1 };
  const res = await send(query);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  const { data } = await res.json();
  expect(data.hits.map((v: { uid: string }) => v.uid)).toEqual([b.uid]);
  expect(JSON.stringify(data)).not.toMatch(/private note|clinic/);
  const next = await (await send({ ...query, beforeId: data.next })).json();
  expect(next.data).toMatchObject({ hits: [{ uid: a.uid }], next: null });
  for (const term of ["%%", "__", "up%", foreign.uid])
    expect((await (await send({ query: term })).json()).data.hits).toEqual([]);
  await prisma.booking.update({ where: { id: a.id }, data: { status: "CANCELLED" } });
  await prisma.booking.delete({ where: { id: b.id } });
  expect((await (await send(query)).json()).data.hits).toEqual([]);
  await verify(query);
});
