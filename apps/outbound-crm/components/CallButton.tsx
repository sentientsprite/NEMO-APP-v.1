"use client";

import { useEffect, useState } from "react";

import { dialableNumber, googleVoiceHref, isMobileDevice, telHref } from "@/lib/phone";

type Props = {
  phone: string;
  phoneNormalized: string;
  /** Guess from the request's user agent, so the first render is usually right. */
  initialMobile: boolean;
  compact?: boolean;
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.appendChild(box);
    box.select();
    box.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    box.remove();
    return ok;
  }
}

export function CallButton({ phone, phoneNormalized, initialMobile, compact }: Props) {
  const [mobile, setMobile] = useState(initialMobile);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    setMobile(isMobileDevice(navigator.userAgent, navigator.maxTouchPoints));
  }, []);

  useEffect(() => {
    if (copy !== "copied") return;
    const t = setTimeout(() => setCopy("idle"), 2500);
    return () => clearTimeout(t);
  }, [copy]);

  const number = dialableNumber(phoneNormalized) ?? phone;

  return (
    <div className={compact ? "flex flex-col gap-2" : "space-y-2"}>
      <div className={compact ? "flex flex-col gap-2" : "flex flex-col gap-2 sm:flex-row sm:flex-wrap"}>
        <a
          href={mobile ? telHref(number) : googleVoiceHref(number)}
          {...(mobile ? {} : { target: "_blank", rel: "noopener noreferrer" })}
          className={
            compact
              ? "flex min-h-[44px] items-center justify-center rounded-xl bg-emerald-600 px-4 py-2 text-center text-sm font-bold text-white"
              : "flex min-h-[52px] items-center justify-center rounded-xl bg-emerald-600 px-6 py-3 text-center text-lg font-bold text-white"
          }
        >
          {compact ? "Call" : `Call ${phone}`}
        </a>
        {compact && mobile ? null : (
          <button
            type="button"
            onClick={async () => setCopy((await copyText(number)) ? "copied" : "failed")}
            aria-label={copy === "copied" ? "Number copied" : `Copy number ${phone}`}
            className={`min-h-[44px] rounded-xl bg-white px-4 py-2 text-sm font-semibold text-slate-900 ring-1 ring-slate-300 ${compact ? "" : "sm:min-h-[52px]"}`}
          >
            <span aria-live="polite">{copy === "copied" ? "Copied" : "Copy number"}</span>
          </button>
        )}
      </div>
      {copy === "failed" ? (
        <input
          readOnly
          autoFocus
          aria-label="Phone number to copy"
          value={number}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full max-w-[12rem] rounded-lg border border-slate-300 px-2 py-2 font-mono text-base"
        />
      ) : null}
      {!mobile && !compact ? (
        <p className="text-sm text-slate-600">
          Opens Google Voice in a new tab. If the number doesn&apos;t fill in, copy it and paste it there.
        </p>
      ) : null}
    </div>
  );
}
