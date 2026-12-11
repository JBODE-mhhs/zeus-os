import type {
  LifecycleStatusSnapshot,
  StatusCheckPolicy,
  StatusCheckReasonCode,
  StatusCheckResult,
} from './status-types.js';
import {
  LEGACY_STATUS_OBSERVATIONS,
  LEGACY_PARTIAL_OBSERVATION_CODES,
  STATUS_CHECK_POLICIES,
  type LegacyStatusObservationCode,
} from './status-contract.js';

const NAMESPACE_EVIDENCE = [
  'ZEUS_ISOLATION_LIVE_ROOT_DISJOINT',
  'ZEUS_ISOLATION_PROCESS_NAMESPACE_DISJOINT',
  'ZEUS_ISOLATION_MANAGED_INTEGRATIONS_ROUTED',
] as const;

const CONTAINMENT_EVIDENCE = [
  ...NAMESPACE_EVIDENCE,
  'ZEUS_ISOLATION_BOUNDARY_ENFORCED',
  'ZEUS_ISOLATION_HOST_CREDENTIALS_UNAVAILABLE',
  'ZEUS_ISOLATION_EGRESS_POLICY_ENFORCED',
  'ZEUS_ISOLATION_HOST_ACCESS_CONSTRAINED',
] as const;

const BLOCKING_OBSERVATION_CODES = new Set<LegacyStatusObservationCode>([
  'ZEUS_STATUS_LEGACY_ROOT_AUTHORITY_UNPROVEN',
  'ZEUS_STATUS_LEGACY_AGENT_NAME_COLLISION',
  'ZEUS_STATUS_STATE_MISSING',
  'ZEUS_STATUS_STATE_UNREADABLE',
]);
const PARTIAL_OBSERVATION_CODES = new Set<LegacyStatusObservationCode>(
  LEGACY_PARTIAL_OBSERVATION_CODES,
);

export class UnsupportedStatusCheckPolicyError extends Error {
  constructor() {
    super('ZEUS_STATUS_UNSUPPORTED_CHECK_POLICY');
  }
}

export function normalizeStatusCheckPolicy(input: string): StatusCheckPolicy {
  const normalized = input.endsWith('@v1') ? input.slice(0, -3) : input;
  if (!STATUS_CHECK_POLICIES.includes(normalized as StatusCheckPolicy)) {
    throw new UnsupportedStatusCheckPolicyError();
  }
  return normalized as StatusCheckPolicy;
}

function hasEvidence(snapshot: LifecycleStatusSnapshot, required: readonly string[]): boolean {
  const present = new Set<string>(snapshot.runtime.isolation.evidence_codes);
  return required.every(code => present.has(code));
}

function addReason(
  reasons: StatusCheckReasonCode[],
  failed: boolean,
  code: StatusCheckReasonCode,
): void {
  if (failed && !reasons.includes(code)) reasons.push(code);
}

function snapshotIncomplete(snapshot: LifecycleStatusSnapshot): boolean {
  return snapshot.snapshot_status !== 'complete'
    || snapshot.observations.some(observation =>
      PARTIAL_OBSERVATION_CODES.has(observation.code as LegacyStatusObservationCode));
}

function evaluateUsable(
  snapshot: LifecycleStatusSnapshot,
  reasons: StatusCheckReasonCode[],
): void {
  addReason(
    reasons,
    snapshotIncomplete(snapshot),
    'ZEUS_CHECK_SNAPSHOT_INCOMPLETE',
  );
  addReason(reasons, !snapshot.scope.resolved_instance_id, 'ZEUS_CHECK_INSTANCE_UNRESOLVED');
  addReason(
    reasons,
    !['healthy', 'degraded', 'stopped'].includes(snapshot.overall.status)
      || snapshot.runtime.daemon.status === 'unknown'
      || snapshot.observations.some(observation =>
        BLOCKING_OBSERVATION_CODES.has(observation.code as LegacyStatusObservationCode)),
    'ZEUS_CHECK_OVERALL_DISALLOWED',
  );
  addReason(reasons, snapshot.state.status !== 'readable', 'ZEUS_CHECK_STATE_NOT_READABLE');
}

