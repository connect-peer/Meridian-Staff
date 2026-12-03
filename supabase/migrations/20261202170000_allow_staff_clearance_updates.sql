begin;

-- The staff Edge Function uses the service role after checking the signed-in
-- staff member's active account and safety role. Give that backend identity
-- only the columns needed to record the separate mentor-clearance decision.
grant update (mentor_cleared_for_minors, updated_at)
  on table public.meridian_account_safety
  to service_role;

commit;
