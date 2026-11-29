// Portable Gmail API v1 send service (works in both Node/Express and Cloudflare Workers).
// Uses strictly the minimum https://www.googleapis.com/auth/gmail.send scope.
// Never persists OAuth access tokens server-side or logs sensitive message bodies.

export interface GmailAttachmentInput {
  fileName: string;
  mimeType: string;
  contentBase64: string;
}

export interface GmailSendRequest {
  accessToken: string;
  to: string;
  subject: string;
  body: string;
  attachment?: GmailAttachmentInput;
}

export interface GmailSendResult {
  sent: boolean;
  messageId?: string;
  threadId?: string;
  sentAt?: string;
  error?: string;
  reconnectRequired?: boolean;
  httpStatus?: number;
}

const EMAIL_PATTERN = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const MAX_ATTACHMENT_BASE64_LEN = 10 * 1024 * 1024; // ~7.5 MB binary PDF cap

export function sanitizeHeaderValue(value: string, maxLen = 300): string {
  return value.replace(/[\r\n]+/g, ' ').trim().slice(0, maxLen);
}

export function sanitizeAttachmentFilename(fileName: string): string {
  const clean = fileName
    .replace(/[\r\n"\\/:*?<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .trim()
    .slice(0, 140);
  if (!clean) return 'Resume.pdf';
  return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
}

export function isValidEmailAddress(email: string): boolean {
  const clean = email.trim();
  return clean.length >= 5 && clean.length <= 254 && EMAIL_PATTERN.test(clean);
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function encodeRfc2047Subject(subject: string): string {
  const sanitized = sanitizeHeaderValue(subject, 240);
  if (/^[\x20-\x7E]*$/.test(sanitized)) {
    return sanitized;
  }
  const b64 = bytesToBase64(new TextEncoder().encode(sanitized));
  return `=?UTF-8?B?${b64}?=`;
}

function wrapBase6476(b64: string): string {
  const normalized = b64.replace(/\s+/g, '');
  const lines: string[] = [];
  for (let i = 0; i < normalized.length; i += 76) {
    lines.push(normalized.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

export function validateGmailSendInput(input: {
  to: string;
  subject: string;
  body: string;
  attachment?: GmailAttachmentInput;
}): { valid: boolean; error?: string } {
  if (!isValidEmailAddress(input.to)) {
    return { valid: false, error: 'Please provide a valid recipient email address.' };
  }
  const subject = sanitizeHeaderValue(input.subject, 240);
  if (subject.length < 2) {
    return { valid: false, error: 'Email subject must be at least 2 characters.' };
  }
  const body = (input.body || '').trim();
  if (body.length < 15 || body.length > 15000) {
    return { valid: false, error: 'Email body must be between 15 and 15,000 characters.' };
  }
  if (input.attachment) {
    const cleanB64 = input.attachment.contentBase64.replace(/\s+/g, '');
    if (!cleanB64) {
      return { valid: false, error: 'Attached resume PDF is empty.' };
    }
    if (cleanB64.length > MAX_ATTACHMENT_BASE64_LEN) {
      return { valid: false, error: 'Attached resume PDF exceeds the 7 MB Gmail attachment limit.' };
    }
    if (input.attachment.mimeType !== 'application/pdf') {
      return { valid: false, error: 'Only PDF resume attachments are supported for HR outreach emails.' };
    }
    // Check base64 prefix for "%PDF" (JVBERi)
    if (!cleanB64.startsWith('JVBERi')) {
      return { valid: false, error: 'Resume attachment is not a valid PDF document.' };
    }
  }
  return { valid: true };
}

export function buildMimeEmail(params: {
  to: string;
  subject: string;
  body: string;
  attachment?: GmailAttachmentInput;
  boundary?: string;
}): { rawMime: string; rawBase64Url: string } {
  const safeTo = sanitizeHeaderValue(params.to, 254);
  const encodedSubject = encodeRfc2047Subject(params.subject);
  const normalizedBody = params.body.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');
  const bodyBase64 = wrapBase6476(bytesToBase64(new TextEncoder().encode(normalizedBody)));

  let rawMime: string;
  if (params.attachment) {
    const boundary = params.boundary || `applypilot_mime_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const safeFileName = sanitizeAttachmentFilename(params.attachment.fileName);
    const wrappedAttachment = wrapBase6476(params.attachment.contentBase64);

    rawMime = [
      `To: ${safeTo}`,
      `Subject: ${encodedSubject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      bodyBase64,
      '',
      `--${boundary}`,
      `Content-Type: application/pdf; name="${safeFileName}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeFileName}"`,
      '',
      wrappedAttachment,
      '',
      `--${boundary}--`,
      '',
    ].join('\r\n');
  } else {
    rawMime = [
      `To: ${safeTo}`,
      `Subject: ${encodedSubject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      bodyBase64,
      '',
    ].join('\r\n');
  }

  return {
    rawMime,
    rawBase64Url: toBase64Url(rawMime),
  };
}

export async function sendEmailViaGmailApi(
  req: GmailSendRequest,
  fetchImpl: typeof fetch = fetch
): Promise<GmailSendResult> {
  const token = (req.accessToken || '').trim();
  if (!token) {
    return {
      sent: false,
      reconnectRequired: true,
      httpStatus: 401,
      error: 'Gmail is not connected or your Gmail session expired. Click Connect Gmail to grant send permission.',
    };
  }

  const validation = validateGmailSendInput(req);
  if (!validation.valid) {
    return {
      sent: false,
      httpStatus: 400,
      error: validation.error,
    };
  }

  const { rawBase64Url } = buildMimeEmail({
    to: req.to,
    subject: req.subject,
    body: req.body,
    attachment: req.attachment,
  });

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    const resp = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ raw: rawBase64Url }),
    });
    clearTimeout(timeout);

    const payload = (await resp.json().catch(() => ({}))) as {
      id?: string;
      threadId?: string;
      error?: { code?: number; message?: string; status?: string };
    };

    if (!resp.ok) {
      const apiMsg = payload.error?.message || `Gmail API returned HTTP ${resp.status}.`;
      const isAuthIssue = resp.status === 401 || resp.status === 403;
      return {
        sent: false,
        httpStatus: resp.status,
        reconnectRequired: isAuthIssue,
        error: isAuthIssue
          ? `Gmail permission expired or missing (${apiMsg}). Please reconnect Gmail and grant send access.`
          : `Gmail could not send the email: ${apiMsg}`,
      };
    }

    if (!payload.id) {
      return {
        sent: false,
        httpStatus: 502,
        error: 'Gmail API responded without a confirmed message ID. Please verify in your Sent folder before retrying.',
      };
    }

    return {
      sent: true,
      messageId: payload.id,
      threadId: payload.threadId || '',
      sentAt: new Date().toISOString(),
      httpStatus: 200,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error reaching Gmail API.';
    return {
      sent: false,
      httpStatus: 502,
      error: `Failed to reach Gmail API: ${message}`,
    };
  }
}
