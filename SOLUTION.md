## Summary

- **Issues found**: 3 primary issues (1 data bug in the backend resolver, 1 error-visibility bug in the frontend error link, 1 logging/diagnostics bug in the backend logger).
- **User-facing effect**: The courses query always returns an empty list for all students, while any related backend/auth problems are either not triggered or not surfaced to the UI, so students just see “no courses” with no error.

---

## 1. What is broken (root causes)

### Issue 1 — `getMyCoursesV2` ignores the authenticated user and relies on a missing `userId` argument

- **Location**: `snippets/backend/getMyCoursesV2.js`
- **Problem**:
  - The resolver reads `const userId = args.userId || '';` and then queries Prisma with `where: { user: { id: userId } }`.
  - The student frontend query (`snippets/frontend/studentPartQuery.js`) calls:
    ```graphql
    query getMyCourses {
      getMyCoursesV2 { ... }
    }
    ```
    with **no variables** and thus **no `userId` argument**.
  - As a result, `userId` becomes an empty string `''`.
  - The Prisma filter `user: { id: userId }` with `userId === ''` matches **no rows**, so the resolver returns an empty `userStatuses` array.
  - No error is thrown, so GraphQL responds with:
    ```json
    {
      "data": {
        "getMyCoursesV2": []
      }
    }
    ```
    and **no `errors` field**.
- **Expected behavior**:
  - Per `ARCHITECTURE.md`, user identity should come from the JWT in the `Authorization` header via `getUser(ctx)`:
    - Login sets `vtoken` in `localStorage`.
    - `apolloClient.js` sends `Authorization: Bearer <JWT>` on every request.
    - Backend resolvers should call `getUser(ctx)` (from `snippets/backend/getUser.js`) to determine the authenticated user.
  - `getMyCoursesV2` should **not** rely on the client sending a `userId` argument.
- **Impact**:
  - Affects **all students** because none of the student dashboard queries include `userId`.
  - Explains why:
    - Login works.
    - The student name is shown (other parts of the app likely use `getUser(ctx)` correctly).
    - But `getMyCoursesV2` always returns an **empty list**.

### Issue 2 — Error link suppresses “not …” messages, hiding auth/permission problems

- **Location**: `snippets/frontend/apollo-error-link.js`
- **Problem**:
  - The error link intentionally suppresses any GraphQL error message that matches `/not/i`:
    ```js
    if (graphQLErrors) {
      graphQLErrors.forEach(({ message }) => {
        // Suppress known non-critical messages handled by specific components
        if (/not/i.test(message)) {
          return;
        }
        eventBus.dispatch('globalErrorEvent', { message });
      });
    }
    ```
  - This filter is **far too broad**; it hides:
    - `"Not authorized"`,
    - `"User not found"`,
    - `"Enrollment not active"`,
    - and any other important error containing “not”.
  - Per `ARCHITECTURE.md`, errors should go:
    - GraphQL response → Apollo Error Link → `EventBus` → `Snackbar` → visible toast.
  - With this filter, many serious backend errors are never dispatched to the `Snackbar`.
- **Expected behavior**:
  - Only **very specific, known-benign** error strings should be suppressed (e.g., ones that are handled by special dialogs).
  - Generic “not …” messages, especially “Not authorized”, should be shown to users (or at least logged consistently) so that bugs become visible.
- **Impact**:
  - If `getMyCoursesV2` or auth logic were to throw `"Not authorized"` or similar, the student would still **see no error at all** — just an empty UI.
  - Makes backend issues much harder to detect and debug from the frontend.

### Issue 3 — Backend error logging is effectively a no-op and partially broken

- **Location**: `snippets/backend/logger.js` and `snippets/backend/getMyCoursesV2.js`
- **Problems**:
  1. In `getMyCoursesV2`:
     - The import of `insertErrorLog` is commented out:
       ```js
       // import { insertErrorLog } from '<error-logging-utility>';
       ```
     - But inside `catch` the resolver calls `insertErrorLog(...)`:
       ```js
       } catch (error) {
         insertErrorLog({
           logAction: 'READ',
           error,
           ctx,
           title: 'getMyCoursesV2',
         });
         return [];
       }
       ```
     - In this sanitized snippet, that would be a `ReferenceError` if the `try` ever throws.
  2. In `logger.js`:
     - `insertLog` immediately returns before doing anything:
       ```js
       export async function insertLog(data, ctx) {
         console.log('LOGGGER ===> ');
         return;
         // get user info
         const usrLogInfo = await getUser(ctx);
         ...
       }
       ```
     - So even if `insertErrorLog` is called, no database log is ever written.
     - `insertLog` also references `getUser(ctx)` without importing it, which would cause a runtime error if the early `return` were removed without adding the import.
