// lib/state-machine.js — Job state machine (Phase 6)
// Enforces valid transitions and logs every change to job_events
// Phase 6: two-leg journey states (pickup → shop)

const VALID_TRANSITIONS = {
  pending:               ['offered'],
  offered:               ['accepted', 'declined', 'expired'],
  accepted:              ['en_route_to_customer', 'cancelled'],
  en_route_to_customer:  ['arrived_at_customer', 'cancelled'],
  arrived_at_customer:   ['loading'],
  loading:               ['en_route_to_shop'],
  en_route_to_shop:      ['arrived_at_shop'],
  arrived_at_shop:       ['completed'],
  declined:              ['re_dispatching'],
  expired:               ['re_dispatching'],
  re_dispatching:        ['offered', 'failed'],
  // Backward-compat: old single-leg statuses still accepted
  en_route:              ['arrived', 'arrived_at_customer', 'cancelled'],
  arrived:               ['completed', 'loading'],
};

export function canTransition(currentStatus, newStatus) {
  return (VALID_TRANSITIONS[currentStatus] || []).includes(newStatus);
}

export async function transitionJob(sql, token, newStatus, actor, metadata = {}) {
  const [job] = await sql`SELECT status FROM jobs WHERE job_token = ${token}`;
  if (!job) throw new Error(`Job not found: ${token}`);
  if (!canTransition(job.status, newStatus)) {
    throw new Error(`Invalid transition: ${job.status} → ${newStatus}`);
  }

  if (newStatus === 'accepted') {
    await sql`
      UPDATE jobs SET status = ${newStatus}, accepted_at = NOW(), updated_at = NOW()
      WHERE job_token = ${token}
    `;
  } else if (newStatus === 'completed') {
    await sql`
      UPDATE jobs SET status = ${newStatus}, completed_at = NOW(), updated_at = NOW()
      WHERE job_token = ${token}
    `;
  } else {
    await sql`
      UPDATE jobs SET status = ${newStatus}, updated_at = NOW()
      WHERE job_token = ${token}
    `;
  }

  // Log to job_events (best-effort — non-fatal if table doesn't exist yet)
  try {
    await sql`
      INSERT INTO job_events (job_token, event_type, actor, metadata)
      VALUES (${token}, ${newStatus}, ${actor}, ${JSON.stringify(metadata)})
    `;
  } catch {
    // job_events table may not exist yet — skip silently
  }
}
