import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ensureDatabaseReady } from '@/db/bootstrap';
import { userRepo } from '@/db/repositories';
import type { UserRow } from '@/db/schema';
import { isMultiUserEnabled, SESSION_COOKIE, type Role } from './config';

/** Server-side session helpers. No-ops in the default single-user mode. */

export async function currentUser(): Promise<UserRow | null> {
  if (!isMultiUserEnabled()) return null;
  ensureDatabaseReady();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return userRepo.getSessionByToken(token)?.user ?? null;
}

/** Throw when multi-user mode is on and the caller has no adequate session. */
export async function requireUser(roles?: readonly Role[]): Promise<UserRow | null> {
  const user = await currentUser();
  if (!isMultiUserEnabled()) return null;
  if (!user) throw new Error('Sign in required.');
  if (roles && !roles.includes(user.role as Role)) throw new Error('Not permitted.');
  return user;
}

/** For pages: send visitors without a session to sign-in when multi-user mode is on. */
export async function requirePageUser(): Promise<void> {
  if (isMultiUserEnabled() && !(await currentUser())) redirect('/login');
}
