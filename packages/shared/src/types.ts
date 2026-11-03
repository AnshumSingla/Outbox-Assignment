import type { EmailStatus } from './schemas';

export interface UserDto {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  slackConnected: boolean;
  slackChannel: string | null;
  /** Operators listed in ADMIN_EMAILS can open the queue dashboard. */
  isAdmin: boolean;
}

export interface SenderDto {
  id: string;
  name: string;
  email: string;
}

export interface AttachmentDto {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface EmailListItem {
  id: string;
  campaignId: string;
  toEmail: string;
  subject: string;
  snippet: string;
  status: EmailStatus;
  scheduledAt: string;
  sentAt: string | null;
  starred: boolean;
  archived: boolean;
  senderEmail: string;
  deferrals: number;
}

export interface EmailDetail extends EmailListItem {
  senderName: string;
  bodyHtml: string;
  attempts: number;
  lastError: string | null;
  messageId: string | null;
  previewUrl: string | null;
  attachments: AttachmentDto[];
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface EmailCounts {
  scheduled: number;
  sent: number;
}

export interface CreateCampaignResponse {
  campaignId: string;
  count: number;
  firstAt: string;
  lastAt: string;
}

export interface AppConfigDto {
  maxEmailsPerHourPerSender: number;
  minSendIntervalSeconds: number;
  maxAttachmentMb: number;
  maxAttachments: number;
}

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string> };
}
