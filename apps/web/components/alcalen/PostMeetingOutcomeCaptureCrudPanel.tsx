"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type Batch16AuthConfig,
  type Batch16StateRecord,
  createBatch16CrudClient,
} from "./AlcalenBatch16CrudClient";

interface PostMeetingOutcomeCaptureCrudPanelProps {
  auth: Batch16AuthConfig;
  fetchImpl?: typeof fetch;
}

const SLUG = "post-meeting-outcome-capture" as const;

function PostMeetingOutcomeCaptureCrudPanel(props: PostMeetingOutcomeCaptureCrudPanelProps): ReactElement {
  const client = useMemo(
    () => createBatch16CrudClient(props.auth, props.fetchImpl),
    [props.auth, props.fetchImpl]
  );
  const [items, setItems] = useState<Batch16StateRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [degradedMessage, setDegradedMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [successMessage, setSuccessMessage] = useState<string>("");
  const [bookingId, setBookingId] = useState<string>("bkg-revops-101");
  const [r10RecapId, setR10RecapId] = useState<string>("r10-recap-202");
  const [r26DealId, setR26DealId] = useState<string>("r26-deal-303");
  const [disposition, setDisposition] = useState<
    "QUALIFIED" | "FOLLOW_UP" | "NO_SHOW" | "DISQUALIFIED" | "CLOSED_WON"
  >("QUALIFIED");

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    try {
      const res = await client.list(SLUG);
      setItems(res.items);
      setDegradedMessage(res.degradedActive ? res.degradedMessage || "Degraded mode active" : "");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load outcome captures");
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
        bookingId,
        r10RecapId,
        r26DealId,
        r04TranscriptAvailable: true,
        recordingConsentVerified: true,
        autoDispositionTag: disposition,
        autoLoggedRatePct: 88,
        crmWebhookUrl: "https://crm.alcalen.example/webhooks/r26-outcome",
      });
      setSuccessMessage("Post-meeting outcome synced to R26 CRM.");
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to capture outcome");
    }
  };

  const handleSyncCrm = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.update(
        SLUG,
        record.id,
        { status: "LOGGED", expectedVersion: record.version },
        { expectedVersion: record.version }
      );
      setSuccessMessage(`Synced outcome ${record.id} to CRM.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to update outcome");
    }
  };

  const handleDelete = async (record: Batch16StateRecord) => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await client.remove(SLUG, record.id, { expectedVersion: record.version });
      setSuccessMessage(`Archived outcome ${record.id}.`);
      await loadRecords();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to archive outcome");
    }
  };

  return (
    <section aria-label="R18-F77 Post-Meeting Outcome Capture" className="alcalen-crud-panel">
      <h2>R18-F77 Post-Meeting R10/R04 Outcome Capture</h2>
      <p>Consent-gated R10 recap linking to R26 CRM with R38 auto-disposition tags.</p>
      {degradedMessage && <div role="status">{degradedMessage}</div>}
      {errorMessage && <div role="alert">{errorMessage}</div>}
      {successMessage && <output>{successMessage}</output>}

      <form onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="f77-booking">Booking ID</label>
        <input
          id="f77-booking"
          onChange={(event) => setBookingId(event.target.value)}
          type="text"
          value={bookingId}
        />

        <label htmlFor="f77-recap">R10 Recap ID</label>
        <input
          id="f77-recap"
          onChange={(event) => setR10RecapId(event.target.value)}
          type="text"
          value={r10RecapId}
        />

        <label htmlFor="f77-deal">R26 CRM Deal ID</label>
        <input
          id="f77-deal"
          onChange={(event) => setR26DealId(event.target.value)}
          type="text"
          value={r26DealId}
        />

        <label htmlFor="f77-disposition">Auto-Disposition Tag</label>
        <select
          id="f77-disposition"
          onChange={(event) =>
            setDisposition(
              event.target.value as "QUALIFIED" | "FOLLOW_UP" | "NO_SHOW" | "DISQUALIFIED" | "CLOSED_WON"
            )
          }
          value={disposition}>
          <option value="QUALIFIED">Qualified</option>
          <option value="FOLLOW_UP">Follow Up</option>
          <option value="NO_SHOW">No-Show</option>
          <option value="DISQUALIFIED">Disqualified</option>
          <option value="CLOSED_WON">Closed Won</option>
        </select>

        <button type="submit">Capture Outcome</button>
        <button onClick={() => void loadRecords()} type="button">
          Refresh
        </button>
      </form>

      {loading && <p>Loading post-meeting outcomes...</p>}
      {!loading && items.length === 0 && <p>No post-meeting outcomes captured yet.</p>}
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.name}</strong> — {item.status} (v{item.version})
              <button onClick={() => void handleSyncCrm(item)} type="button">
                Sync CRM
              </button>
              <button onClick={() => void handleDelete(item)} type="button">
                Archive
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export { PostMeetingOutcomeCaptureCrudPanel };
export type { PostMeetingOutcomeCaptureCrudPanelProps };
