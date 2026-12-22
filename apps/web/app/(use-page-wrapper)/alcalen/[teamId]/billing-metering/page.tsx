import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { BillingMeteringCrudPanelWorkspace } from "../../../../../components/alcalen/BillingMeteringCrudPanel";
import { bookingTeam } from "../../../../../components/alcalen/booking-team";

async function Page({ params }: { params: Promise<{ teamId: string }> }) {
  const { teamId } = await params;
  const scope = await bookingTeam((await headers()).get("cookie"), teamId);
  if (scope.state === "login") redirect("/auth/login");
  if (scope.state !== "granted") notFound();
  return <BillingMeteringCrudPanelWorkspace key={scope.teamId} teams={scope.teams} teamId={scope.teamId} />;
}
export default Page;
