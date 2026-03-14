/**
 * Patched Utility: logger
 *
 * Fixes:
 * - Remove early return that made logging a no-op
 * - Import getUser so insertLog can safely resolve the current user
 * - Avoid calling undefined sendErrorMessage in this sanitized snippet
 */

import getUser from '../../snippets/backend/getUser';

// import { sendErrorMessage } from '<notification-service>';

console.log('[Logger] Audit logging initialized successfully');

export async function insertLog(data, ctx) {
  console.log('LOGGGER ===> ');

  try {
    const usrLogInfo = await getUser(ctx).catch(() => null);
    const { message, logType = 'ERROR', logAction = 'UPDATE' } = data || {};

    // In the real codebase this should write to DB. Here we keep it safe and observable.
    console.log(
      `[${logType}] action=${logAction} userId=${usrLogInfo?.id ?? 'unknown'}: ${
        message ?? ''
      }`,
    );
  } catch (error) {
    console.log('LOG ERROR');
    console.log(error);
  } finally {
    console.log('LOGGGER <=== ');
  }
}

export function insertErrorLog({
  logAction = 'UPDATE',
  error,
  ctx,
  title = '',
  meta = {},
}) {
  console.log(error);

  const options = {
    logType: 'ERROR',
    logAction,
    message: `${title} -> ${
      Array.isArray(error)
        ? error.map((e) => e.message).toString()
        : error?.message || String(error)
    }`,
    meta,
  };

  if (process.env.STAGE === 'PROD') {
    const message = `ERROR -> \`${title}\` -> \`${logAction}\` \n\`\`\`${options.message}\`\`\``;
    // sendErrorMessage(message);
    void message;
  }

  void insertLog(options, ctx);
}