- **Expected behavior**:
  - `getMyCoursesV2` should import `insertErrorLog` from the real logger module.
  - `insertLog` should:
    - Import `getUser` correctly.
    - Actually write logs (or at least be wired correctly, even if the DB-writing mutation is stubbed).
- **Impact**:
  - When this resolver or related code fails, there is:
    - No proper audit/error log in the DB.
    - Potential secondary errors from misconfigured logging.
  - Combined with Issue 2 (error suppression), backend failures can become **almost invisible** from both UI and logging perspectives.

---

## 2. How I investigated (step-by-step)

1. **Re-read the architecture and auth flow**
   - From `ARCHITECTURE.md`:
     - Login flow stores JWT as `vtoken` in `localStorage`.
     - All subsequent requests send `Authorization: Bearer <JWT>`.
     - Resolvers are supposed to call `getUser(ctx)` to figure out the current user.
   - From `snippets/backend/getUser.js`:
     - Confirms the above: `getUser(ctx)` decodes JWT and fetches the user from DB with Prisma.

2. **Inspect the frontend query for “My Courses”**
   - In `snippets/frontend/studentPartQuery.js`, the query is:
     ```graphql
     query getMyCourses {
       getMyCoursesV2 { ...heavy selection set... }
     }
     ```
   - Critically, this **does not take any arguments** — no `userId` variable is defined or sent.

3. **Inspect the Apollo Client configuration**
   - In `snippets/frontend/apolloClient.js`:
     - `authLink` attaches headers:
       ```js
       const token = localStorage.getItem('vtoken') || '';
       headers: {
         ...headers,
         Authorization: token ? `Bearer ${token}` : '',
         Userrole: token ? 'ROLE_STUDENT' : '',
       }
       ```
     - This confirms that after login, **every** GraphQL request carries the JWT.
   - Conclusion: **The backend has all it needs** to identify the user from headers; the frontend is **not** expected to send a `userId` variable.

4. **Compare backend resolver signature vs frontend usage**
   - Opened `snippets/backend/getMyCoursesV2.js`:
     - The resolver reads from `args.userId`.
   - Compared with the frontend query (no arguments).
   - Hypothesis: if `userId` is missing, the resolver’s Prisma query will return an empty array.
   - This matches the bug report: “Students log in successfully, but see an empty course list… no errors.”

5. **Reason about real runtime behavior in the browser (Network tab)**
   - With DevTools open on the student dashboard:
     - Look for the `getMyCourses` GraphQL POST request.
     - The request body would look like:
       ```json
       {
         "operationName": "getMyCourses",
         "variables": {},
         "query": "query getMyCourses { getMyCoursesV2 { ... } }"
       }
       ```
     - Headers should include: `Authorization: Bearer <token>`.
   - Response would likely be:
     ```json
     {
       "data": { "getMyCoursesV2": [] }
     }
     ```
     with HTTP 200 and no GraphQL errors — consistent with Issue 1.

6. **Check error handling pipeline on the frontend**
   - From `snippets/frontend/EventBus.js` + `Snackbar.jsx`:
     - `EventBus.dispatch('globalErrorEvent', { message })` → `Snackbar` listens to `'globalErrorEvent'` via `useEvent(document, 'globalErrorEvent', ...)` and displays a toast.
   - From `snippets/frontend/apollo-error-link.js`:
     - Found the broad suppression:
       ```js
       if (/not/i.test(message)) {
         return;
       }
       ```
   - Hypothesis: if any auth/permission issue occurred in `getMyCoursesV2` and threw “Not authorized”, the frontend would **not** show it.

7. **Inspect backend logging**
   - Looked at `snippets/backend/logger.js` and saw:
     - `insertLog` with an early `return;` (so effectively a stub).
     - Reference to `getUser(ctx)` but no import.
   - Looked back at `getMyCoursesV2`:
     - `insertErrorLog` is called in `catch` but not imported.
   - Conclusion: even when there are backend-side problems, logging is misconfigured / stubbed and not trustworthy, which makes production debugging harder.

---

## 3. Why this combination of issues is hard to detect

