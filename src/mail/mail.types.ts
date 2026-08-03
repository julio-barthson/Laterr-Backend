/**
 * The slice of the Mailjet Send API v3.1 contract this app actually uses.
 *
 * Hand-written rather than pulled from `node-mailjet`: the surface here is one
 * POST, and a local type keeps the request shape visible at the call site
 * instead of behind a client whose own types are looser than these.
 *
 * Reference: https://dev.mailjet.com/email/reference/send-emails/
 */

export interface MailjetContact {
  Email: string;
  Name?: string;
}

export interface MailjetAttachment {
  ContentType: string;
  Filename: string;
  /** Mailjet takes attachment bodies base64-encoded, never raw. */
  Base64Content: string;
}

export interface MailjetMessage {
  From: MailjetContact;
  To: MailjetContact[];
  ReplyTo?: MailjetContact;
  Subject: string;
  TextPart: string;
  HTMLPart: string;
  Attachments?: MailjetAttachment[];
  /** Arbitrary RFC 5322 headers. Used for List-Unsubscribe. */
  Headers?: Record<string, string>;
  /**
   * Groups sends in the Mailjet dashboard. Useful when diagnosing "did the
   * reset email go out?" without trawling every message in the account.
   */
  CustomCampaign?: string;
}

export interface MailjetSendRequest {
  Messages: MailjetMessage[];
}

export interface MailjetMessageResult {
  Status: string;
  Errors?: { ErrorMessage: string; ErrorCode: string }[];
  To?: { Email: string; MessageID: string; MessageUUID: string }[];
}

export interface MailjetSendResponse {
  Messages: MailjetMessageResult[];
}

/** What a template produces: everything needed to send, minus the recipient. */
export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  campaign: string;
}

/** A file to travel with the message — in practice, always a calendar invite. */
export interface EmailAttachment {
  filename: string;
  /**
   * Full MIME type including parameters. Calendar invites depend on this:
   * `text/calendar; method=REQUEST` is what makes Gmail and Outlook render
   * accept/decline inline instead of showing a file to download.
   */
  contentType: string;
  content: string;
}

export interface SendEmailInput extends RenderedEmail {
  to: string;
  toName?: string;
  /**
   * Overrides the default support Reply-To. Booking mail sets this to the
   * host's own address so an invitee can simply reply to them.
   */
  replyTo?: string;
  attachments?: EmailAttachment[];
  /**
   * Adds List-Unsubscribe headers so Gmail and Outlook show their own
   * unsubscribe control next to the sender.
   *
   * Set on unprompted outreach only. Putting it on a booking confirmation would
   * offer to switch off mail the recipient cannot do without, and Gmail treats
   * a header it considers inappropriate for transactional mail as a negative
   * reputation signal rather than a courtesy.
   */
  unsubscribeUrl?: string;
  /**
   * Whether a failed send should be retried.
   *
   * Off for the auth emails: `forgot-password` must take the same observable
   * time whether or not the account exists, and retrying inside the request
   * would make delivery outcome visible in the timing. On for booking mail,
   * where a silent drop means nobody ever learns the meeting exists.
   */
  retry?: boolean;
}
