"use client";

import { useEffect, useRef, useState } from "react";

import { recordEmailDraftOpened } from "@/app/actions/leads";

export function DraftOpenedRecorder({ leadId }: { leadId: string }) {
  const [message, setMessage] = useState("Opening this draft does not mark the lead emailed.");
  const recorded = useRef(false);

  useEffect(() => {
    if (recorded.current) return;
    recorded.current = true;
    let cancelled = false;
    void recordEmailDraftOpened(leadId).then((result) => {
      if (cancelled) return;
      setMessage(
        result.ok
          ? "Draft opened. Review and send it yourself. This lead is not marked emailed until the email is sent."
          : result.error,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [leadId]);

  return (
    <p role="status" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
      {message}
    </p>
  );
}
