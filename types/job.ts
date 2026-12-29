export interface SafetyAnalysis {
  safetyScore: number; // 0 - 100 (100 = verified safe)
  riskLevel: 'VERIFIED_SAFE' | 'CAUTION' | 'SUSPICIOUS_SCAM';
  flags: string[];
  reasons: string[];
  isVerifiedCompany: boolean;
}

export interface TranslationData {
  detectedLanguage: string;
  isTranslated: boolean;
  translatedTitle?: string;
  translatedDescription?: string;
  localLanguageGreeting?: string;
}

export interface ATSMatchAnalysis {
  atsScore: number; // 0 - 100%
  matchingKeywords: string[];
  missingKeywords: string[];
  recommendedHeadline: string;
  tailoredSummary: string;
}

export interface RemoteJob {
  id: string;
  title: string;
  company: string;
  companyLogo?: string;
  location: string;
  isWorldwide: boolean;
  url: string;
  applyUrl: string;
  source: 'HackerNews' | 'RemoteOK' | 'Arbeitnow' | 'Jobicy' | 'Remotive' | 'TwitterX' | 'Direct' | 'Ransica';
  tags: string[];
  description: string;
  salary?: string;
  publishedAt: string;
  matchScore: number;
  opportunityTier?: 'STRONG_FIT' | 'STRETCH_OPPORTUNITY';
  stretchBridgeNote?: string;
  matchReasons: string[];
  synergyStack: string[];
  urgent?: boolean;
  isNightShift?: boolean;
  shiftType?: 'NIGHT_SHIFT' | 'US_EVENING' | 'FLEXIBLE_ASYNC' | 'STANDARD_DAY';
  shiftReason?: string;
  instructions?: InstructionAnalysis;
  safety?: SafetyAnalysis;
  translation?: TranslationData;
  atsAnalysis?: ATSMatchAnalysis;
}

export interface InstructionAnalysis {
  recipientEmail?: string;
  isEmailInferred?: boolean;
  emailSource?: 'EXPLICIT_BODY' | 'MAILTO_LINK' | 'FOUNDER_POST' | 'FORM_ONLY';
  applicationRoute: 'DIRECT_EMAIL' | 'FORM_ONLY';
  customSubject?: string;
  secretCodeWords: string[];
  detectedInstructions: string[];
  requiredAnswers: { question: string; answer: string }[];
  recommendedCV: 'FullStack' | 'Quant';
  recommendedCVFile: string;
  hasDirectEmail: boolean;
  complianceConfidence: number; // 0 - 100%
}

export interface CandidateProfile {
  name: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  portfolioUrl: string;
  githubUrl: string;
  linkedinUrl: string;
  coreStack: string[];
  specialties: string[];
  cvFiles: {
    fullStack: {
      name: string;
      filename: string;
      url: string;
    };
    quant: {
      name: string;
      filename: string;
      url: string;
    };
    german?: {
      name: string;
      filename: string;
      url: string;
    };
  };
  keyProjects: {
    name: string;
    description: string;
    metrics: string;
    tech: string[];
    relevanceTags: string[];
  }[];
}

export interface ApplicationPackage {
  jobId: string;
  jobTitle: string;
  company: string;
  recipientEmail: string;
  subject: string;
  hookPitch: string;
  fullCoverLetter: string;
  mailtoUrl: string;
  recommendedCVFile: string;
  recommendedCVName: string;
  instructions: InstructionAnalysis;
  atsAnalysis: ATSMatchAnalysis;
  safety: SafetyAnalysis;
  translation?: TranslationData;
}

