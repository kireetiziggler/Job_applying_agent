import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Mail,
  Send,
  RefreshCw,
  Copy,
  Check,
  Paperclip,
  Eye,
  ExternalLink,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  Unlink,
  Download,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { apiJson } from '../lib/apiClient.ts';
import {
  clearInMemoryGmailSession,
  connectGmailSendWithPopup,
  getInMemoryGmailSession,
  getInMemoryGmailToken,
  GMAIL_SEND_SCOPE,
} from '../lib/gmailAuth.ts';
import {
  recordHrEmailHistory,
  saveGmailConnectionMetadata,
} from '../lib/firestoreRepo.ts';
import {
  buildStructuredResumeLines,
  fileToBase64,
  generateResumePdfBytes,
  uint8ArrayToBase64Client,
} from '../lib/resumePdf.ts';
import type {
  DirectJobResult,
  ExtractedResumeData,
  ResumeRecord,
} from '../../shared/types.ts';

interface HrEmailComposerModalProps {
  job: DirectJobResult | null;
  uploadedPdfFile: File | null;
  selectedResume: ResumeRecord | null;
  editedResumeData: Partial<ExtractedResumeData>;
  onClose: () => void;
}

const EMAIL_VALID_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function HrEmailComposerModal({
  job,
  uploadedPdfFile,
  selectedResume,
  editedResumeData,
  onClose,
}: HrEmailComposerModalProps) {
  const {
    firebaseUser,
    profile,
    emailHistory,
    gmailConnection,
    notify,
  } = useApp();

  const [recipientEmail, setRecipientEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tone, setTone] = useState<'concise' | 'warm' | 'direct'>('concise');
  const [attachResume, setAttachResume] = useState(true);

  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState('');
  const [copiedField, setCopiedField] = useState<'email' | 'recipient' | null>(null);

  const [gmailSession, setGmailSession] = useState(() => getInMemoryGmailSession());
  const [isConnectingGmail, setIsConnectingGmail] = useState(false);
  const [gmailError, setGmailError] = useState('');

  const [showConfirmSend, setShowConfirmSend] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sentConfirmation, setSentConfirmation] = useState<{
    messageId: string;
    sentAt: string;
    recipient: string;
  } | null>(null);

  // Resume PDF attachment preparation & preview
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [pdfAsset, setPdfAsset] = useState<{
    fileName: string;
    sizeBytes: number;
    base64: string;
    previewUrl: string;
    sourceLabel: string;
  } | null>(null);

  // Prepare real PDF bytes (either uploaded PDF or standards-compliant PDF generated from verified resume)
  useEffect(() => {
    if (!job) return;
    let active = true;
    let objectUrl = '';

    void (async () => {
      try {
        if (
          uploadedPdfFile &&
          (uploadedPdfFile.type === 'application/pdf' ||
            uploadedPdfFile.name.toLowerCase().endsWith('.pdf'))
        ) {
          const base64 = await fileToBase64(uploadedPdfFile);
          objectUrl = URL.createObjectURL(uploadedPdfFile);
          if (!active) return;
          setPdfAsset({
            fileName: uploadedPdfFile.name,
            sizeBytes: uploadedPdfFile.size,
            base64,
            previewUrl: objectUrl,
            sourceLabel: 'Original uploaded PDF',
          });
          return;
        }

        const lines = buildStructuredResumeLines({
          resume: selectedResume,
          extracted: editedResumeData,
          profile,
        });
        const pdfBytes = generateResumePdfBytes(lines);
        const safeCandidateName = (editedResumeData.fullName || profile?.fullName || 'Candidate')
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .replace(/^_|_$/g, '');
        const fileName = `${safeCandidateName || 'Candidate'}_Resume.pdf`;
        const blob = new Blob([pdfBytes.slice()], { type: 'application/pdf' });
        objectUrl = URL.createObjectURL(blob);
        if (!active) return;
        setPdfAsset({
          fileName,
          sizeBytes: pdfBytes.byteLength,
          base64: uint8ArrayToBase64Client(pdfBytes),
          previewUrl: objectUrl,
          sourceLabel: selectedResume
            ? `Generated PDF from "${selectedResume.label || selectedResume.fileName}"`
            : 'Generated PDF from verified profile',
        });
      } catch {
        if (active) setPdfAsset(null);
      }
    })();

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [editedResumeData, job, profile, selectedResume, uploadedPdfFile]);

  const generateDraft = async (targetJob: DirectJobResult, targetTone: 'concise' | 'warm' | 'direct') => {
    setIsGenerating(true);
    setGenerateError('');
    try {
      const candidateSkills = Array.from(
        new Set([
          ...(editedResumeData.technicalSkills || []),
          ...(editedResumeData.automationTestingSkills || []),
          ...(editedResumeData.programmingLanguages || []),
          ...(editedResumeData.frameworks || []),
          ...(editedResumeData.toolsAndTechnologies || []),
        ])
      ).slice(0, 20);

      const highlights = (editedResumeData.employmentHistory || [])
        .flatMap((e) => e.highlights || [])
        .slice(0, 4);

      const draft = await apiJson<{ subject: string; body: string; wordCount: number }>(
        '/api/direct-jobs/generate-email',
        {
          method: 'POST',
          body: {
            job: {
              title: targetJob.title,
              company: targetJob.company,
              location: targetJob.location,
              description: targetJob.description,
              matchedSkills: targetJob.matchedSkills,
            },
            candidate: {
              fullName: editedResumeData.fullName || profile?.fullName || firebaseUser?.displayName || 'Candidate',
              email: editedResumeData.email || profile?.email || firebaseUser?.email || '',
              phone: editedResumeData.phone || profile?.mobile || '',
              currentDesignation:
                profile?.currentDesignation ||
                editedResumeData.employmentHistory?.find((e) => e.isCurrent)?.jobTitle ||
                '',
              totalExperienceYears:
                editedResumeData.totalYearsOfExperience ?? profile?.totalExperienceYears ?? null,
              currentLocation: editedResumeData.currentLocation || profile?.currentCity || '',
              skills: candidateSkills,
              relevantHighlights: highlights,
              linkedinUrl: profile?.linkedinUrl || '',
            },
            tone: targetTone,
          },
        }
      );

      setSubject(draft.subject);
      setBody(draft.body);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not generate AI email draft.';
      setGenerateError(msg);
      // Provide an honest, non-fabricated starter template if Gemini is temporarily unavailable
      const name = editedResumeData.fullName || profile?.fullName || firebaseUser?.displayName || 'Candidate';
      const email = editedResumeData.email || profile?.email || firebaseUser?.email || '';
      const phone = editedResumeData.phone || profile?.mobile || '';
      const matched = targetJob.matchedSkills.slice(0, 3).join(', ');
      setSubject(`Application for ${targetJob.title} – ${name}`);
      setBody(
        `Hi Hiring Team at ${targetJob.company},\n\nI came across the ${targetJob.title} opening (${targetJob.location}) and wanted to share my profile directly.${
          matched ? ` My recent experience aligns well with ${matched}.` : ''
        }\n\nI have attached my resume for your review and would welcome a brief conversation if my background fits what your team is looking for.\n\nBest regards,\n${name}${
          email ? `\n${email}` : ''
        }${phone ? `\n${phone}` : ''}`
      );
    } finally {
      setIsGenerating(false);
    }
  };

  useEffect(() => {
    if (!job) return;
    setRecipientEmail(job.hrEmailVerified && job.hrEmail ? job.hrEmail : '');
    setSentConfirmation(null);
    setSendError('');
    setGmailError('');
    setShowConfirmSend(false);
    setPdfPreviewOpen(false);
    setGmailSession(getInMemoryGmailSession());
    void generateDraft(job, tone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  const wordCount = useMemo(
    () => body.trim().split(/\s+/).filter(Boolean).length,
    [body]
  );

  const duplicateSentRecord = useMemo(() => {
    if (!job || !recipientEmail.trim()) return null;
    const normTo = recipientEmail.trim().toLowerCase();
    return (
      emailHistory.find(
        (h) =>
          h.status === 'sent' &&
          h.recipientEmail.toLowerCase() === normTo &&
          (h.jobId === job.id ||
            (h.company.toLowerCase() === job.company.toLowerCase() &&
              h.jobTitle.toLowerCase() === job.title.toLowerCase()))
      ) || null
    );
  }, [emailHistory, job, recipientEmail]);

  if (!job) return null;

  const handleConnectGmail = async () => {
    if (!firebaseUser) return;
    setIsConnectingGmail(true);
    setGmailError('');
    setSendError('');
    try {
      const info = await connectGmailSendWithPopup();
      setGmailSession(getInMemoryGmailSession());
      await saveGmailConnectionMetadata(firebaseUser.uid, {
        connected: true,
        gmailAddress: info.gmailAddress,
        scopeGranted: info.scopeGranted,
        status: 'connected',
        connectedAt: info.connectedAt,
        lastVerifiedAt: info.connectedAt,
        lastSendAt: gmailConnection?.lastSendAt || '',
      });
      notify('success', `Gmail connected (${info.gmailAddress}) with send-only permission.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to connect Gmail.';
      setGmailError(msg);
      notify('error', msg);
    } finally {
      setIsConnectingGmail(false);
    }
  };

  const handleDisconnectGmail = async () => {
    clearInMemoryGmailSession();
    setGmailSession(getInMemoryGmailSession());
    if (firebaseUser) {
      await saveGmailConnectionMetadata(firebaseUser.uid, {
        connected: false,
        gmailAddress: '',
        scopeGranted: '',
        status: 'disconnected',
        connectedAt: '',
        lastVerifiedAt: '',
        lastSendAt: gmailConnection?.lastSendAt || '',
      }).catch(() => {});
    }
    notify('info', 'Gmail disconnected. Access token cleared from memory.');
  };

  const handleCopy = async (kind: 'email' | 'recipient') => {
    const text =
      kind === 'recipient'
        ? recipientEmail.trim()
        : `To: ${recipientEmail.trim() || '(HR email not publicly available)'}\nSubject: ${subject.trim()}\n\n${body.trim()}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(kind);
      setTimeout(() => setCopiedField(null), 2000);
      notify('success', kind === 'recipient' ? 'Recipient copied.' : 'Email content copied.');
    } catch {
      notify('error', 'Clipboard copy failed.');
    }
  };

  const canOpenConfirm =
    !isSending &&
    !isGenerating &&
    EMAIL_VALID_RE.test(recipientEmail.trim()) &&
    subject.trim().length >= 2 &&
    body.trim().length >= 15 &&
    gmailSession.connected;

  const handleConfirmedSend = async () => {
    if (!firebaseUser || isSending) return;
    const token = getInMemoryGmailToken();
    if (!token) {
      setShowConfirmSend(false);
      setGmailSession(getInMemoryGmailSession());
      setGmailError('Your Gmail session expired. Please reconnect Gmail to send.');
      return;
    }

    setIsSending(true);
    setSendError('');
    try {
      const attachment =
        attachResume && pdfAsset
          ? {
              fileName: pdfAsset.fileName,
              mimeType: 'application/pdf',
              contentBase64: pdfAsset.base64,
            }
          : undefined;

      const resp = await apiJson<{
        sent: boolean;
        messageId?: string;
        threadId?: string;
        sentAt?: string;
        error?: string;
        reconnectRequired?: boolean;
      }>('/api/gmail/send', {
        method: 'POST',
        headers: {
          'X-Gmail-Access-Token': token,
        },
        body: {
          to: recipientEmail.trim(),
          subject: subject.trim(),
          body: body.trim(),
          attachment,
        },
      });

      if (!resp.sent || !resp.messageId) {
        throw new Error(resp.error || 'Gmail did not confirm message delivery.');
      }

      const sentAt = resp.sentAt || new Date().toISOString();
      await recordHrEmailHistory(firebaseUser.uid, {
        jobId: job.id,
        company: job.company,
        jobTitle: job.title,
        recipientEmail: recipientEmail.trim(),
        senderEmail: gmailSession.gmailAddress || firebaseUser.email || '',
        subject: subject.trim(),
        bodyPreview: body.trim().slice(0, 1800),
        attachmentFileName: attachment?.fileName || '',
        attachmentIncluded: Boolean(attachment),
        status: 'sent',
        gmailMessageId: resp.messageId,
        gmailThreadId: resp.threadId || '',
        errorMessage: '',
        sentAt,
      });

      await saveGmailConnectionMetadata(firebaseUser.uid, {
        connected: true,
        gmailAddress: gmailSession.gmailAddress || firebaseUser.email || '',
        scopeGranted: GMAIL_SEND_SCOPE,
        status: 'connected',
        connectedAt: gmailConnection?.connectedAt || sentAt,
        lastVerifiedAt: sentAt,
        lastSendAt: sentAt,
      }).catch(() => {});

      setSentConfirmation({
        messageId: resp.messageId,
        sentAt,
        recipient: recipientEmail.trim(),
      });
      setShowConfirmSend(false);
      notify('success', 'Email sent successfully!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send email via Gmail.';
      setSendError(msg);
      setShowConfirmSend(false);

      if (msg.toLowerCase().includes('reconnect') || msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('expired')) {
        clearInMemoryGmailSession();
        setGmailSession(getInMemoryGmailSession());
        await saveGmailConnectionMetadata(firebaseUser.uid, {
          connected: false,
          gmailAddress: gmailConnection?.gmailAddress || '',
          scopeGranted: '',
          status: 'needs_reconnect',
          connectedAt: gmailConnection?.connectedAt || '',
          lastVerifiedAt: '',
          lastSendAt: gmailConnection?.lastSendAt || '',
        }).catch(() => {});
      }

      await recordHrEmailHistory(firebaseUser.uid, {
        jobId: job.id,
        company: job.company,
        jobTitle: job.title,
        recipientEmail: recipientEmail.trim(),
        senderEmail: gmailSession.gmailAddress || firebaseUser.email || '',
        subject: subject.trim(),
        bodyPreview: body.trim().slice(0, 1800),
        attachmentFileName: attachResume && pdfAsset ? pdfAsset.fileName : '',
        attachmentIncluded: Boolean(attachResume && pdfAsset),
        status: 'failed',
        gmailMessageId: '',
        gmailThreadId: '',
        errorMessage: msg.slice(0, 900),
        sentAt: new Date().toISOString(),
      }).catch(() => {});

      notify('error', msg);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
      <div
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Email HR for ${job.title} at ${job.company}`}
        className="relative w-full sm:max-w-2xl max-h-[94vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden shadow-xl"
      >
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Mail className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              <span>Ready-to-Send HR Outreach</span>
              <span aria-hidden="true">·</span>
              <span className="truncate font-medium text-slate-700 dark:text-slate-200">{job.company}</span>
            </div>
            <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate mt-0.5">
              {job.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close email composer"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          {/* Gmail Connection Status Strip */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                {gmailSession.connected ? (
                  <span className="truncate">Connected Gmail: {gmailSession.gmailAddress}</span>
                ) : gmailConnection?.status === 'needs_reconnect' ? (
                  <span className="text-amber-700 dark:text-amber-400">Gmail session expired — reconnect required</span>
                ) : (
                  <span>Connect Gmail to send directly</span>
                )}
              </div>
              <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                Uses send-only permission (<span className="font-mono">gmail.send</span>). ApplyPilot AI cannot read your inbox and keeps tokens only in active browser memory.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {gmailSession.connected ? (
                <>
                  <button
                    type="button"
                    onClick={handleConnectGmail}
                    disabled={isConnectingGmail}
                    className="min-h-[40px] px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-white dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    Reconnect
                  </button>
                  <button
                    type="button"
                    onClick={handleDisconnectGmail}
                    className="min-h-[40px] px-3 py-1.5 inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/60 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer whitespace-nowrap"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>Disconnect</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectGmail}
                  disabled={isConnectingGmail}
                  className="min-h-[44px] px-4 py-2 inline-flex items-center gap-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {isConnectingGmail ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                  <span>{gmailConnection?.status === 'needs_reconnect' ? 'Reconnect Gmail' : 'Connect Gmail'}</span>
                </button>
              )}
            </div>
          </div>

          {gmailError && (
            <div className="p-3 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
              {gmailError}
            </div>
          )}

          {/* Confirmed Send Banner (ONLY shown after real Gmail API messageId confirmation) */}
          {sentConfirmation && (
            <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 space-y-1.5 text-xs text-emerald-900 dark:text-emerald-200">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>Email sent successfully!</span>
              </div>
              <p>
                Delivered via Gmail to <strong>{sentConfirmation.recipient}</strong> · Message ID:{' '}
                <span className="font-mono">{sentConfirmation.messageId}</span>
              </p>
            </div>
          )}

          {/* Missing Public HR Email Honest Notice */}
          {!job.hrEmailVerified && (
            <div className="p-3.5 rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 space-y-2 text-xs">
              <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <div className="space-y-1">
                  <div className="font-semibold">HR email not publicly available.</div>
                  <p className="leading-relaxed">
                    No recruiter address was published in this job posting, and ApplyPilot AI never guesses addresses like{' '}
                    <span className="font-mono">hr@company.com</span>. You can apply via the direct link below or enter a verified recruiter email manually if you have one.
                  </p>
                </div>
              </div>
              <a
                href={job.directApplicationUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-400 hover:underline"
              >
                <span>Open Direct Application Link</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          )}

          {/* Duplicate Send Guard Warning */}
          {duplicateSentRecord && !sentConfirmation && (
            <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                You already sent an email to <strong>{duplicateSentRecord.recipientEmail}</strong> for this role on{' '}
                {new Date(duplicateSentRecord.sentAt).toLocaleString('en-IN')} (ID:{' '}
                <span className="font-mono">{duplicateSentRecord.gmailMessageId}</span>). Review carefully before sending again.
              </span>
            </div>
          )}

          {/* Recipient Field */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="hr-to-email" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                To (HR / Recruiter Email)
              </label>
              {recipientEmail.trim() && (
                <button
                  type="button"
                  onClick={() => void handleCopy('recipient')}
                  className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {copiedField === 'recipient' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedField === 'recipient' ? 'Copied' : 'Copy Recipient'}</span>
                </button>
              )}
            </div>
            <input
              id="hr-to-email"
              type="email"
              value={recipientEmail}
              onChange={(e) => setRecipientEmail(e.target.value)}
              placeholder="Enter verified recruiter email (e.g., recruiter@company.com)"
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {job.hrEmailVerified && job.hrEmailSource && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                Verified from posting: {job.hrEmailSource}
              </p>
            )}
          </div>

          {/* Subject Field */}
          <div className="space-y-1.5">
            <label htmlFor="hr-subject" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Subject
            </label>
            <input
              id="hr-subject"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Application for ..."
              className="w-full min-h-[44px] px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Body Field + Tone + Regenerate */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="hr-body" className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Email Body{' '}
                <span className="font-mono font-normal tabular-nums text-slate-500 dark:text-slate-400">
                  ({wordCount} words · target 80–130)
                </span>
              </label>

              <div className="flex items-center gap-2">
                <select
                  aria-label="Email tone"
                  value={tone}
                  onChange={(e) => {
                    const nextTone = e.target.value as 'concise' | 'warm' | 'direct';
                    setTone(nextTone);
                    void generateDraft(job, nextTone);
                  }}
                  className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200"
                >
                  <option value="concise">Concise</option>
                  <option value="warm">Warm</option>
                  <option value="direct">Direct</option>
                </select>
                <button
                  type="button"
                  onClick={() => void generateDraft(job, tone)}
                  disabled={isGenerating}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  {isGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                  <span>Regenerate</span>
                </button>
              </div>
            </div>

            {isGenerating ? (
              <div className="h-48 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-center gap-2.5 text-xs text-slate-500 dark:text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                <span>Generating personalised email from your verified resume…</span>
              </div>
            ) : (
              <textarea
                id="hr-body"
                rows={8}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="w-full px-3.5 py-3 text-sm leading-relaxed rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            )}
            {generateError && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                AI draft note: {generateError} (A truthful starter template was loaded — feel free to edit or Regenerate.)
              </p>
            )}
          </div>

          {/* Resume PDF Attachment & Preview */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2.5 font-medium text-slate-900 dark:text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachResume}
                  onChange={(e) => setAttachResume(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <Paperclip className="w-4 h-4 text-slate-500" />
                <span>Attach Resume PDF</span>
              </label>

              {pdfAsset && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPdfPreviewOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{pdfPreviewOpen ? 'Hide Preview' : 'Preview PDF'}</span>
                  </button>
                  <a
                    href={pdfAsset.previewUrl}
                    download={pdfAsset.fileName}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </a>
                </div>
              )}
            </div>

            {pdfAsset && attachResume && (
              <div className="text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                <span className="font-mono text-slate-800 dark:text-slate-200">{pdfAsset.fileName}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{Math.max(1, Math.round(pdfAsset.sizeBytes / 1024))} KB</span>
                <span aria-hidden="true">·</span>
                <span>{pdfAsset.sourceLabel}</span>
              </div>
            )}

            {pdfPreviewOpen && pdfAsset && (
              <div className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-950">
                <iframe
                  title="Resume PDF attachment preview"
                  src={pdfAsset.previewUrl}
                  className="w-full h-64"
                />
              </div>
            )}
          </div>

          {sendError && (
            <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300 space-y-1">
              <div className="font-semibold">Could not send email</div>
              <div>{sendError}</div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 sm:px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopy('email')}
            className="min-h-[44px] px-4 py-2 inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
          >
            {copiedField === 'email' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            <span>{copiedField === 'email' ? 'Copied Email' : 'Copy Email'}</span>
          </button>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!canOpenConfirm}
              onClick={() => setShowConfirmSend(true)}
              className="min-h-[44px] px-5 py-2 inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Send className="w-4 h-4" />
              <span>Send Email</span>
            </button>
          </div>
        </div>

        {/* Explicit In-App Confirmation Dialog (Mandatory before Gmail send) */}
        {showConfirmSend && (
          <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-950/65">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-send-title"
              className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl"
            >
              <div className="space-y-1">
                <h3 id="confirm-send-title" className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Confirm sending this HR email?
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  This will immediately send a real email from your connected Gmail account. Please verify every detail below.
                </p>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">From</span>
                  <span className="font-mono text-right text-slate-900 dark:text-slate-100 truncate">
                    {gmailSession.gmailAddress}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">To</span>
                  <span className="font-mono text-right text-slate-900 dark:text-slate-100 truncate">
                    {recipientEmail.trim()}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Subject</span>
                  <span className="font-medium text-right text-slate-900 dark:text-slate-100 truncate">
                    {subject.trim()}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Attachment</span>
                  <span className="font-mono text-right text-slate-900 dark:text-slate-100 truncate">
                    {attachResume && pdfAsset ? pdfAsset.fileName : 'None'}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => setShowConfirmSend(false)}
                  className="min-h-[44px] px-4 py-2 text-xs font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => void handleConfirmedSend()}
                  className="min-h-[44px] px-5 py-2 inline-flex items-center gap-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {isSending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  <span>{isSending ? 'Sending…' : 'Confirm & Send'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
