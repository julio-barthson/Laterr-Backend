/**
 * Shared chrome for every transactional email.
 *
 * Table-based layout with inline styles, which reads as a decade out of date
 * and is still correct: Outlook renders through Word's HTML engine, which has
 * no flexbox or grid, and Gmail strips <style> blocks from the head. Anything
 * more modern degrades to unstyled text in a meaningful share of inboxes.
 *
 * Deliberately matched to the marketing site's email design (see
 * `laterr_waitlist/lib/email-template.ts`) — same palette, same 600px card,
 * same logo lockup — so a booking confirmation and a launch announcement read
 * as coming from one company rather than two.
 */

/** Brand palette flattened to hex — email clients don't understand oklch(). */
const BRAND = '#008FDB';
const INK = '#101A35';
const BODY = '#434D62';
const MUTED = '#717A8C';
const BORDER = '#E3E9F2';
const CANVAS = '#EEF3F8';
const CARD = '#FFFFFF';
const TINT = '#F2F8FC';

/**
 * Accent for the card's top stripe and the eyebrow.
 *
 * Only the accent moves — buttons stay brand blue in every tone. A red button
 * on a failed-payment email reads as the dangerous action rather than the fix.
 */
const TONES = {
  brand: { accent: BRAND, tint: TINT, border: BORDER },
  positive: { accent: '#0E9F6E', tint: '#F0FBF6', border: '#CDEEE0' },
  attention: { accent: '#D97706', tint: '#FEF7EC', border: '#F5E1C0' },
  critical: { accent: '#DC2626', tint: '#FEF3F2', border: '#F6D5D2' },
} as const;

export type Tone = keyof typeof TONES;

/** Outfit and Inter aren't installed on anyone's mail client, so system stacks. */
const FONT =
  "'Segoe UI',-apple-system,BlinkMacSystemFont,Roboto,Helvetica,Arial,sans-serif";

const CONTAINER_WIDTH = 600;

/**
 * Absolute origin for image URLs.
 *
 * Read at call time, not at import: this module is imported while Nest is still
 * assembling the graph, before ConfigModule has loaded .env into process.env.
 *
 * A localhost FRONTEND_URL falls back to production. Images only load from
 * absolute public URLs, so in development the alternative is a broken box in
 * every preview — and the marketing site serves the identical assets.
 *
 * The `www` host is the canonical one: the apex 308-redirects to it, and image
 * proxies are less consistent about following redirects than browsers are.
 */
