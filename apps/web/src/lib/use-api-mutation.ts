import { getApiError } from "@better-update/api-client";
import { toast } from "@better-update/ui/components/toast";
import { hashKey, useMutation } from "@tanstack/react-query";
import { useRef } from "react";

import type { MutationFunctionContext, UseMutationOptions } from "@tanstack/react-query";

/**
 * `mutate` ignores a call that repeats the one still running: `isPending`
 * disables a button only on the next render, and the second click of a double
 * click can come before it. A call with other variables, such as the next row
 * of a list, still goes out.
 */
export const useApiMutation = <TData, TVariables = void, TOnMutateResult = unknown>(
  options: UseMutationOptions<TData, unknown, TVariables, TOnMutateResult>,
) => {
  const { onError, onSettled, ...rest } = options;
  const running = useRef<string | null>(null);

  const mutation = useMutation({
    ...rest,
    onError: async (error, variables, onMutateResult, context: MutationFunctionContext) => {
      toast.error(getApiError(error));
      await onError?.(error, variables, onMutateResult, context);
    },
    onSettled: async (data, error, variables, onMutateResult, context: MutationFunctionContext) => {
      if (running.current === hashKey([variables])) {
        running.current = null;
      }
      await onSettled?.(data, error, variables, onMutateResult, context);
    },
  });

  const mutate: typeof mutation.mutate = (...args) => {
    const call = hashKey([args[0]]);
    if (running.current === call) {
      return;
    }
    running.current = call;
    mutation.mutate(...args);
  };

  return { ...mutation, mutate };
};

/**
 * Wraps a Promise so it never rejects — errors resolve as void.
 * Use in TanStack Form `onSubmit` with `mutateAsync` to prevent unhandled
 * rejections while keeping `isSubmitting` tracking intact.
 * Error display is still handled by `useApiMutation`'s `onError`.
 */
export const safeSubmit = async <T>(promise: Promise<T>): Promise<void> => {
  // eslint-disable-next-line functional/no-try-statements -- TanStack Form requires a non-rejecting submit promise while mutation errors are displayed by useApiMutation.onError
  try {
    await promise;
  } catch {
    // Mutation errors are handled by useApiMutation.onError.
  }
};
