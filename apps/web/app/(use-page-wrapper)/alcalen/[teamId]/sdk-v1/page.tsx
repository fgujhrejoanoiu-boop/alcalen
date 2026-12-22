import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { bookingTeam } from "../../../../../components/alcalen/booking-team";
import { SdkV1CrudPanelWorkspace } from "../../../../../components/alcalen/SdkV1CrudPanel";

async function Page({ params }: { params: Promise<{ teamId: string }> }) {
  const { teamId } = await params;
  const scope = await bookingTeam((await headers()).get("cookie"), teamId);
  if (scope.state === "login") redirect("/auth/login");
  if (scope.state !== "granted") notFound();
  return <SdkV1CrudPanelWorkspace key={scope.teamId} teams={scope.teams} teamId={scope.teamId} />;
}
export default Page;