export interface ApplicationRecord {
  id: string;
  messageId?: string;
  type?: 'JOB_APP' | 'OUTREACH' | 'FORM_REMINDER';
  sector?: string;
  urgencyHook?: string;
  flagshipUsed?: string;
  diagnosedProblem?: string;
  jobId: string;
  company: string;
  jobTitle: string;
  recipientEmail: string; // Verified recruiter email, or empty string for FORM_ONLY jobs
  companyEmailPicked?: string;
  actualDeliveredTo?: string; // Where the email landed (Company Inbox or Candidate Reminder Inbox)
  deliveryMode?:
    | 'LIVE_COMPANY_INBOX'
    | 'SANDBOX_FORWARD_READY'
    | 'FORM_REMINDER_EMAIL'
    | 'BLOCKED_INVALID_EMAIL'
    | 'BLOCKED_DUPLICATE'
    | 'BLOCKED_NO_PERSISTENT_DEDUP'
    | 'SUPPRESSED_DNC'
    | 'DELIVERY_FAILED';
  mailtoUrl?: string; // 1-click native client launcher (only if direct email exists)
  applyUrl?: string; // Direct web application form URL (for FORM_REMINDER / PORTAL)
  canonicalJobUrl?: string; // Normalized URL used for strict deduplication
  subject: string;
  status: 'LOCKED_SENDING' | 'SENT' | 'FORM_REMINDER' | 'FAILED' | 'SKIPPED_DUPLICATE' | 'QUEUED' | 'PORTAL';
  sentAt: string;
  cvAttached: string;
  complianceNotes: string[];
  mxVerified?: boolean;
  errorMessage?: string;
  hookPitch?: string;
  prewrittenAnswers?: { question: string; answer: string }[];
}

export interface EngineLogEvent {
  id: string;
  timestamp: string;
  level: 'INFO' | 'SUCCESS' | 'WARN' | 'ERROR';
  category: 'DISPATCH' | 'DEDUP' | 'MX_VERIFY' | 'FORM_REMINDER' | 'STORAGE' | 'AUDIT' | 'CRON';
  company?: string;
  jobTitle?: string;
  target?: string;
  message: string;
  detail?: string;
}

export interface StorageHealth {
  backend: 'CLOUDFLARE_D1' | 'SUPABASE' | 'LOCAL_FILE' | 'EPHEMERAL_TMP';
  isPersistent: boolean;
  warning?: string;
}

export interface WebsiteAuditFinding {
  code:
    | 'NO_HTTPS'
    | 'SLOW_LOAD'
    | 'NO_MOBILE_VIEWPORT'
    | 'NO_ONLINE_CHECKOUT'
    | 'NO_ONLINE_BOOKING'
    | 'WHATSAPP_MANUAL_ONLY'
    | 'BROKEN_LINKS'
    | 'NO_LEAD_FORM'
    | 'MISSING_META_SEO';
  severity: 'HIGH' | 'MEDIUM';
  label: string;
  evidence: string;
  recommendedOffer: string;
}

export interface WorkflowLead {
  id: string;
  businessName: string;
  websiteUrl: string;
  domain: string;
  niche: string;
  region: string;
  contactEmail: string;
  emailSource: 'WEBSITE_CONTACT_PAGE' | 'WEBSITE_HOMEPAGE' | 'MANUAL_VERIFIED';
  mxVerified: boolean;
  siteTitle?: string;
  siteSummary?: string;
  responseTimeMs?: number;
  httpStatus?: number;
  gaps: WebsiteAuditFinding[];
  primaryGapSummary: string;
  matchedRepoName: string;
  matchedRepoDemoUrl: string;
  pitchSubject: string;
  pitchBody: string;
  pitchSource: 'WORKERS_AI' | 'GROUNDED_TEMPLATE';
  status: 'DRAFT' | 'SENT' | 'FAILED' | 'DISMISSED';
  messageId?: string;
  errorMessage?: string;
  discoveredAt: string;
  sentAt?: string;
}

export interface ScanResult {
  timestamp: string;
  totalScanned: number;
  matchedJobs: RemoteJob[];
  stats: {
    urgentCount: number;
    highMatchCount: number;
    averageScore: number;
    directEmailCount: number;
    safeCount: number;
    suspiciousFilteredCount: number;
  };
}
