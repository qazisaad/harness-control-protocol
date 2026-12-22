import {z} from "zod";

/** Hello capability: the runner publishes login bindings on request and enforces `required_authentication`. */
export const HCP_PROVIDER_AUTHENTICATION_CAPABILITY = "provider_authentication_binding" as const;

const id = z.string().min(1).max(256);
/** Domain-separated digest of a provider identifier. Compare for equality; it carries no readable identity. */
const opaqueReference = z.string().regex(/^[a-f0-9]{64}$/);

export const providerAuthenticationMethodSchema = z.enum(["subscription", "api_key", "cloud_provider", "workload_identity"]);
export type ProviderAuthenticationMethod = z.infer<typeof providerAuthenticationMethodSchema>;

/**
 * One verified login on one configured provider instance. The consumer scopes `provider_instance_id` to the
 * authenticated host. Two bindings are the same authorization only when every field is equal.
 */
export const providerAuthenticationBindingSchema = z.object({
  provider_instance_id: id,
  method: providerAuthenticationMethodSchema,
  /** Stable for the same provider subject inside the same `identity_scope`. */
  verified_subject_ref: opaqueReference,
  /** The provider workspace or tenant the subject was verified in. */
  identity_scope: opaqueReference,
  /** Opaque epoch of this effective login and profile; never reused after a replacement, logout or profile change. */
  binding_generation: z.uuid(),
}).strict();
export type ProviderAuthenticationBinding = z.infer<typeof providerAuthenticationBindingSchema>;

export const PROVIDER_AUTHENTICATION_UNVERIFIED_REASONS = [
  /** This driver or release offers no provider-supported identity proof that execution can be held to. */
  "unsupported",
  /** The profile is signed out. */
  "unauthenticated",
  /** Another credential source would take precedence over the profile's own login. */
  "conflicting_credentials",
  /** The profile shares its credential store, or its login could change user without leaving the scope. */
  "isolation_unproved",
  /** The provider did not answer; proof may be available later. */
  "probe_failed",
] as const;
export const providerAuthenticationUnverifiedReasonSchema = z.enum(PROVIDER_AUTHENTICATION_UNVERIFIED_REASONS);
export type ProviderAuthenticationUnverifiedReason = z.infer<typeof providerAuthenticationUnverifiedReasonSchema>;

export const providerAuthenticationSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("observed"),
    binding: providerAuthenticationBindingSchema,
    /** The provider's own runtime reported the identity; local settings and labels are never evidence. */
    evidence_kind: z.literal("provider_runtime"),
    observed_at: z.iso.datetime({offset: true}),
  }).strict(),
  z.object({
    status: z.literal("unverified"),
    reason: providerAuthenticationUnverifiedReasonSchema,
    /** Setup guidance without identity, paths or credentials. */
    message: z.string().min(1).max(512),
    observed_at: z.iso.datetime({offset: true}),
  }).strict(),
]);
export type ProviderAuthentication = z.infer<typeof providerAuthenticationSchema>;

export const providerAuthenticationRejectionReasonSchema = z.enum(["unverified", "binding_changed", "unsupported"]);
export type ProviderAuthenticationRejectionReason = z.infer<typeof providerAuthenticationRejectionReasonSchema>;

/** `error.code` of a refused command (`hcp.command.nack`) or turn (`turn.failed`). */
export const PROVIDER_AUTHENTICATION_ERROR_CODES = {
  unverified: "provider_authentication_unverified",
  binding_changed: "provider_authentication_binding_changed",
  unsupported: "provider_authentication_unsupported",
} as const satisfies Record<ProviderAuthenticationRejectionReason, string>;

/** The rejection an error code reports, or undefined for an unrelated error. */
export function providerAuthenticationRejection(code: string): ProviderAuthenticationRejectionReason | undefined {
  return providerAuthenticationRejectionReasonSchema.options.find(reason => PROVIDER_AUTHENTICATION_ERROR_CODES[reason] === code);
}

export function sameProviderAuthentication(left: ProviderAuthenticationBinding, right: ProviderAuthenticationBinding): boolean {
  return left.provider_instance_id === right.provider_instance_id && left.method === right.method
    && left.verified_subject_ref === right.verified_subject_ref && left.identity_scope === right.identity_scope
    && left.binding_generation === right.binding_generation;
}
