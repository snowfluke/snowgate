// The pages a person sees in the browser while Gemini connects. Every value
// put into the HTML goes through escapeHtml.

const STYLE = `
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  body { margin: 0; padding: 48px 20px; line-height: 1.5; }
  main { max-width: 440px; margin: 0 auto; }
  h1 { font-size: 1.5rem; margin: 0 0 8px; }
  p { margin: 0 0 24px; overflow-wrap: anywhere; }
  .notice { font-weight: 600; }
  label { display: block; font-weight: 600; margin-bottom: 6px; }
  input { box-sizing: border-box; width: 100%; font-size: 16px; padding: 10px 12px; border: 1px solid #8a8a8a; border-radius: 6px; letter-spacing: 0.1em; }
  button { margin-top: 16px; min-width: 120px; font-size: 16px; padding: 10px 16px; border: 0; border-radius: 6px; background: #1a73e8; color: #fff; cursor: pointer; }
  @media (hover: hover) { button:hover { background: #1557b0; } }
`;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function approvalForm(opts: { requestId: string; notice?: string }): string {
  const notice = opts.notice ? `<p class="notice" role="alert">${escapeHtml(opts.notice)}</p>` : "";
  return page(
    "Approve Gemini's access",
    `<h1>Approve Gemini's access</h1>
<p>Enter the 8-digit code shown in the terminal where supergateway-gemini is running.</p>
<p class="notice">Approve only if this page opened right after you clicked Next in Gemini.</p>
${notice}
<form method="post" action="/approve">
  <input type="hidden" name="request_id" value="${escapeHtml(opts.requestId)}">
  <label for="code">Approval code</label>
  <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required autofocus>
  <button type="submit">Approve</button>
</form>`,
  );
}

export type ClosedReason = "expired" | "failed" | "too_many_pending" | "locked";

const CLOSED: Record<ClosedReason, { heading: string; message: string }> = {
  expired: {
    heading: "Request expired",
    message: "This request has expired, so start the connection again in Gemini.",
  },
  failed: {
    heading: "Request closed",
    message: "This request was closed after 5 wrong codes, so start the connection again in Gemini.",
  },
  too_many_pending: {
    heading: "Too many requests",
    message: "Too many requests are waiting for approval, so try again in 10 minutes.",
  },
  locked: {
    heading: "Approvals locked",
    message: "Approvals are locked after 20 wrong codes, so restart supergateway-gemini to try again.",
  },
};

export function closedPage(reason: ClosedReason): string {
  const { heading, message } = CLOSED[reason];
  return page(heading, `<h1>${escapeHtml(heading)}</h1>\n<p>${escapeHtml(message)}</p>`);
}

export function wrongCodeNotice(attemptsLeft: number): string {
  return `The code does not match. You have ${attemptsLeft} ${attemptsLeft === 1 ? "attempt" : "attempts"} left.`;
}
