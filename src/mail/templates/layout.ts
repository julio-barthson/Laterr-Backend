/**
 * Shared chrome for every transactional email.
 *
 * Table-based layout with inline styles, which reads as a decade out of date
 * and is still correct: Outlook renders through Word's HTML engine, which has
 * no flexbox or grid, and Gmail strips <style> blocks from the head. Anything
 * more modern degrades to unstyled text in a meaningful share of inboxes.
 */

/** Brand primary, matching `--primary` in the app's globals.css. */
const BRAND = '#008FDB';
const INK = '#242b33';
const MUTED = '#6b7683';
const BORDER = '#e4e8ec';
const CANVAS = '#f5f7f9';

export interface LayoutInput {
  /** Rendered into the <h1>. Escaped. */
  heading: string;
  /** Pre-escaped HTML for the message body — paragraphs, lists, the button. */
  bodyHtml: string;
  supportEmail?: string;
}

/**
 * HTML-escape a value destined for an email body.
 *
 * Every interpolation below goes through this. Display names and email
 * addresses are user-controlled, and an unescaped one is an HTML injection into
 * a message the recipient has every reason to trust.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A primary call-to-action button. `url` must already be a safe absolute URL. */
export function button(url: string, label: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0;">
      <tr>
        <td align="center" bgcolor="${BRAND}" style="border-radius:8px;">
          <a href="${escapeHtml(url)}"
             style="display:inline-block;padding:13px 28px;font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
            ${escapeHtml(label)}
          </a>
        </td>
      </tr>
    </table>`;
}

export function paragraph(html: string): string {
  return `<p style="margin:0 0 16px;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${INK};">${html}</p>`;
}

export function muted(html: string): string {
  return `<p style="margin:0 0 12px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.6;color:${MUTED};">${html}</p>`;
}

/**
 * The raw link, repeated below the button.
 *
 * Not redundancy for its own sake: a meaningful number of clients render the
 * button as plain text or block the link, and a reset email with no usable URL
 * strands exactly the user who is already locked out.
 */
export function fallbackLink(url: string): string {
  return `
    ${muted('If the button does not work, paste this into your browser:')}
    <p style="margin:0 0 20px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;word-break:break-all;">
      <a href="${escapeHtml(url)}" style="color:${BRAND};">${escapeHtml(url)}</a>
    </p>`;
}

export function layout({
  heading,
  bodyHtml,
  supportEmail,
}: LayoutInput): string {
  const support = supportEmail
    ? `<br />Questions? Reply to this email or write to <a href="mailto:${escapeHtml(supportEmail)}" style="color:${MUTED};">${escapeHtml(supportEmail)}</a>.`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(heading)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:${CANVAS};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${CANVAS};padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid ${BORDER};border-radius:14px;">
            <tr>
              <td style="padding:32px 32px 8px;">
                <span style="font-family:Helvetica,Arial,sans-serif;font-size:19px;font-weight:700;color:${BRAND};letter-spacing:-0.02em;">Laterr</span>
              </td>
            </tr>
            <tr>
              <td style="padding:8px 32px 32px;">
                <h1 style="margin:0 0 20px;font-family:Helvetica,Arial,sans-serif;font-size:22px;line-height:1.3;font-weight:700;color:${INK};">${escapeHtml(heading)}</h1>
                ${bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:20px 32px 28px;border-top:1px solid ${BORDER};">
                <p style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:${MUTED};">
                  Sent by Laterr because someone used this address on mylaterr.com.${support}
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
