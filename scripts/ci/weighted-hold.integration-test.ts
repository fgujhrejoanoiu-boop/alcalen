import { DELETE, POST } from "../../apps/web/app/api/v2/alcalen/weighted/route";
import { verifyHostLease } from "./booking-hold-contract";

verifyHostLease(
  POST,
  (ids) => ({ poolName: "Inbound", hosts: ids.map((hostId) => ({ hostId, weight: 1, slaResponseMs: 50 })) }),
  1,
  DELETE
);
