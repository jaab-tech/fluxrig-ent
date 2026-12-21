import { useState, type ReactNode } from "react";

// copyText puts text on the clipboard. The Clipboard API needs a secure
// context, and Studio is often reached over plain HTTP on a private address,
// so without it a selected text area is copied instead.
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Refused, for example without focus: try the text area.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus();
  area.select();
  let ok: boolean;
  try {
    // execCommand is the only copy that works outside a secure context.
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

// CopyButton copies the text it is given now, and says whether it did.
export function CopyButton({
  name,
  text,
}: {
  name: string;
  text: () => string;
}) {
  const [said, setSaid] = useState<"" | "Copied" | "Not copied">("");
  return (
    <button
      type="button"
      className="btn btn-ghost btn-xs"
      aria-label={`Copy the ${name}`}
      title={`Copy the ${name} as it is shown`}
      onClick={() => {
        void copyText(text()).then((ok) => {
          setSaid(ok ? "Copied" : "Not copied");
          window.setTimeout(() => setSaid(""), 1500);
        });
      }}
    >
      <span aria-live="polite">{said || "Copy"}</span>
    </button>
  );
}

// A view is how a section shows its content: pretty, as a table or indented
// text, or plain, as one line that a tool reads back. text is what Copy takes.
export type View = { node?: ReactNode; text: string };

// Section is one part of a message, with a switch between its pretty and its
// plain view and a button that copies what is shown. A collapsible section
// starts closed; its summary says what it holds.
export function Section({
  title,
  pretty,
  plain,
  collapsible,
  summary,
  id,
  children,
}: {
  title: string;
  // id is the anchor of the section, for a link from another one.
  id?: string;
  pretty: View;
  plain: string;
  collapsible?: boolean;
  summary?: string;
  children?: ReactNode;
}) {
  const [isPretty, setPretty] = useState(true);
  const name = title.toLowerCase();
  const tools = (
    <div className="flex items-center gap-2 print:hidden">
      <label className="flex cursor-pointer items-center gap-1 text-xs text-base-content/70">
        <input
          type="checkbox"
          className="toggle toggle-xs"
          checked={isPretty}
          onChange={(e) => setPretty(e.target.checked)}
          aria-label={`Pretty print the ${name}`}
        />
        Pretty
      </label>
      <CopyButton name={name} text={() => (isPretty ? pretty.text : plain)} />
    </div>
  );
  const body = (
    <>
      {isPretty ? (
        // A table wider than the sheet scrolls on its own, and the page does not.
        pretty.node ? (
          <div className="overflow-x-auto print:overflow-visible">{pretty.node}</div>
        ) : (
          <pre
            aria-label={title}
            className="overflow-x-auto rounded bg-base-200 p-2 text-xs leading-5 print:overflow-visible print:break-all print:whitespace-pre-wrap"
          >
            {pretty.text}
          </pre>
        )
      ) : (
        <pre
          aria-label={`${title}, plain`}
          className="rounded bg-base-200 p-2 text-xs leading-5 break-all whitespace-pre-wrap"
        >
          {plain}
        </pre>
      )}
      {children}
    </>
  );
  if (collapsible) {
    return (
      <details id={id} className="group">
        <summary className={SUMMARY}>
          <Chevron />
          <h3 className="text-sm font-semibold">{title}</h3>
          {summary ? (
            <span className="text-xs text-base-content/70">{summary}</span>
          ) : null}
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          {tools}
          {body}
        </div>
      </details>
    );
  }
  return (
    <section id={id} className="flex scroll-mt-4 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {tools}
      </div>
      {body}
    </section>
  );
}

// A flex summary loses the marker of the browser, so a chevron says that the
// section folds, and turns when it is open. It sits in a details of the class
// group.
export const SUMMARY = '-mx-1 flex cursor-pointer items-center gap-2 rounded px-1 hover:bg-base-200';

export function Chevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="h-3 w-3 shrink-0 text-base-content/70 transition-transform group-open:rotate-90 motion-reduce:transition-none print:hidden"
    >
      <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
