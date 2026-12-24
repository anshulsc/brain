import type { Timestamp } from 'firebase/firestore';

export interface CloudNotebook {
  id: string;
  name: string;
  content: string;
  readers: string[];
  editors: string[];
  revision: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface SharedNotebook extends CloudNotebook {
  ownerUid: string;
}
