export interface DropFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  isPreviewableImage: boolean;
  url: string;
  downloadUrl: string;
}

export interface StoredDropSummary {
  id: string;
  label: string;
  createdAt: string;
  textBytes: number;
  fileCount: number;
  totalBytes: number;
  accessToken: string;
  files: DropFileMeta[];
}

export interface RetrievedDrop {
  id: string;
  label: string;
  content: string;
  createdAt: string;
  textBytes: number;
  totalBytes: number;
  accessToken: string;
  files: DropFileMeta[];
}

export interface PasswordAvailability {
  state: 'idle' | 'checking' | 'available' | 'taken' | 'error';
  message?: string;
}

export type WorkspaceMode = 'send' | 'retrieve';
