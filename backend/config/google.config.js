import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
dotenv.config();
const sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET is not set; Google connections will reset whenever the server restarts.');
export const googleConfig = {
  clientId: process.env.GOOGLE_CLIENT_ID || '',
  clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:4200/api/google/callback',
  sessionSecret,
  // Optional: 32-byte key (64 hex chars or base64). When set, Google tokens are persisted AES-256-GCM encrypted on disk.
  tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || '',
  tokenFile: process.env.GOOGLE_TOKEN_FILE || path.resolve(process.cwd(), '.data/google-tokens.json'),
  // drive.file only lets the app touch files it creates itself; openid/email only identify the connected account.
  scopes: ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'],
  get configured() { return Boolean(this.clientId && this.clientSecret); }
};