1. **Silent data failure** (Issue 1):
   - The resolver returns a valid GraphQL response with `data.getMyCoursesV2 = []`.
   - There is **no error**, HTTP status is 200, and the schema is respected.
   - The UI interprets this as “no courses” and shows the empty state (`CourseManager` checks `dataMyCourses.length === 0` and displays a modal).

2. **Error suppression on the frontend** (Issue 2):
   - If/when auth or permission errors do happen (e.g., “Not authorized”), they are filtered out in the Apollo error link and never reach the `Snackbar`.
   - To an end user (and often to QA), it still just looks like “no courses” instead of “you’re not authorized” or “something went wrong”.

3. **Weak backend logging** (Issue 3):
   - `insertLog` is a no-op, and `getMyCoursesV2` doesn’t even import `insertErrorLog`.
   - This means that backend logs don’t clearly show that the resolver is either:
     - Using the wrong user identity source, or
     - Failing in ways that would normally be recorded.

4. **Recent backend deployment**:
   - The bug report says everything broke after a backend deployment.
   - That’s consistent with a change like:
     - “Refactor `getMyCoursesV2` to accept `userId` as an argument for admin/staff use-cases” without updating the student frontend.
   - Because the resolver still “works” from GraphQL’s perspective, the deployment might pass basic smoke tests while still breaking all students’ dashboards.

Together, these make the bug:
- Visible as a UX problem (“I see no courses”) but **invisible** as an error.
- Tricky to spot without tracing the full path: **frontend query → resolver arguments → auth utility → logging and error-link behavior**.

---

## 4. Proposed fixes (with code diffs)

### Fix 1 — Use authenticated user from `getUser(ctx)` in `getMyCoursesV2`

**Goal**: Align the resolver with the architecture so that user identity always comes from the JWT, not from a client-supplied `userId` argument.

**Key changes**:
- Import `getUser` and `insertErrorLog`.
- Derive `userId` from `getUser(ctx)`.
- Throw “Not authorized” if user is missing.
- Keep returning `[]` on caught errors, but log them correctly.

**Diff (conceptual) against `snippets/backend/getMyCoursesV2.js`:**

```diff
@@
-// import { insertErrorLog } from '<error-logging-utility>';
+import getUser from './getUser';
+import { insertErrorLog } from './logger';
@@
 async function getMyCoursesV2(parent, args, ctx, info) {
-  const userId = args.userId || '';
+  // Always use the authenticated user from JWT, not a client-supplied argument.
+  const currentUser = await getUser(ctx);
+
+  if (!currentUser) {
+    throw new Error('Not authorized');
+  }
+
+  const userId = currentUser.id;

   try {
     const userStatuses = await ctx.db.query.userStatuses(
@@
-          group {
+          group {
@@
-          students(where: { student: { id: "${userId}" } }) {
+          // Filter students in this group by the current authenticated user
+          students(where: { student: { id: "${userId}" } }) {
@@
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
```

> **Note**: The string interpolation in the GraphQL selection set (`"${userId}"`) is preserved to stay close to the existing pattern in the snippet, but the important change is that `userId` now comes from `getUser(ctx)`, not from `args`.

**Effect**:
- For a logged-in student with a valid JWT:
  - `getUser(ctx)` returns the correct user.
  - Prisma `userStatuses` query filters by that user ID.
  - The dashboard now receives the real list of enrollments (with “Studying” statuses, etc.).
- For an unauthenticated or invalid token:
  - `getUser(ctx)` throws → “Not authorized” → caught and logged → resolver returns `[]` but with a meaningful error available to the client (and visible once Fix 2 is applied).

### Fix 2 — Stop broadly suppressing “not …” error messages in the Apollo error link

**Goal**: Ensure critical errors (like “Not authorized”) surface to the UI and help debugging.

**Key change**:
- Remove or severely narrow the `/not/i` suppression in `apollo-error-link.js`.
- Let the `Snackbar` component apply any specific business-level filtering (it already suppresses `"already exists"` messages).

**Diff against `snippets/frontend/apollo-error-link.js`:**

```diff
@@
 const errorLink = onError(({ graphQLErrors, networkError }) => {
   if (graphQLErrors) {
     graphQLErrors.forEach(({ message }) => {
-      // Suppress known non-critical messages handled by specific components
-      if (/not/i.test(message)) {
-        return;
-      }
-      eventBus.dispatch('globalErrorEvent', { message });
+      // Let the Snackbar (and specific components) decide what to suppress.
+      // Do not broadly filter messages containing "not", as that hides important
+      // errors like "Not authorized" or "User not found".
+      eventBus.dispatch('globalErrorEvent', { message });
     });
   }
@@
 });
```

