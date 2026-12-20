"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Batch16AuthConfig,
  type Batch16StateRecord,
  createBatch16CrudClient,
} from "./AlcalenBatch16CrudClient";

interface AutonomousNlExecutionCrudPanelProps {
  auth: Batch16AuthConfig;
  fetchImpl?: typeof fetch;
}

const SLUG = "autonomous-nl-execution" as const;

function AutonomousNlExecutionCrudPanel(props: AutonomousNlExecutionCrudPanelProps): ReactElement {
  const client = useMemo(
    () => createBatch16CrudClient(props.auth, props.fetchImpl),
    [props.auth, props.fetchImpl]
  );
  const [items, setItems] = useState<Batch16StateRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [degradedMessage, setDegradedMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [successMessage, setSuccessMessage] = useState<string>("");
  const [personaRole, setPersonaRole] = useState<
    "revops_lead" | "recruiting_coord" | "consultant" | "clinic_ops" | "cs_vp"
  >("revops_lead");
  const [intent, setIntent] = useState<string>(
    "Route enterprise leads (>200 seats) to senior AEs in matching timezone and sync to CRM"
  );
  const [hitlApproved, setHitlApproved] = useState<boolean>(false);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    try {
      const res = await client.list(SLUG);
      setItems(res.items);
      setDegradedMessage(res.degradedActive ? res.degradedMessage || "Degraded mode active" : "");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load execution plans");
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.create(SLUG, {
        personaRole,
        naturalLanguageIntent: intent,
        mcpTools: ["configure_routing_form", "assign_round_robin_pool", "sync_booking_to_crm"],
        respectCalendarBusy: true,
        noDoubleBookingLock: true,
        maxReschedulesPerBooking: 3,
        currentRescheduleCount: 0,
        hitlApproved,
      });
      setSuccessMessage("Autonomous NL execution plan created with R38 guardrails.");
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to create execution plan");
    }
  };

  const handleApproveHitl = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.update(
        SLUG,
        record.id,
        { status: "EXECUTED", hitlApproved: true, expectedVersion: record.version },
        { expectedVersion: record.version }
      );
      setSuccessMessage(`HITL approved and executed ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to approve execution plan");
    }
  };

  const handleDelete = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.remove(SLUG, record.id, { expectedVersion: record.version });
      setSuccessMessage(`Rolled back and archived ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to archive execution plan");
    }
  };

  return (
    <section aria-label="R18-F80 Autonomous NL AI Execution" className="alcalen-crud-panel">
      <h2>R18-F80 Autonomous Natural-Language AI Execution</h2>
      <p>MCP tool orchestration with R38 double-booking locks, HITL gates, and 1-click rollback.</p>
      {degradedMessage && <div role="status">{degradedMessage}</div>}
      {errorMessage && <div role="alert">{errorMessage}</div>}
      {successMessage && <output>{successMessage}</output>}

      <form onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="f80-persona">Persona Role</label>
        <select
          id="f80-persona"
          onChange={(event) =>
            setPersonaRole(
              event.target.value as "revops_lead" | "recruiting_coord" | "consultant" | "clinic_ops" | "cs_vp"
            )
          }
          value={personaRole}>
          <option value="revops_lead">RevOps Lead</option>
          <option value="recruiting_coord">Recruiting Coordinator</option>
          <option value="consultant">Consultant</option>
          <option value="clinic_ops">Clinic Ops</option>
          <option value="cs_vp">CS VP</option>
        </select>

        <label htmlFor="f80-intent">Natural-Language Intent</label>
        <input
          id="f80-intent"
          onChange={(event) => setIntent(event.target.value)}
          type="text"
          value={intent}
        />

        <label htmlFor="f80-hitl">
          <input
            checked={hitlApproved}
            id="f80-hitl"
            onChange={(event) => setHitlApproved(event.target.checked)}
            type="checkbox"
          />
          Pre-approved HITL gate
        </label>

        <button type="submit">Compile & Queue Plan</button>
        <button onClick={() => void loadRecords()} type="button">
          Refresh
        </button>
      </form>

      {loading && <p>Loading execution plans...</p>}
      {!loading && items.length === 0 && <p>No autonomous NL execution plans yet.</p>}
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.name}</strong> — {item.status} (v{item.version})
              <button onClick={() => void handleApproveHitl(item)} type="button">
                Approve HITL
              </button>
              <button onClick={() => void handleDelete(item)} type="button">
                Rollback & Archive
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export { AutonomousNlExecutionCrudPanel };
export type { AutonomousNlExecutionCrudPanelProps };
