import { z } from "zod";

const WORKTREE_KEY_PATTERN = /^[a-zA-Z0-9._:-]+$/;
const GIT_COMMIT_PATTERN = /^[0-9a-f]{40,64}$/;

export const harnessWorkspaceIsolationSchema = z
  .object({
    mode: z.literal("git_worktree"),
    worktree_key: z
      .string()
      .min(1)
      .max(256)
      .regex(WORKTREE_KEY_PATTERN, "Worktree key must contain only letters, digits, '.', '_', ':', or '-'."),
    base_ref: z
      .string()
      .min(1)
      .max(256)
      .refine((value: string): boolean => !value.startsWith("-") && !/\s/.test(value), {
        message: "Base ref must be a valid git ref without whitespace or leading '-'.",
      })
      .optional(),
    cleanup: z.enum(["retain", "delete_on_exit"]).optional(),
  })
  .strict();

export type HarnessWorkspaceIsolation = z.infer<typeof harnessWorkspaceIsolationSchema>;

export const harnessWorkspaceIsolationResultSchema = z
  .object({
    mode: z.literal("git_worktree"),
    worktree_key: z.string().min(1).max(256),
    worktree_path: z.string().min(1),
    source_cwd: z.string().min(1),
    base_commit: z.string().regex(GIT_COMMIT_PATTERN).optional(),
    cleanup: z.enum(["retain", "delete_on_exit"]),
  })
  .strict();

export type HarnessWorkspaceIsolationResult = z.infer<typeof harnessWorkspaceIsolationResultSchema>;

export const hcpWorktreeCleanupRequestPayloadSchema = z
  .object({
    workspace_id: z.string().min(1).max(200),
    worktree_key: z
      .string()
      .min(1)
      .max(256)
      .regex(WORKTREE_KEY_PATTERN, "Worktree key must contain only letters, digits, '.', '_', ':', or '-'."),
  })
  .strict();

export type HcpWorktreeCleanupRequestPayload = z.infer<typeof hcpWorktreeCleanupRequestPayloadSchema>;

export const hcpWorktreeCleanupResultPayloadSchema = z
  .object({
    command_id: z.string().min(1),
    workspace_id: z.string().min(1).max(200),
    worktree_key: z
      .string()
      .min(1)
      .max(256)
      .regex(WORKTREE_KEY_PATTERN, "Worktree key must contain only letters, digits, '.', '_', ':', or '-'."),
    outcome: z.enum(["deleted", "already_absent", "busy", "failed"]),
    error_code: z.string().min(1).max(128).optional(),
    message: z.string().min(1).max(1000).optional(),
  })
  .strict();

export type HcpWorktreeCleanupResultPayload = z.infer<typeof hcpWorktreeCleanupResultPayloadSchema>;