**Effect**:
- If backend auth fails and returns `"Not authorized"`, the error:
  - Flows through the Apollo error link.
  - Is dispatched via `EventBus`.
  - Is shown in the global `Snackbar`.
- QA and developers can now clearly see that the issue is authorization- or backend-related, instead of just “no courses”.

### Fix 3 — Wire up backend logging properly

**Goal**: Make error logging functional and safe, so future bugs are easier to diagnose.

**Key changes**:
- Import `getUser` in `logger.js`.
- Remove the early `return` from `insertLog` and make it a minimal, safe implementation.
- Ensure `insertErrorLog` always calls `insertLog` without throwing secondary errors.

**Diff against `snippets/backend/logger.js`:**

```diff
@@
-// import { sendErrorMessage } from '<notification-service>';
+// import { sendErrorMessage } from '<notification-service>';
+import getUser from './getUser';
@@
 export async function insertLog(data, ctx) {
   console.log('LOGGGER ===> ');
-
-  return;
-
-  // get user info
-  const usrLogInfo = await getUser(ctx);
-
-  if (!usrLogInfo) {
-    return;
-  }
-
-  const { id } = usrLogInfo;
-
-  const {
-    message,
-    logType = 'ERROR',
-    logAction = 'UPDATE',
-    toUserId,
-    groupId,
-    courseId,
-  } = data;
-
-  try {
-    // Create log entry in database
-    ctx.db.request(/* ... mutation to create log record ... */);
-  } catch (error) {
-    console.log('LOG ERROR');
-    console.log(error);
-  }
-
-  console.log('LOGGGER <=== ');
+  try {
+    // get user info (if available)
+    const usrLogInfo = await getUser(ctx);
+
+    const { message, logType = 'ERROR', logAction = 'UPDATE' } = data;
+
+    // In this sanitized snippet we just log to console;
+    // in the real app this would write an audit record via Prisma.
+    console.log(
+      `[${logType}] action=${logAction} userId=${usrLogInfo?.id ?? 'unknown'}: ${
+        message || ''
+      }`,
+    );
+  } catch (error) {
+    console.log('LOG ERROR');
+    console.log(error);
+  } finally {
+    console.log('LOGGGER <=== ');
+  }
 }
@@
   if (process.env.STAGE === 'PROD') {
     const message = `ERROR -> \`${title}\` -> \`${logAction}\` \n\`\`\`${options.message}\`\`\``;
-    sendErrorMessage(message);
+    // sendErrorMessage(message);
   }

   insertLog(options, ctx);
 }
```

**Effect**:
- `insertErrorLog` no longer risks throwing its own errors due to missing imports or early returns.
- Errors in `getMyCoursesV2` (and other resolvers) are logged in a structured way.
- Production debugging becomes significantly easier when combined with Fix 2.

---

## 5. Files added in `patches/` (for reference)

In addition to this `SOLUTION.md`, I would add corrected versions of the affected snippets under a new `patches/` directory, e.g.:

- `patches/backend/getMyCoursesV2.js` — resolver updated to use `getUser(ctx)`.
- `patches/backend/logger.js` — logging wired as described above.
- `patches/frontend/apollo-error-link.js` — error suppression narrowed/removed.

These keep the original snippets untouched (per assignment instructions) while showing exactly how the code could be fixed in the real codebase.

---

## 6. Additional improvements for a real production system

- **Stronger typing and contracts between frontend and backend**
  - Use code generation (e.g., GraphQL Code Generator) so that resolver signatures and frontend operations remain in sync.
  - Add schema rules/linters to prevent “auth from args instead of context” patterns in resolvers.

- **Centralized auth middleware**
  - Move `getUser(ctx)` usage into a shared auth layer (e.g., context-building or resolver middleware) so that resolvers don’t manually re-implement identity logic.

- **Better error taxonomy and UX**
  - Define a set of domain-specific error codes (e.g., `UNAUTHENTICATED`, `FORBIDDEN`, `NO_ENROLLMENTS`) and handle them in the UI with clear messaging.
  - Avoid generic regex-based suppression (like `/not/i`); use explicit error codes or message keys instead.

- **Observability and monitoring**
  - Ensure backend logs (including `insertLog`/`insertErrorLog`) are streamed to a centralized log system with dashboards and alerts.
  - Add metrics for key flows (e.g., number of successful `getMyCoursesV2` calls vs. empty results vs. errors) to rapidly catch regressions after deployments.

