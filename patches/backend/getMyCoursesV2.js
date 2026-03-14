/**
 * Patched Resolver: getMyCoursesV2
 *
 * Fix: Do NOT rely on client-provided args.userId. Always derive the student
 * identity from JWT (Authorization header) via getUser(ctx).
 */

import getUser from '../../snippets/backend/getUser';
import { insertErrorLog } from '../../snippets/backend/logger';

async function getMyCoursesV2(parent, args, ctx, info) {
  try {
    const currentUser = await getUser(ctx);

    if (!currentUser?.id) {
      throw new Error('Not authorized');
    }

    const userId = currentUser.id;

    const userStatuses = await ctx.db.query.userStatuses(
      {
        where: {
          user: { id: userId },
          OR: [
            {
              AND: [
                {
                  status: { name: 'Declined' },
                  subStatusMany_some: { name_in: ['Autodeclined'] },
                },
              ],
            },
            {
              status: { name_not: 'Declined' },
            },
          ],
          NOT: { group: null },
        },
        orderBy: 'id_DESC',
      },
      `{
        id
        user {
          id
          email
          userName
          /* ... profile fields ... */
        }
        status {
          id
          name
        }
        paidStatus
        group {
          id
          groupStatus
          startDate
          course {
            id
            defaultLabel
          }
          teachers {
            id
            userName
          }
          groupCourse {
            id
            title
            description
            courseImage
          }
          students(where: { student: { id: "${userId}" } }) {
            groupEntryTests { /* ... */ }
            groupStudentJournals { /* ... lesson data ... */ }
          }
        }
        /* ... additional fields ... */
      }`,
    );

    return userStatuses;
  } catch (error) {
    insertErrorLog({
      logAction: 'READ',
      error,
      ctx,
      title: 'getMyCoursesV2',
    });
    return [];
  }
}

export default getMyCoursesV2;