function evaluateHealthy(
  snapshot: LifecycleStatusSnapshot,
  reasons: StatusCheckReasonCode[],
): void {
  evaluateUsable(snapshot, reasons);
  const stable = snapshot.consistency.status === 'stable'
    || (snapshot.capabilities.profile === 'legacy_bridge_v1'
      && snapshot.consistency.status === 'unsupported');
  addReason(reasons, !stable, 'ZEUS_CHECK_CONSISTENCY_UNSTABLE');
  addReason(
    reasons,
    snapshot.runtime.daemon.status !== 'running'
      || snapshot.runtime.daemon.ipc_status !== 'responsive',
    'ZEUS_CHECK_DAEMON_NOT_RUNNING',
  );
  addReason(reasons, snapshot.overall.status !== 'healthy', 'ZEUS_CHECK_OVERALL_DISALLOWED');
  addReason(
    reasons,
    snapshot.observations.some(observation => {
      if (!Object.prototype.hasOwnProperty.call(LEGACY_STATUS_OBSERVATIONS, observation.code)) {
        return false;
      }
      return LEGACY_STATUS_OBSERVATIONS[observation.code as LegacyStatusObservationCode].severity
        !== 'info';
    }),
    'ZEUS_CHECK_LIFECYCLE_ERROR_PRESENT',
  );
}

function managedBasisComplete(snapshot: LifecycleStatusSnapshot): boolean {
  const basis = snapshot.basis;
  return basis.instance_id !== null
    && basis.manager_version !== null
    && basis.trust_metadata_revision !== null
    && basis.compatibility_matrix_revision !== null
    && basis.lifecycle_generation !== null
    && basis.writer_epoch !== null
    && basis.selected_release_id !== null
    && basis.config_revision !== null
    && basis.observation_manifest_version !== null
    && basis.config_observation_digest !== null
    && basis.state_schema !== null
    && basis.state_layout_generation !== null
    && basis.state_control_observation_digest !== null
    && basis.component_lock_revision !== null;
}

function evaluateUpdateSafe(
  snapshot: LifecycleStatusSnapshot,
  reasons: StatusCheckReasonCode[],
): void {
  evaluateUsable(snapshot, reasons);
  // zeus.status/v1 is explicitly the legacy bridge contract. Managed
  // update-safety will be evaluated by a future discriminated contract.
  addReason(reasons, true, 'ZEUS_CHECK_PROFILE_UNSUPPORTED');
  addReason(
    reasons,
    snapshot.manager.integrity !== 'verified'
      || snapshot.manager.trust_status !== 'verified'
      || snapshot.manager.recovery_launcher_status !== 'verified',
    'ZEUS_CHECK_MANAGER_INTEGRITY_UNVERIFIED',
  );
  addReason(reasons, snapshot.consistency.status !== 'stable', 'ZEUS_CHECK_CONSISTENCY_UNSTABLE');
  addReason(reasons, !managedBasisComplete(snapshot), 'ZEUS_CHECK_BASIS_INCOMPLETE');
  addReason(
    reasons,
    snapshot.device.writer_role !== 'active' || snapshot.device.lease_status !== 'held',
    'ZEUS_CHECK_WRITER_NOT_ACTIVE',
  );
  addReason(reasons, snapshot.state.migration_status !== 'idle', 'ZEUS_CHECK_MIGRATION_NOT_IDLE');
  addReason(reasons, snapshot.state.status !== 'readable', 'ZEUS_CHECK_STATE_NOT_READABLE');
  addReason(reasons, snapshot.application.integrity !== 'verified', 'ZEUS_CHECK_APPLICATION_UNVERIFIED');
  addReason(
    reasons,
    snapshot.compatibility.status !== 'compatible' && snapshot.compatibility.status !== 'warning',
    'ZEUS_CHECK_COMPATIBILITY_UNSAFE',
  );
  addReason(
    reasons,
    snapshot.recovery.latest_checkpoint.verification !== 'passed',
    'ZEUS_CHECK_CHECKPOINT_UNVERIFIED',
  );
  addReason(
    reasons,
    snapshot.recovery.latest_state_backup.verification !== 'passed',
    'ZEUS_CHECK_BACKUP_UNVERIFIED',
  );
  addReason(reasons, snapshot.recovery.rollback_status !== 'ready', 'ZEUS_CHECK_ROLLBACK_NOT_READY');
  addReason(
    reasons,
    snapshot.observations.some(observation =>
      (observation.severity === 'critical' || observation.severity === 'error')
      && ['manager', 'device', 'application', 'instance', 'state', 'recovery', 'compatibility']
        .includes(observation.domain)),
    'ZEUS_CHECK_LIFECYCLE_ERROR_PRESENT',
  );
}

