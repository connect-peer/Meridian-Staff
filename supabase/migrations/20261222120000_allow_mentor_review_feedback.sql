begin;

-- Mentor rejection writes reviewer feedback alongside the decision. Grant the
-- Staff service role only that additional review column.
grant update (review_feedback)
  on table public.tutor_verification_requests
  to service_role;

commit;
