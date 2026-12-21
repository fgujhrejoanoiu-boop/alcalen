import { DELETE, POST } from "../../apps/web/app/api/v2/alcalen/multi-host/route";
import { verifyHostLease } from "./booking-hold-contract";

verifyHostLease(POST, (hostIds) => ({ panelName: "Team", hostIds, quorumRequired: 2 }), 2, DELETE);
