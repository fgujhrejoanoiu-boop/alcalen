import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { bookingTeam } from "../../../../../components/alcalen/booking-team";
import { PaymentGatedConsultationPanelWorkspace } from "../../../../../components/alcalen/PaymentGatedConsultationPanel";

async function Page({ params }: { params: Promise<{ teamId: string }> }) {
  const { teamId } = await params;
  const scope = await bookingTeam((await headers()).get("cookie"), teamId);
  if (scope.state === "login") redirect("/auth/login");
  if (scope.state !== "granted") notFound();
  return (
    <PaymentGatedConsultationPanelWorkspace key={scope.teamId} teams={scope.teams} teamId={scope.teamId} />
  );
}
export default Page;