function siteUrl(): string {
  const configured = (process.env.FRONTEND_URL ?? '').replace(/\/+$/, '');

  if (!configured || /localhost|127\.0\.0\.1/.test(configured)) {
    return 'https://www.mylaterr.com';
  }

  return configured;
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

/**
 * The inbox preview line, padded so the client stops pulling body copy into it.
 *
 * Zero-width joiners are invisible but still count toward the snippet length,
 * which is what keeps "Someone asked to reset the password on the…" out of the
 * list view when the preheader is shorter than the client wants.
 */
function preheaderBlock(text: string): string {
  const padding = '&#847;&zwnj;&nbsp;'.repeat(80);

  return `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${escapeHtml(text)}${padding}</div>`;
}

/**
 * A primary call-to-action button.
 *
 * VML for Outlook, a padded anchor everywhere else — Word's engine drops the
 * padding on an inline-block, which collapses the button to bare blue text.
 * `url` must already be a safe absolute URL.
 */
export function button(url: string, label: string): string {
  const href = escapeHtml(url);
  const text = escapeHtml(label);

  return `
    <table role="presentation" class="btn-wrap" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 8px;">
      <tr>
        <td class="btn">
          <!--[if mso]>
          <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:48px;v-text-anchor:middle;width:240px;" arcsize="50%" stroke="f" fillcolor="${BRAND}">
            <w:anchorlock/>
            <center style="color:#ffffff;font-family:${FONT};font-size:15px;font-weight:600;">${text}</center>
          </v:roundrect>
          <![endif]-->
          <!--[if !mso]><!-- -->
          <a href="${href}" style="display:inline-block;padding:14px 30px;background-color:${BRAND};border-radius:999px;font-family:${FONT};font-size:15px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none;text-align:center;">${text}</a>
          <!--<![endif]-->
        </td>
      </tr>
    </table>`;
}

/** The quieter second action — an outlined pill, for when two choices compete. */
export function secondaryButton(url: string, label: string): string {
  return `
    <table role="presentation" class="btn-wrap" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 8px;">
      <tr>
        <td class="btn">
          <a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 26px;background-color:${CARD};border:1px solid ${BORDER};border-radius:999px;font-family:${FONT};font-size:14px;line-height:20px;font-weight:600;color:${INK};text-decoration:none;text-align:center;">${escapeHtml(label)}</a>
        </td>
      </tr>
    </table>`;
}

export function paragraph(html: string): string {
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:26px;color:${BODY};">${html}</p>`;
}

export function muted(html: string): string {
  return `<p style="margin:0 0 12px;font-family:${FONT};font-size:14px;line-height:22px;color:${MUTED};">${html}</p>`;
}

/** A section label above a block of related copy. */
export function subheading(text: string): string {
  return `<p style="margin:28px 0 12px;font-family:${FONT};font-size:17px;line-height:24px;font-weight:700;color:${INK};">${escapeHtml(text)}</p>`;
}

export function divider(): string {
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
      <tr><td style="height:1px;background-color:${BORDER};line-height:1px;font-size:0;">&nbsp;</td></tr>
    </table>`;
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
    <p style="margin:0 0 20px;font-family:${FONT};font-size:13px;line-height:20px;word-break:break-all;">
      <a href="${escapeHtml(url)}" style="color:${BRAND};">${escapeHtml(url)}</a>
    </p>`;
}

/**
 * The when/who/where panel.
 *
 * A table rather than stacked paragraphs because Outlook collapses the margins
 * between them, which turns the details into an unreadable run of text. Both
 * halves are escaped — every caller feeds this raw data, not composed HTML.
 */
export function details(
  rows: Array<[string, string]>,
  tone: Tone = 'brand',
): string {
  const palette = TONES[tone];

  const cells = rows
    .map(
      ([label, value], index) => `
        <tr>
          <td width="88" valign="top" style="padding:${index === 0 ? 0 : 10}px 16px 0 0;font-family:${FONT};font-size:13px;line-height:22px;color:${MUTED};white-space:nowrap;">${escapeHtml(label)}</td>
          <td valign="top" style="padding:${index === 0 ? 0 : 10}px 0 0;font-family:${FONT};font-size:15px;line-height:22px;font-weight:600;color:${INK};">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;background-color:${palette.tint};border:1px solid ${palette.border};border-radius:14px;">
      <tr>
        <td style="padding:20px 22px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${cells}
          </table>
        </td>
      </tr>
    </table>`;
}

/**
 * A tinted panel for the one thing the recipient must not miss.
 *
 * `body` is pre-escaped HTML, like `paragraph` — callouts carry composed copy
 * with emphasis in it, where `details` carries raw values.
 */
export function callout({
  eyebrow,
  title,
  body,
  tone = 'brand',
}: {
  eyebrow?: string;
  title: string;
  body?: string;
  tone?: Tone;
}): string {
  const palette = TONES[tone];

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;background-color:${palette.tint};border:1px solid ${palette.border};border-radius:14px;">
      <tr>
        <td style="padding:18px 22px;font-family:${FONT};">
          ${eyebrow ? `<div style="font-size:11px;line-height:16px;letter-spacing:1.1px;text-transform:uppercase;font-weight:700;color:${palette.accent};">${escapeHtml(eyebrow)}</div>` : ''}
          <div style="${eyebrow ? 'margin-top:6px;' : ''}font-size:16px;line-height:24px;font-weight:600;color:${INK};">${escapeHtml(title)}</div>
          ${body ? `<div style="margin-top:6px;font-size:14px;line-height:22px;color:${BODY};">${body}</div>` : ''}
        </td>
      </tr>
    </table>`;
}

/**
 * A value meant to be read off the screen and typed in — an invite code.
 *
 * `text-indent` offsets the letter-spacing, which is only applied *after* each
 * character: without it the trailing gap on the last letter shifts the whole
 * code visibly left of centre in its box.
 */
export function codeBlock(value: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;">
      <tr>
        <td align="center" style="padding:14px 26px;background-color:${TINT};border:1px solid ${BORDER};border-radius:12px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:22px;line-height:28px;font-weight:700;letter-spacing:0.18em;text-indent:0.18em;color:${INK};">${escapeHtml(value)}</td>
      </tr>
    </table>`;
}

export interface LayoutInput {
  /** Rendered into the <h1>. Escaped. */
  heading: string;
  /** Pre-escaped HTML for the message body — paragraphs, panels, the button. */
  bodyHtml: string;
  supportEmail?: string;
  /** The inbox preview line. Say something the subject does not. */
  preheader?: string;
  /** Small uppercase label above the heading — the message's category. */
  eyebrow?: string;
  /** Colours the accent stripe and the eyebrow. Defaults to brand blue. */
  tone?: Tone;
  /** Adds a visible unsubscribe line. Outreach only, never transactional mail. */
  unsubscribeUrl?: string;
}

export function layout({
  heading,
  bodyHtml,
  supportEmail,
  preheader,
  eyebrow,
  tone = 'brand',
  unsubscribeUrl,
}: LayoutInput): string {
  const site = siteUrl();
  const accent = TONES[tone].accent;

  const footerRow = (html: string): string => `
        <tr>
          <td align="center" style="padding:0 32px 8px;font-family:${FONT};font-size:12px;line-height:20px;color:${MUTED};">
            ${html}
          </td>
        </tr>`;

  const support = supportEmail
    ? ` Questions? Reply to this email or write to <a href="mailto:${escapeHtml(supportEmail)}" style="color:${MUTED};">${escapeHtml(supportEmail)}</a>.`
    : '';

  return `<!doctype html>
<html lang="en" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="x-apple-disable-message-reformatting" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
    <title>${escapeHtml(heading)}</title>
    <style>
      /* Gmail, Apple Mail and iOS honour these; Outlook ignores them harmlessly. */
      body { margin:0 !important; padding:0 !important; width:100% !important; }
      img { border:0; outline:none; text-decoration:none; -ms-interpolation-mode:bicubic; }
      table { border-collapse:collapse !important; }
      a { color:${BRAND}; }
      @media only screen and (max-width:620px) {
        .shell { width:100% !important; }
        .gutter { padding-left:24px !important; padding-right:24px !important; }
        .h1 { font-size:25px !important; line-height:33px !important; }
        /* Full-bleed buttons on a phone: a 44px-tall pill two thirds across the
           screen is a smaller target than the thumb aiming at it. */
        .btn-wrap { width:100% !important; }
        .btn a { display:block !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:${CANVAS};">
${preheader ? preheaderBlock(preheader) : ''}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${CANVAS};">
      <tr>
        <td align="center" style="padding:32px 12px;">
          <table role="presentation" class="shell" width="${CONTAINER_WIDTH}" cellpadding="0" cellspacing="0" border="0" style="width:${CONTAINER_WIDTH}px;max-width:${CONTAINER_WIDTH}px;">

            <tr>
              <td align="center" style="padding:0 0 24px;">
                <a href="${site}" style="text-decoration:none;">
                  <img src="${site}/assets/email/logo-lockup.png" width="132" height="39" alt="Laterr" style="display:block;width:132px;height:39px;" />
                </a>
              </td>
            </tr>

            <tr>
              <td style="background-color:${CARD};border:1px solid ${BORDER};border-radius:20px;overflow:hidden;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td height="4" bgcolor="${accent}" style="height:4px;line-height:4px;font-size:0;border-radius:19px 19px 0 0;">&nbsp;</td>
                  </tr>
                  <tr>
                    <td class="gutter" style="padding:34px 40px 36px;">
                      ${eyebrow ? `<div style="margin:0 0 10px;font-family:${FONT};font-size:12px;line-height:16px;letter-spacing:1.2px;text-transform:uppercase;font-weight:700;color:${accent};">${escapeHtml(eyebrow)}</div>` : ''}
                      <h1 class="h1" style="margin:0 0 20px;font-family:${FONT};font-size:28px;line-height:36px;font-weight:700;letter-spacing:-0.5px;color:${INK};">${escapeHtml(heading)}</h1>
                      ${bodyHtml}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td class="gutter" align="center" style="padding:24px 32px 8px;font-family:${FONT};font-size:12px;line-height:20px;color:${MUTED};">
                Sent by Laterr because someone used this address on mylaterr.com.${support}
              </td>
            </tr>
${unsubscribeUrl ? footerRow(`<a href="${escapeHtml(unsubscribeUrl)}" style="color:${MUTED};">Unsubscribe from these emails</a>`) : ''}
${footerRow(`<a href="${site}" style="color:${MUTED};text-decoration:none;">mylaterr.com</a>`)}
            <tr>
              <td align="center" style="padding:0 32px 8px;font-family:${FONT};font-size:12px;line-height:20px;color:${BRAND};">
                Your time deserves a better platform.
              </td>
            </tr>

          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
