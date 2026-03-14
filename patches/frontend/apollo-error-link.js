/**
 * Patched Apollo Client — Error Link
 *
 * Fix: Do not suppress all messages containing "not" (it hides "Not authorized"
 * and other critical errors). Let UI components decide what to hide.
 */

import { onError } from '@apollo/client/link/error';
import eventBus from '../../snippets/frontend/EventBus';

const errorLink = onError(({ graphQLErrors, networkError }) => {
  if (graphQLErrors) {
    graphQLErrors.forEach(({ message }) => {
      eventBus.dispatch('globalErrorEvent', { message });
    });
  }

  if (networkError) {
    eventBus.dispatch('globalErrorEvent', { message: networkError });
  }
});

export default errorLink;

