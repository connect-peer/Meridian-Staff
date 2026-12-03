begin;

-- The safety-only Edge Function records the review result after checking the
-- active staff account and safety role. Allow updates only to review metadata.
grant update (status, reviewed_at, staff_reviewed_by)
  on table public.tutor_verification_requests
  to service_role;

-- After a decision, the same workflow removes private document metadata once
-- the private files have been deleted from storage.
grant delete
  on table public.tutor_verification_documents
  to service_role;

commit;