function evaluateSandboxNamespace(
  snapshot: LifecycleStatusSnapshot,
  reasons: StatusCheckReasonCode[],
  includeEvidence = true,
): void {
  addReason(reasons, snapshotIncomplete(snapshot), 'ZEUS_CHECK_SNAPSHOT_INCOMPLETE');
  addReason(reasons, snapshot.scope.target_kind !== 'sandbox', 'ZEUS_CHECK_TARGET_NOT_SANDBOX');
  addReason(reasons, snapshot.runtime.isolation.data_roots !== 'isolated', 'ZEUS_CHECK_ROOTS_NOT_ISOLATED');
  addReason(
    reasons,
    snapshot.runtime.isolation.process_namespace !== 'isolated',
    'ZEUS_CHECK_PROCESSES_NOT_ISOLATED',
  );
  addReason(
    reasons,
    snapshot.runtime.isolation.managed_integrations !== 'intercepted'
      && snapshot.runtime.isolation.managed_integrations !== 'disabled',
    'ZEUS_CHECK_INTEGRATIONS_NOT_ROUTED',
  );
  if (includeEvidence) {
    addReason(
      reasons,
      snapshot.runtime.isolation.claim !== 'zeus_namespace'
        && snapshot.runtime.isolation.claim !== 'security_contained',
      'ZEUS_CHECK_ISOLATION_EVIDENCE_MISSING',
    );
    addReason(
      reasons,
      !hasEvidence(snapshot, NAMESPACE_EVIDENCE),
      'ZEUS_CHECK_ISOLATION_EVIDENCE_MISSING',
    );
  }
}

function evaluateSecurityContained(
  snapshot: LifecycleStatusSnapshot,
  reasons: StatusCheckReasonCode[],
): void {
  evaluateSandboxNamespace(snapshot, reasons, false);
  addReason(
    reasons,
    snapshot.runtime.isolation.boundary !== 'container'
      && snapshot.runtime.isolation.boundary !== 'vm',
    'ZEUS_CHECK_BOUNDARY_INSUFFICIENT',
  );
  addReason(
    reasons,
    snapshot.runtime.isolation.credentials !== 'removed'
      && snapshot.runtime.isolation.credentials !== 'scoped',
    'ZEUS_CHECK_CREDENTIALS_EXPOSED',
  );
  addReason(
    reasons,
    snapshot.runtime.isolation.network !== 'none'
      && snapshot.runtime.isolation.network !== 'restricted',
    'ZEUS_CHECK_NETWORK_UNCONSTRAINED',
  );
  addReason(
    reasons,
    snapshot.runtime.isolation.host_access !== 'constrained',
    'ZEUS_CHECK_HOST_ACCESS_FULL',
  );
  addReason(
    reasons,
    snapshot.runtime.isolation.claim !== 'security_contained'
      || !hasEvidence(snapshot, CONTAINMENT_EVIDENCE),
    'ZEUS_CHECK_ISOLATION_EVIDENCE_MISSING',
  );
}

export function evaluateStatusCheck(
  snapshot: LifecycleStatusSnapshot,
  requestedPolicy: string,
): StatusCheckResult {
  const policy = normalizeStatusCheckPolicy(requestedPolicy);
  const reasonCodes: StatusCheckReasonCode[] = [];

  if (policy === 'usable') evaluateUsable(snapshot, reasonCodes);
  else if (policy === 'healthy') evaluateHealthy(snapshot, reasonCodes);
  else if (policy === 'update-safe') evaluateUpdateSafe(snapshot, reasonCodes);
  else if (policy === 'sandbox-namespace') evaluateSandboxNamespace(snapshot, reasonCodes);
  else evaluateSecurityContained(snapshot, reasonCodes);

  if (reasonCodes.length === 0) {
    return {
      policy,
      policy_version: `zeus.check.${policy}/v1`,
      result: 'pass',
      reason_codes: [],
    } as StatusCheckResult;
  }
  return {
    policy,
    policy_version: `zeus.check.${policy}/v1`,
    result: 'fail',
    reason_codes: reasonCodes as [StatusCheckReasonCode, ...StatusCheckReasonCode[]],
  } as StatusCheckResult;
}
